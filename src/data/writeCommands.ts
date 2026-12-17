// レシピ研究所 E4-6: WriteCommands（書き込み共通層）
// 正は承認済み詳細設計 v1.5.1 第7.7節（書き込み経路・共通手順・
// 冪等性キーと下書き）、第7.8節（直接更新時の注意）、第7.4節
// （本番書き込み成功後の同期）、第8.1節（実行中書き込みの扱い）、
// 実装準備計画 v1.7 E4-6。
//
// 責任範囲（E4-6）:
// - 作成系RPC（create_recipe / create_recipe_version /
//   create_cooking_record）の共通呼び出しと冪等性キー管理。
//   キーは送信前に確定し、下書きの書き込み意図として保持する。
//   結果不明時は同じキー・同じ内容で再送し、同じキー・異なる内容は
//   自動で新キーを発行せず競合として扱う。
// - set_current_version（冪等性キーなし。同じ目標状態への再実行は
//   結果が同じ）と、許可された直接INSERT／UPDATE／DELETE。
//   直接UPDATE／DELETEで対象行0件は成功扱いしない（第7.8節）。
// - オフラインではRPCを送らず、下書き保持へ分岐する（WRITE-06）。
//   オフライン確定保存はP0-3範囲であり、ここでは完了扱いにしない。
// - 成功後は保存後同期を1回要求する。同期失敗でもサーバー保存自体は
//   成功として区別して返す（WRITE-03）。
// - ログアウト／ユーザー切替（stop・世代不一致）後は新規受付を止め、
//   応答が戻っても下書き破棄・同期・成功表示を行わない（第8.1節）。
// フォームUIへの接続はE6／E8。E4の画面から本番書き込みは行わない。

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  classifiedAuthError,
  classifyAuthError,
  type AuthErrorKind,
  type ClassifiedAuthError,
} from '../auth/authState'
import { newRequestKey, requestHash } from './canonical'
import type { DraftStore, WriteFunctionName, WriteIntent } from './drafts'
import type { SyncState } from './syncController'

/** 作成系RPCの入力（JSON形状は移行0001の関数コメントとNOTESが正）。 */
export interface CreateRecipeInput {
  recipe: Record<string, unknown>
  ingredients: unknown[]
  steps: unknown[]
  methods: string[]
  tagIds: string[]
}

export interface CreateRecipeVersionInput {
  recipeId: string
  note: string | null
  ingredients: unknown[]
  steps: unknown[]
}

export interface CreateCookingRecordInput {
  recipeVersionId: string
  /** ISO日時。サーバー側でUTCへ正規化してハッシュされる。 */
  cookedAt: string
  ratings: Record<string, unknown> | null
  memo: string | null
  actuals: Record<string, unknown> | null
}

export interface CreateRecipeResult {
  recipe_id: string
  version_id: string
}

export interface CreateRecipeVersionResult {
  version_id: string
  version_no: number
}

export interface CreateCookingRecordResult {
  record_id: string
}

export interface SetCurrentVersionResult {
  recipe_id: string
  version_id: string
}

/**
 * 直接更新を許可するテーブルと列（第7.7節の分類表）。
 * id・owner_id・不変項目・revisionは含めない（第7.8節）。
 * バージョン・材料・工程の直接UPDATE／DELETE経路は作らない。
 */
export const DIRECT_UPDATE_ALLOWLIST = {
  recipes: [
    'title',
    'genre_code',
    'dish_type_code',
    'research_status',
    'is_favorite',
    'memo',
    'deleted_at',
  ],
  cooking_records: [
    'taste',
    'texture',
    'aroma',
    'look',
    'ease',
    'overall_manual',
    'memo',
    'actuals',
    'deleted_at',
  ],
  tags: ['name', 'deleted_at'],
  profiles: ['display_name'],
} as const

export type DirectUpdateTable = keyof typeof DIRECT_UPDATE_ALLOWLIST

/** 直接INSERTを許可するテーブル（タグ作成、付け替え）。 */
export const DIRECT_INSERT_TABLES = ['tags', 'recipe_tags', 'recipe_methods'] as const
export type DirectInsertTable = (typeof DIRECT_INSERT_TABLES)[number]

