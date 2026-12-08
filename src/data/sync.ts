// レシピ研究所 P0-1 データ層：同期クライアント（リビジョン方式）
// 正は詳細設計 v2.3 第④章 4.5、v2.4 第2章（入力値検証）、v2.5 第1章
// （初回同期・上限 R の引き継ぎ）＋移行 0001_p01_e2.sql の
// get_sync_changes。認証付きの実同期テストは E3/E4 後に行うため、
// ここでは認証なしで検証できる部分（検証・適用・カーソル管理）を
// 純粋関数として切り出し、RPC 呼び出しだけを薄く包む。

import type { SupabaseClient } from '@supabase/supabase-js'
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
  upsert(table: SyncTableName, row: SyncRow): Promise<void>
  deleteRow(table: SyncTableName, rowKey: RowKey): Promise<void>
  /** 適用済み削除イベントの監査ログ（SYN-09 の確認用）。失敗しても同期は止めない。 */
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
 */
export async function applyChanges(store: ChangeStore, changes: SyncChange[]): Promise<void> {
  const ordered = [...changes].sort((a, b) => {
    if (a.sync_revision !== b.sync_revision) return a.sync_revision - b.sync_revision
    if (a.table !== b.table) return a.table < b.table ? -1 : 1
    const ka = JSON.stringify(a.op === 'delete' ? a.row_key : rowKeyFor(a.table, a.row))
    const kb = JSON.stringify(b.op === 'delete' ? b.row_key : rowKeyFor(b.table, b.row))
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
  for (const change of ordered) {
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
      await store.logDeletion(change.table, change.row_key, change.sync_revision)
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
 */
export class SyncClient {
  private readonly rpc: SyncRpc
  private readonly store: ChangeStore
  private readonly limit: number

  constructor(options: { rpc: SyncRpc; store: ChangeStore; limit?: number }) {
    this.rpc = options.rpc
    this.store = options.store
    this.limit = options.limit ?? SYNC_DEFAULT_LIMIT
  }

  /** 1ページ取得する（検証つき）。 */
  async fetchPage(cursor: number, upper: number | null): Promise<SyncPage> {
    validateSyncArgs({ cursor, upper, limit: this.limit })
    return this.rpc({ cursor, upper, limit: this.limit })
  }

  /** 1サイクル分の同期を実行する。 */
  async syncCycle(): Promise<SyncCycleResult> {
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
      const page = await this.fetchPage(cursor, upper)
      if (upper === null) {
        // 初回応答で確定した R をこのサイクル全体で引き継ぐ。
        upperRevision = page.upper_revision
        upper = page.upper_revision
      } else if (page.upper_revision !== upperRevision) {
        throw new SyncApplyError(
          `upper_revision changed mid-cycle: ${upperRevision} -> ${page.upper_revision}`,
        )
      }
      await applyChanges(this.store, page.changes)
      appliedChanges += page.changes.length
      // ページ適用が完了した時点で、適用済みの最後のリビジョンまで進める。
      await this.store.putCursor(page.next_cursor, upperRevision)
      cursor = page.next_cursor
      if (!page.has_more) break
    }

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
