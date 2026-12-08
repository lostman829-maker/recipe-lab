// レシピ研究所 P0-1 データ層：同期クライアント（リビジョン方式）
// 正は詳細設計 v2.3 第④章 4.5、v2.4 第2章（入力値検証）、v2.5 第1章
// （初回同期・上限 R の引き継ぎ）＋移行 0001_p01_e2.sql の
// get_sync_changes。認証付きの実同期テストは E3/E4 後に行うため、
// ここでは認証なしで検証できる部分（検証・適用・カーソル管理）を
// 純粋関数として切り出し、RPC 呼び出しだけを薄く包む。

import type { SupabaseClient } from '@supabase/supabase-js'
import type { SessionManager } from './session'
import type {
  MasterRow,
  RowKey,
  SyncChange,
  SyncPage,
  SyncRow,
  SyncTableName,
} from './schema'
import { SYNC_TABLES, rowKeyFor } from './schema'

export const SYNC_DEFAULT_LIMIT = 200
export const SYNC_MAX_LIMIT = 1000

export class SyncValidationError extends Error {}
export class SyncApplyError extends Error {}
/**
 * 同期中にセッション世代が変わった（ログアウト／ユーザー切替）ため、
 * 古い同期サイクルを破棄したことを示す。呼び出し側は「破棄された
 * 同期」として扱い、結果を画面や状態へ反映しない。
 */
export class SyncAbortedError extends Error {}

/**
 * get_sync_changes 呼び出し引数のクライアント側検証（v2.4 §2＋v2.5 §1）。
 * サーバーも同じ検証で例外にするが、無駄な RPC を出す前に弾く。
 * - 1 <= p_limit <= 1000
 * - 0 <= p_cursor
 * - p_upper が null（新規サイクル）の場合は p_cursor は 0 でなければならない
 * - p_upper が指定された場合は p_cursor <= p_upper
 * p_upper <= current_revision の検証はサーバー側だけが行う（クライアント
 * は current_revision を知らないため）。
 */
export function validateSyncArgs(args: {
  cursor: number
  upper: number | null
  limit: number
}): void {
  const { cursor, upper, limit } = args
  if (!Number.isInteger(limit) || limit < 1 || limit > SYNC_MAX_LIMIT) {
    throw new SyncValidationError('p_limit must be between 1 and 1000')
  }
  if (!Number.isInteger(cursor) || cursor < 0) {
    throw new SyncValidationError('p_cursor must be >= 0')
  }
  if (upper === null) {
    if (cursor !== 0) {
      throw new SyncValidationError('p_cursor must be 0 when p_upper is null (start of a sync cycle)')
    }
  } else {
    if (!Number.isInteger(upper) || upper < cursor) {
      throw new SyncValidationError('p_upper must be >= p_cursor')
    }
  }
}

/** 変更適用先の口。Dexie 実装は db.ts、テストはメモリ実装を使う。 */
export interface ChangeStore {
  /**
   * このストアが属するユーザー（任意）。同期クライアントがセッションの
   * uid と照合し、別ユーザーの DB へ書き込む事故を防ぐために使う。
   * Dexie 実装（DexieChangeStore）は DB の uid を返す。
   */
  readonly uid?: string
  upsert(table: SyncTableName, row: SyncRow): Promise<void>
  deleteRow(table: SyncTableName, rowKey: RowKey): Promise<void>
  /**
   * 適用済み削除イベントの監査ログ（SYN-09 の確認用）。
   * これは補助的な監査処理であり、同期の必須処理ではない：
   * - (table, rowKey, syncRevision) で一意であり、再適用で重複しない
   *   ことを実装側が保証する（Dexie 実装は一意キーの put）。
   * - 記録に失敗しても同期本体は止めない（applyChanges 側で例外を
   *   飲み込む）。削除そのものの適用（deleteRow）が本体であり、
   *   ログはその確認用にすぎない。
   */
  logDeletion(table: SyncTableName, rowKey: RowKey, syncRevision: number): Promise<void>
  getCursor(): Promise<{ cursor: number; upperRevision: number | null }>
  putCursor(cursor: number, upperRevision: number): Promise<void>
}

/**
 * 1ページ分の変更を適用する。設計の並び順（sync_revision 昇順、同値は
 * table_name、次に row_key）でサーバーが返してくる前提だが、防御的に
 * こちらでも同じ順に並べ替えてから適用する。upsert は主キーによる
 * put で冪等。再適用しても同じ結果になる（SYN-10）。
 *
 * sync_deletions 行自体が upsert として返ることはサーバー仕様上ない
 * （v2.4 §3.4）。万一 table が同期対象外の場合は適用せず例外にする。
 * delete イベントは recipe_methods / recipe_tags の2テーブルのみが対象。
 *
 * 削除の監査ログ（logDeletion）は補助処理であり、記録に失敗しても
 * 同期本体は止めない（例外を飲み込んで続行する）。削除の適用自体
 * （deleteRow）は本体処理であり、失敗すれば例外のまま伝播する。
 *
 * guard が渡された場合、各変更の適用直前に呼び出す。guard が例外を
 * 投げたら（例：セッション世代が変わった）適用を中断する。
 */