/** 直接DELETEを許可するテーブル（付け替えの解除のみ）。 */
export const DIRECT_DELETE_TABLES = ['recipe_tags', 'recipe_methods'] as const
export type DirectDeleteTable = (typeof DIRECT_DELETE_TABLES)[number]

/**
 * 直接DELETEで必須の削除条件（移行0001の主キーそのもの）。
 * recipe_tags: primary key (recipe_id, tag_id)
 * recipe_methods: primary key (recipe_id, method_code)
 * この2列をちょうど指定した場合だけ、対象関係1件の解除になる。
 * 空・欠落・余分な列を許すと、行フィルタなし／広すぎる条件で
 * 自ユーザーの行を一括削除する経路になるため通信前に拒否する。
 */
export const DIRECT_DELETE_MATCH_KEYS = {
  recipe_tags: ['recipe_id', 'tag_id'],
  recipe_methods: ['recipe_id', 'method_code'],
} as const satisfies Record<DirectDeleteTable, readonly string[]>

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

/**
 * 直接DELETEの match が主キー2列をちょうど指定しているか検証する。
 * recipe_id・tag_id は uuid、method_code は空白を含まない非空文字列
 * でなければならない。検証を通らない match は通信へ渡さない。
 */
export function isValidDirectDeleteMatch(
  table: DirectDeleteTable,
  match: Record<string, unknown>,
): boolean {
  const required = DIRECT_DELETE_MATCH_KEYS[table] as readonly string[]
  const keys = Object.keys(match)
  if (keys.length !== required.length) return false
  if (!required.every((key) => keys.includes(key))) return false
  for (const key of required) {
    const value = match[key]
    if (typeof value !== 'string' || value.length === 0) return false
    if (key === 'method_code') {
      if (value.trim() !== value || /\s/.test(value)) return false
    } else if (!UUID_PATTERN.test(value)) {
      return false
    }
  }
  return true
}

/** 書き込みの通信口。既定はSupabaseクライアント。テストで差し替える。 */
export interface WriteTransport {
  rpc(functionName: string, args: Record<string, unknown>): Promise<unknown>
  /** 対象行数を返す。0件は呼び出し側で成功扱いしない。 */
  directUpdate(
    table: DirectUpdateTable,
    id: string,
    patch: Record<string, unknown>,
  ): Promise<number>
  directInsert(
    table: DirectInsertTable,
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>
  directDelete(
    table: DirectDeleteTable,
    match: Record<string, unknown>,
  ): Promise<number>
}

/** Supabaseクライアントから通信口を作る（本番経路）。 */
export function createSupabaseWriteTransport(client: SupabaseClient): WriteTransport {
  return {
    async rpc(functionName, args) {
      const { data, error } = await client.rpc(functionName, args)
      if (error) throw error
      return data
    },
    async directUpdate(table, id, patch) {
      // 返却行で対象行数を確認する（第7.8節。0件でもHTTP的には
      // 成功する場合があるため）。
      const { data, error } = await client
        .from(table)
        .update(patch)
        .eq('id', id)
        .select('id')
      if (error) throw error
      return Array.isArray(data) ? data.length : 0
    },
    async directInsert(table, row) {
      const { data, error } = await client.from(table).insert(row).select()
      if (error) throw error
      const rows = Array.isArray(data) ? data : []
      return (rows[0] as Record<string, unknown> | undefined) ?? null
    },
    async directDelete(table, match) {
      // 呼び出し側の検証を通っていない経路でも、主キーで対象を
      // 限定できないDELETEは通信前に止める（多重防御）。
      if (!isValidDirectDeleteMatch(table, match)) {
        throw new Error('invalid direct delete match: primary key columns required')
      }
      const { data, error } = await client.from(table).delete().match(match).select()
      if (error) throw error
      return Array.isArray(data) ? data.length : 0
    },
  }
}

export interface WriteCommandsDeps {
  uid: string
  /** SessionManager世代。uidごとに作り直し、別ユーザーの参照を再利用しない。 */
  generation: number
  transport: WriteTransport
  /**
   * 書き込み受付条件（第7.7節手順1）: 現在uid・世代・認証状態・
   * DBのuidが一致し、プロフィール確認済みで、ログアウト処理中で
   * ない場合だけ true。オンライン判定は isOnline で分ける
   * （オフラインは下書き保持へ分岐するため）。
   */
  canWrite: () => boolean
  isOnline: () => boolean
  /** 応答反映直前の世代確認（第7.7節手順9・第8.1節）。 */
  isCurrent: () => boolean
  /** 保存後同期（第7.4節）。SyncController.requestSync('write') を渡す。 */
  requestSync: () => Promise<SyncState>
  /** 下書き保存先（ユーザー別Dexie）。意図の保持と成功後の破棄に使う。 */
  draftStore?: DraftStore
  now?: () => Date
  newKey?: () => string
}

/** 作成系書き込みの結果。保存成功と同期未完了を区別する（WRITE-03）。 */
export type WriteOutcome<T> =
  | {
      status: 'saved'
      result: T
      /** 保存後同期の結果。同期失敗でも保存自体は成功。 */
      sync: 'success' | 'failed' | 'aborted'
      idempotencyKey: string | null
    }
  | {
      /** オフラインのため送信せず下書き保持へ分岐した（WRITE-06）。 */
      status: 'offline'
      error: ClassifiedAuthError
      idempotencyKey: string | null
    }
  | {
      /** 同じキー・異なる内容。自動で新キーを発行しない（WRITE-05）。 */
      status: 'conflict'
      error: ClassifiedAuthError
      idempotencyKey: string
    }
  | {
      status: 'failed'
      error: ClassifiedAuthError
      /**
       * 結果不明（通信切断等でサーバー確定の有無が分からない）か。
       * true の場合は同じキー・同じ内容での再送が正しい回復手段。
       */
      uncertain: boolean
      idempotencyKey: string | null
    }
  | {
      /** ログアウト／切替で破棄。画面へ反映しない（第8.1節）。 */
      status: 'aborted'
      idempotencyKey: string | null
    }

/** 下書きへの参照。意図の保持先と、成功後に破棄する下書きを指す。 */
export interface DraftRef {
  key: string
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return ''
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status
    return typeof status === 'number' ? status : undefined
  }
  return undefined
}

/**
 * 書き込み失敗の分類（第9.1節）。
 * - サーバーの冪等性競合（同じキー・異なる関数／内容）は
 *   IdempotencyConflictError。生メッセージは画面へ出さない。
 * - 所有権・RLS拒否（WRITE-07）は PermissionError。
 * - 通信系（オフライン・5xx・結果不明）は再送可能な分類にする。
 */
export function classifyWriteError(error: unknown): {
  error: ClassifiedAuthError
  uncertain: boolean
} {
  const message = errorMessage(error)
  if (/was used with a different function or content/.test(message)) {
    return { error: classifiedAuthError('IdempotencyConflictError'), uncertain: false }
  }
  if (/has no recorded result yet/.test(message)) {
    // 前回試行が確定していない。同じキー・同じ内容の再送で確認する。
    return { error: classifiedAuthError('UnknownError'), uncertain: true }
  }
  if (
    /is not owned by the caller|does not exist or is not owned|not authenticated/.test(
      message,
    )
  ) {
    return { error: classifiedAuthError('PermissionError'), uncertain: false }
  }
  const classified = classifyAuthError(error)
  if (classified.kind === 'OfflineError') {
    return { error: classified, uncertain: true }
  }
  const status = errorStatus(error)
  if (status !== undefined && status >= 500) {
    // サーバー側で確定したか不明。再送は同じキー・同じ内容で行う。
    return { error: classifiedAuthError('UnknownError'), uncertain: true }
  }
  if (classified.kind === 'PermissionError' || classified.kind === 'SessionExpiredError') {
    return { error: classified, uncertain: false }
  }
  // 応答が返っている失敗（制約違反等）はサーバー未確定が確定している。
  return { error: classified, uncertain: false }
}