export async function applyChanges(
  store: ChangeStore,
  changes: SyncChange[],
  guard?: () => void,
): Promise<void> {
  const ordered = [...changes].sort((a, b) => {
    if (a.sync_revision !== b.sync_revision) return a.sync_revision - b.sync_revision
    if (a.table !== b.table) return a.table < b.table ? -1 : 1
    const ka = JSON.stringify(a.op === 'delete' ? a.row_key : rowKeyFor(a.table, a.row))
    const kb = JSON.stringify(b.op === 'delete' ? b.row_key : rowKeyFor(b.table, b.row))
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
  for (const change of ordered) {
    guard?.()
    if (!SYNC_TABLES.includes(change.table)) {
      throw new SyncApplyError(`unknown sync table: ${String(change.table)}`)
    }
    if (change.op === 'upsert') {
      await store.upsert(change.table, change.row)
    } else {
      if (change.table !== 'recipe_methods' && change.table !== 'recipe_tags') {
        throw new SyncApplyError(`delete event for unexpected table: ${change.table}`)
      }
      await store.deleteRow(change.table, change.row_key)
      try {
        await store.logDeletion(change.table, change.row_key, change.sync_revision)
      } catch {
        // 監査ログは補助処理。記録の失敗で同期本体を止めない。
      }
    }
  }
}

/** RPC 呼び出しの注入点。既定は supabase.rpc。テストで差し替える。 */
export type SyncRpc = (args: {
  cursor: number
  upper: number | null
  limit: number
}) => Promise<SyncPage>

export function createSupabaseSyncRpc(client: SupabaseClient): SyncRpc {
  return async ({ cursor, upper, limit }) => {
    const { data, error } = await client.rpc('get_sync_changes', {
      p_cursor: cursor,
      p_upper: upper,
      p_limit: limit,
    })
    if (error) throw new Error(`get_sync_changes failed: ${error.message}`)
    const page = data as unknown as SyncPage
    if (!page || !Array.isArray(page.changes)) {
      throw new Error('get_sync_changes returned an unexpected shape')
    }
    return page
  }
}

export interface SyncCycleResult {
  /** このサイクルで確定した上限 R。 */
  upperRevision: number
  /** 適用した変更の件数。 */
  appliedChanges: number
  /** 適用後のローカルカーソル（= R）。 */
  cursor: number
}

/**
 * 同期クライアント。1サイクルの手順（v2.5 §1.3）：
 * 1. 新規サイクル：p_cursor=0、p_upper=NULL で呼ぶ → サーバーが R を確定する。
 * 2. has_more の間、next_cursor を p_cursor に、初回に確定した R を
 *    p_upper に渡して繰り返す。R は取り直さない（SYN-19）。
 * 3. 全ページの取得・適用が成功したら、ローカルカーソルを R まで進める。
 *    ページ単位でも「適用完了した最後のリビジョン」まで進める（v2.3
 *    §4.5 項6）。途中失敗時はカーソルを進めないため、次回は同じ範囲
 *    から再実行でき、冪等な再適用になる（SYN-10）。
 *
 * 中断からの再開：ページ適用のたびにカーソルと確定済み R を一緒に
 * 保存しているため、前回サイクルが途中で止まっていた場合は保存済み
 * の (cursor, R) から再開する（p_cursor <= p_upper の検証に適合）。
 * 保存済み R が無い場合のみ新規サイクル（0, NULL）から始める。
 *
 * セッション世代ガード（session を渡した場合）：開始時に uid と世代を
 * 固定し、RPC 応答後・ページ適用中・カーソル保存前に確認する。同期中
 * にログアウト／ユーザー切替があった場合、その応答以降は Dexie へ
 * 適用せず SyncAbortedError でサイクルを破棄する。カーソルは適用済み
 * ページまでしか進んでいないため、正しいユーザーの再同期は冪等に
 * やり直せる。
 */
export class SyncClient {
  private readonly rpc: SyncRpc
  private readonly store: ChangeStore
  private readonly limit: number
  private readonly session: SessionManager | null
  private readonly expectedUid: string | null

  /**
   * session を渡すと世代ガードが有効になる（E4 の画面接続では必須）。
   * - uid は同期対象ユーザー。省略時は開始時点の session.uid を使う。
   * - store に uid がある場合（Dexie 実装）は uid と一致しなければ
   *   開始前に例外にする（同期先 DB が開始時 uid の DB である保証）。
   */
  constructor(options: {
    rpc: SyncRpc
    store: ChangeStore
    limit?: number
    session?: SessionManager
    uid?: string
  }) {
    this.rpc = options.rpc
    this.store = options.store
    this.limit = options.limit ?? SYNC_DEFAULT_LIMIT
    this.session = options.session ?? null
    this.expectedUid = options.uid ?? null
  }

  /** 1ページ取得する（検証つき）。 */
  async fetchPage(cursor: number, upper: number | null): Promise<SyncPage> {
    validateSyncArgs({ cursor, upper, limit: this.limit })
    return this.rpc({ cursor, upper, limit: this.limit })
  }

  /** 1サイクル分の同期を実行する。 */
  async syncCycle(): Promise<SyncCycleResult> {
    // 世代ガードの準備（E3 レビュー対応）：開始時に uid と世代を固定し、
    // RPC 応答後・Dexie 適用前・ページ適用中・カーソル保存前に毎回
    // 確認する。世代が変わっていたら SyncAbortedError で破棄し、
    // 古い同期が新しいユーザーの DB・画面・状態を更新しないようにする。
    const session = this.session
    let guardUid: string | null = null
    let guardGeneration: number | null = null
    if (session) {
      guardUid = this.expectedUid ?? session.uid
      if (guardUid === null) {
        throw new SyncAbortedError('sync started without an active session user')
      }
      if (session.uid !== guardUid) {
        throw new SyncAbortedError(
          `sync user mismatch: client=${guardUid} session=${session.uid ?? 'null'}`,
        )
      }
      if (this.store.uid !== undefined && this.store.uid !== guardUid) {
        throw new SyncApplyError(
          `change store belongs to a different user: store=${this.store.uid} sync=${guardUid}`,
        )
      }
      guardGeneration = session.generation
    }
    const assertCurrent = (): void => {
      if (!session || guardGeneration === null) return
      if (!session.isCurrent(guardGeneration) || session.uid !== guardUid) {
        throw new SyncAbortedError('session changed during sync; discarding stale cycle')
      }
    }
    // 中断からの再開：前回サイクルが途中で止まっていた場合（保存済み
    // カーソル < 保存済み R）のみ、保存済みの (cursor, R) から続ける。
    // 前回サイクルが完了済み（cursor == R）の場合は新規サイクル
    // （0, NULL）から始め、R 以後の新規変更を取りに行く。
    const saved = await this.store.getCursor()
    const resuming =
      saved.upperRevision !== null && saved.cursor < saved.upperRevision
    let cursor = resuming ? saved.cursor : 0
    let upper: number | null = resuming ? saved.upperRevision : null
    let appliedChanges = 0
    let upperRevision = resuming ? (saved.upperRevision as number) : 0

    for (;;) {
      assertCurrent()
      const page = await this.fetchPage(cursor, upper)
      // RPC 応答が返ってきた時点でもう一度確認する。応答待ちの間に
      // ログアウト／切替されていたら、この応答は Dexie へ適用しない。
      assertCurrent()
      if (upper === null) {
        // 初回応答で確定した R をこのサイクル全体で引き継ぐ。
        upperRevision = page.upper_revision
        upper = page.upper_revision
      } else if (page.upper_revision !== upperRevision) {
        throw new SyncApplyError(
          `upper_revision changed mid-cycle: ${upperRevision} -> ${page.upper_revision}`,
        )
      }
      // ページ適用中も変更ごとに世代を確認する（guard）。
      await applyChanges(this.store, page.changes, assertCurrent)
      appliedChanges += page.changes.length
      assertCurrent()
      // ページ適用が完了した時点で、適用済みの最後のリビジョンまで進める。
      await this.store.putCursor(page.next_cursor, upperRevision)
      cursor = page.next_cursor
      if (!page.has_more) break
    }

    assertCurrent()
    // 全ページ完了：カーソルを R まで進める（最終ページで既に進んでいる
    // 場合は同じ値の再書き込みになる）。
    await this.store.putCursor(upperRevision, upperRevision)
    return {
      upperRevision,
      appliedChanges,
      cursor: upperRevision,
    }
  }
}

/**
 * 分類マスタを取得する（同期対象外のため get_sync_changes では来ない。
 * RLS で認証済み全員が SELECT 可）。初回同期の前に呼んで Dexie へ
 * 入れる。サーバー側マスタは固定内容のため、取得失敗時はローカルの
 * 既存マスタ（src/masters.ts と同内容）で表示を継続できる。
 */
export async function fetchMasters(
  client: SupabaseClient,
): Promise<{ genres: MasterRow[]; dish_types: MasterRow[]; cooking_methods: MasterRow[] }> {
  const [genres, dishTypes, methods] = await Promise.all([
    client.from('genres').select('code,label,sort_order').order('sort_order'),
    client.from('dish_types').select('code,label,sort_order').order('sort_order'),
    client.from('cooking_methods').select('code,label,sort_order').order('sort_order'),
  ])
  for (const [name, res] of [
    ['genres', genres],
    ['dish_types', dishTypes],
    ['cooking_methods', methods],
  ] as const) {
    if (res.error) throw new Error(`fetch ${name} failed: ${res.error.message}`)
  }
  return {
    genres: (genres.data ?? []) as MasterRow[],
    dish_types: (dishTypes.data ?? []) as MasterRow[],
    cooking_methods: (methods.data ?? []) as MasterRow[],
  }
}