/**
 * cooked_at のハッシュ用正規化。サーバーはUTCテキスト
 * 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'（マイクロ秒6桁）でハッシュする
 * ため、クライアント側も同じ表記へ寄せる（同じ瞬間を異なる
 * タイムゾーン表記で送っても同じハッシュになる）。
 */
export function formatCookedAtForHash(cookedAt: string): string {
  // JavaScript Date はミリ秒精度までしか保持しないため、文字列として
  // 解析し、タイムゾーン差をUTCへ正規化しつつマイクロ秒6桁を保持する。
  // 解析できない表記は従来どおり入力をそのまま返す（サーバー側の
  // 正規化に委ね、ここでは同一性判定を緩めない）。
  const matched =
    /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|[+-]\d{2}(?::?\d{2})?)?$/.exec(
      cookedAt.trim(),
    )
  if (!matched) return cookedAt
  const [, year, month, day, hour, minute, second, fraction = '', zone] = matched
  const y = Number(year)
  const mo = Number(month)
  const d = Number(day)
  const h = Number(hour)
  const mi = Number(minute)
  const s = Number(second)
  const daysInMonth =
    mo >= 1 && mo <= 12 ? new Date(Date.UTC(y, mo, 0)).getUTCDate() : 0
  if (y < 100 || d < 1 || d > daysInMonth || h > 23 || mi > 59 || s > 59) {
    return cookedAt
  }
  // 小数秒はマイクロ秒6桁へ寄せる。7桁目以降は四捨五入し、
  // 繰り上がりは秒へ反映する（timestamptz の丸めに合わせる）。
  let micro = Number((fraction + '000000').slice(0, 6))
  let carrySeconds = 0
  if (fraction.length > 6 && Number(fraction[6]) >= 5) {
    micro += 1
    if (micro === 1_000_000) {
      micro = 0
      carrySeconds = 1
    }
  }
  let offsetMinutes = 0
  if (zone && zone.toUpperCase() !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1
    const digits = zone.slice(1).replace(':', '')
    const offsetHour = Number(digits.slice(0, 2))
    const offsetMinute = Number(digits.slice(2, 4) || '0')
    if (offsetHour > 23 || offsetMinute > 59) return cookedAt
    offsetMinutes = sign * (offsetHour * 60 + offsetMinute)
  } else if (!zone) {
    // タイムゾーン表記なしは解釈が環境依存になるため正規化しない。
    return cookedAt
  }
  const epochMs =
    Date.UTC(y, mo - 1, d, h, mi, s + carrySeconds) - offsetMinutes * 60_000
  const utc = new Date(epochMs)
  const base = utc.toISOString().replace(/\.\d{3}Z$/, '')
  return `${base}.${String(micro).padStart(6, '0')}Z`
}

export class WriteCommands {
  readonly uid: string
  readonly generation: number
  private readonly transport: WriteTransport
  private readonly canWrite: () => boolean
  private readonly isOnline: () => boolean
  private readonly isCurrent: () => boolean
  private readonly requestSync: () => Promise<SyncState>
  private readonly draftStore: DraftStore | null
  private readonly now: () => Date
  private readonly newKey: () => string
  private stopped = false

  constructor(deps: WriteCommandsDeps) {
    this.uid = deps.uid
    this.generation = deps.generation
    this.transport = deps.transport
    this.canWrite = deps.canWrite
    this.isOnline = deps.isOnline
    this.isCurrent = deps.isCurrent
    this.requestSync = deps.requestSync
    this.draftStore = deps.draftStore ?? null
    this.now = deps.now ?? (() => new Date())
    this.newKey = deps.newKey ?? newRequestKey
  }

  /** ログアウト・ユーザー切替時の停止。新規受付を止める（第8.1節）。 */
  stop(): void {
    this.stopped = true
  }

  get isStopped(): boolean {
    return this.stopped
  }

  async createRecipe(
    input: CreateRecipeInput,
    draftRef?: DraftRef,
  ): Promise<WriteOutcome<CreateRecipeResult>> {
    return this.executeCreate<CreateRecipeResult>(
      'create_recipe',
      {
        recipe: input.recipe,
        ingredients: input.ingredients,
        steps: input.steps,
        methods: input.methods,
        tag_ids: input.tagIds,
      },
      {
        p_recipe: input.recipe,
        p_ingredients: input.ingredients,
        p_steps: input.steps,
        p_methods: input.methods,
        p_tag_ids: input.tagIds,
      },
      draftRef,
    )
  }

  async createRecipeVersion(
    input: CreateRecipeVersionInput,
    draftRef?: DraftRef,
  ): Promise<WriteOutcome<CreateRecipeVersionResult>> {
    return this.executeCreate<CreateRecipeVersionResult>(
      'create_recipe_version',
      {
        recipe_id: input.recipeId,
        note: input.note,
        ingredients: input.ingredients,
        steps: input.steps,
      },
      {
        p_recipe_id: input.recipeId,
        p_note: input.note,
        p_ingredients: input.ingredients,
        p_steps: input.steps,
      },
      draftRef,
    )
  }

  async createCookingRecord(
    input: CreateCookingRecordInput,
    draftRef?: DraftRef,
  ): Promise<WriteOutcome<CreateCookingRecordResult>> {
    return this.executeCreate<CreateCookingRecordResult>(
      'create_cooking_record',
      {
        recipe_version_id: input.recipeVersionId,
        cooked_at: formatCookedAtForHash(input.cookedAt),
        ratings: input.ratings,
        memo: input.memo,
        actuals: input.actuals,
      },
      {
        p_recipe_version_id: input.recipeVersionId,
        p_cooked_at: input.cookedAt,
        p_ratings: input.ratings,
        p_memo: input.memo,
        p_actuals: input.actuals,
      },
      draftRef,
    )
  }

  /**
   * 正式版切替（冪等性キーなし。同じ目標状態への再実行は結果が同じ）。
   * 成功後は保存後同期を1回要求する。
   */
  async setCurrentVersion(
    recipeId: string,
    versionId: string,
  ): Promise<WriteOutcome<SetCurrentVersionResult>> {
    const gate = this.checkGate<SetCurrentVersionResult>(null)
    if (gate) return gate
    let data: unknown
    try {
      data = await this.transport.rpc('set_current_version', {
        p_recipe_id: recipeId,
        p_version_id: versionId,
      })
    } catch (error) {
      if (!this.isCurrent() || this.stopped) {
        return { status: 'aborted', idempotencyKey: null }
      }
      const classified = classifyWriteError(error)
      return {
        status: 'failed',
        error: classified.error,
        uncertain: classified.uncertain,
        idempotencyKey: null,
      }
    }
    if (!this.isCurrent() || this.stopped) {
      return { status: 'aborted', idempotencyKey: null }
    }
    const sync = await this.runPostWriteSync()
    return {
      status: 'saved',
      result: data as SetCurrentVersionResult,
      sync,
      idempotencyKey: null,
    }
  }

  /**
   * 許可された直接UPDATE（第7.7節・第7.8節）。
   * 許可外の列は送信前に拒否し、対象行0件は成功扱いしない（WRITE-08）。
   */
  async directUpdate(
    table: DirectUpdateTable,
    id: string,
    patch: Record<string, unknown>,
  ): Promise<WriteOutcome<{ updatedRows: number }>> {
    const gate = this.checkGate<{ updatedRows: number }>(null)
    if (gate) return gate
    const allowed = DIRECT_UPDATE_ALLOWLIST[table] as readonly string[]
    const disallowed = Object.keys(patch).filter((column) => !allowed.includes(column))
    if (disallowed.length > 0 || Object.keys(patch).length === 0) {
      return {
        status: 'failed',
        error: classifiedAuthError('AuthInputError'),
        uncertain: false,
        idempotencyKey: null,
      }
    }
    let updatedRows: number
    try {
      updatedRows = await this.transport.directUpdate(table, id, patch)
    } catch (error) {
      return this.directFailure(error)
    }
    if (!this.isCurrent() || this.stopped) {
      return { status: 'aborted', idempotencyKey: null }
    }
    if (updatedRows === 0) {
      // 対象なし、またはRLSで不可視。成功表示をしない（第7.8節）。
      return {
        status: 'failed',
        error: classifiedAuthError('PermissionError'),
        uncertain: false,
        idempotencyKey: null,
      }
    }
    const sync = await this.runPostWriteSync()
    return { status: 'saved', result: { updatedRows }, sync, idempotencyKey: null }
  }

  /** 許可された直接INSERT（タグ作成、付け替え）。owner_idは含めない。 */
  async directInsert(
    table: DirectInsertTable,
    row: Record<string, unknown>,
  ): Promise<WriteOutcome<{ row: Record<string, unknown> | null }>> {
    const gate = this.checkGate<{ row: Record<string, unknown> | null }>(null)
    if (gate) return gate
    if ('owner_id' in row && row.owner_id !== this.uid) {
      // 他ユーザーの行として作る経路は持たない（WRITE-07）。
      return {
        status: 'failed',
        error: classifiedAuthError('PermissionError'),
        uncertain: false,
        idempotencyKey: null,
      }
    }
    let inserted: Record<string, unknown> | null
    try {
      inserted = await this.transport.directInsert(table, row)
    } catch (error) {
      return this.directFailure(error)
    }
    if (!this.isCurrent() || this.stopped) {
      return { status: 'aborted', idempotencyKey: null }
    }
    const sync = await this.runPostWriteSync()
    return { status: 'saved', result: { row: inserted }, sync, idempotencyKey: null }
  }

  /**
   * 許可された直接DELETE（付け替えの解除）。0件は成功扱いしない。
   * match は主キー2列（DIRECT_DELETE_MATCH_KEYS）をちょうど指定する
   * こと。空・欠落・空値・余分な列は通信前に拒否する。
   */
  async directDelete(
    table: DirectDeleteTable,
    match: Record<string, unknown>,
  ): Promise<WriteOutcome<{ deletedRows: number }>> {
    const gate = this.checkGate<{ deletedRows: number }>(null)
    if (gate) return gate
    if (!isValidDirectDeleteMatch(table, match)) {
      return {
        status: 'failed',
        error: classifiedAuthError('AuthInputError'),
        uncertain: false,
        idempotencyKey: null,
      }
    }
    let deletedRows: number
    try {
      deletedRows = await this.transport.directDelete(table, match)
    } catch (error) {
      return this.directFailure(error)
    }
    if (!this.isCurrent() || this.stopped) {
      return { status: 'aborted', idempotencyKey: null }
    }
    if (deletedRows === 0) {
      return {
        status: 'failed',
        error: classifiedAuthError('PermissionError'),
        uncertain: false,
        idempotencyKey: null,
      }
    }
    const sync = await this.runPostWriteSync()
    return { status: 'saved', result: { deletedRows }, sync, idempotencyKey: null }
  }

  /**
   * 受付条件の確認（第7.7節手順1〜2）。
   * 停止・世代不一致・認証未確認は aborted、オフラインは offline
   * （下書き保持へ分岐）として返す。送信可能なら null。
   */
  private checkGate<T>(idempotencyKey: string | null): WriteOutcome<T> | null {
    if (this.stopped || !this.isCurrent() || !this.canWrite()) {
      return { status: 'aborted', idempotencyKey }
    }
    if (!this.isOnline()) {
      return {
        status: 'offline',
        error: classifiedAuthError('OfflineError'),
        idempotencyKey,
      }
    }
    return null
  }

  private directFailure<T>(error: unknown): WriteOutcome<T> {
    if (!this.isCurrent() || this.stopped) {
      return { status: 'aborted', idempotencyKey: null }
    }
    const classified = classifyWriteError(error)
    return {
      status: 'failed',
      error: classified.error,
      uncertain: classified.uncertain,
      idempotencyKey: null,
    }
  }

  /** 保存後同期（第7.4節）。失敗しても保存成功は取り消さない。 */
  private async runPostWriteSync(): Promise<'success' | 'failed' | 'aborted'> {
    try {
      const state = await this.requestSync()
      if (state.status === 'success') return 'success'
      if (state.status === 'aborted') return 'aborted'
      return 'failed'
    } catch {
      return 'failed'
    }
  }

  /**
   * 作成系RPCの共通手順（第7.7節）。
   * hashArgs はサーバーの fn_request_hash 入力と同じ形で、ローカルの
   * 内容一致確認にだけ使う（送信しない）。rpcArgs は p_* 引数。
   */
  private async executeCreate<T>(
    functionName: WriteFunctionName,
    hashArgs: Record<string, unknown>,
    rpcArgs: Record<string, unknown>,
    draftRef?: DraftRef,
  ): Promise<WriteOutcome<T>> {
    const hash = await requestHash(functionName, hashArgs)

    // 手順4: 送信前に冪等性キーを確定し、下書きと一緒に保持する。
    // 既存の意図があれば同じキーを使い回す。同じキーで内容が違う
    // 場合は自動で新キーを発行せず競合として扱う（WRITE-05）。
    let intent: WriteIntent | null = null
    if (draftRef && this.draftStore) {
      const draft = await this.draftStore.getDraft(draftRef.key).catch(() => undefined)
      intent = draft?.writeIntent ?? null
      if (intent && (intent.functionName !== functionName || intent.requestHash !== hash)) {
        return {
          status: 'conflict',
          error: classifiedAuthError('IdempotencyConflictError'),
          idempotencyKey: intent.idempotencyKey,
        }
      }
      if (!intent) {
        intent = {
          functionName,
          idempotencyKey: this.newKey(),
          requestHash: hash,
          createdAt: this.now().toISOString(),
          attemptCount: 0,
          lastErrorKind: null,
        }
        await this.persistIntent(draftRef.key, intent)
      }
    }
    const idempotencyKey = intent?.idempotencyKey ?? this.newKey()

    // 手順1〜2: 受付条件とオンライン確認。オフラインではRPCを送らず
    // 下書き保持へ分岐する（意図は保持済みのため、復帰後に同じキー・
    // 同じ内容で送れる。試行回数は数えない）。
    const gate = this.checkGate<T>(idempotencyKey)
    if (gate) return gate

    if (intent && draftRef) {
      intent = { ...intent, attemptCount: intent.attemptCount + 1 }
      await this.persistIntent(draftRef.key, intent)
    }

    let data: unknown
    try {
      data = await this.transport.rpc(functionName, {
        p_key: idempotencyKey,
        ...rpcArgs,
      })
    } catch (error) {
      if (!this.isCurrent() || this.stopped) {
        // 世代不一致の応答は画面へ反映しない。サーバー側で完了して
        // いる可能性があるため、下書きと意図は残し次回同期で確認する。
        return { status: 'aborted', idempotencyKey }
      }
      const classified = classifyWriteError(error)
      if (intent && draftRef) {
        await this.persistIntent(draftRef.key, {
          ...intent,
          lastErrorKind: classified.error.kind as AuthErrorKind,
        })
      }
      if (classified.error.kind === 'IdempotencyConflictError') {
        return { status: 'conflict', error: classified.error, idempotencyKey }
      }
      return {
        status: 'failed',
        error: classified.error,
        uncertain: classified.uncertain,
        idempotencyKey,
      }
    }

    // 手順9: 応答が世代と一致しない場合は成功表示・下書き破棄・
    // 同期を行わない。次回同期で結果を確認する。
    if (!this.isCurrent() || this.stopped) {
      return { status: 'aborted', idempotencyKey }
    }

    // 手順7: 下書きはサーバー成功が確定した後にだけ破棄する。
    if (draftRef && this.draftStore) {
      await this.draftStore.deleteDraft(draftRef.key).catch(() => undefined)
    }

    // 手順8: 保存後同期を1回要求する。同期失敗でも保存は成功。
    const sync = await this.runPostWriteSync()
    return { status: 'saved', result: data as T, sync, idempotencyKey }
  }

  /** 意図を下書きへ保持する。下書き本体が無い場合は作らない。 */
  private async persistIntent(draftKey: string, intent: WriteIntent): Promise<void> {
    if (!this.draftStore) return
    const draft = await this.draftStore.getDraft(draftKey).catch(() => undefined)
    if (!draft) return
    await this.draftStore
      .putDraft({ ...draft, writeIntent: intent, updatedAt: this.now().toISOString() })
      .catch(() => undefined)
  }
}
