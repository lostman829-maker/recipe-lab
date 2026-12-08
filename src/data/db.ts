// レシピ研究所 P0-1 データ層：Dexie（ユーザー別ローカル DB）
// 正は詳細設計 v2.3 第④章 4.5／4.6、v2.2 第⑧章 E3。
// DB 名にユーザー ID を含め、開くのはログイン中ユーザーの DB のみ。
// ログアウトしてもローカル DB は残し、再ログインで再開できる。
// 削除時は接続を閉じてから削除する（session.ts が保証する）。

import Dexie, { type Table } from 'dexie'
import type { ChangeStore } from './sync'
import { SessionAbortedError, type SessionManager } from './session'
import type { Draft, DraftKind, DraftStore } from './drafts'
import type {
  CookingRecordRow,
  MasterRow,
  RecipeMethodRow,
  RecipeRow,
  RecipeTagRow,
  RecipeVersionIngredientRow,
  RecipeVersionRow,
  RecipeVersionStepRow,
  RowKey,
  SyncRow,
  SyncTableName,
  TagRow,
} from './schema'

export const DB_NAME_PREFIX = 'recipe-lab'

export function dbNameForUser(uid: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(uid)) {
    throw new Error('dbNameForUser: invalid uid')
  }
  return `${DB_NAME_PREFIX}-${uid}`
}

export interface SyncMeta {
  /** 固定キー 'cursor' の1行だけを使う。 */
  key: 'cursor'
  cursor: number
  /** 確定済みの上限 R（サイクル途中のみ意味を持つ。完了時は cursor と同じ）。 */
  upperRevision: number | null
  updatedAt: string
}

export interface SyncDeletionLog {
  /**
   * 一意キー（主キー）。(table, rowKey, syncRevision) から決定的に作る。
   * 同じ削除イベントを再適用しても put で同じ行に上書きされるため、
   * 監査ログが重複しない（E3 レビュー対応）。
   */
  key: string
  table: 'recipe_methods' | 'recipe_tags'
  rowKey: RowKey
  syncRevision: number
  appliedAt: string
}

/**
 * 削除イベントの一意キーを作る。rowKey はキーを辞書順に並べて
 * 安定した文字列にする（同じ内容ならキー順が違っても同じキーになる）。
 */
export function deletionLogKey(
  table: 'recipe_methods' | 'recipe_tags',
  rowKey: RowKey,
  syncRevision: number,
): string {
  const row = Object.keys(rowKey)
    .sort()
    .map((k) => `${k}=${rowKey[k]}`)
    .join('&')
  return `${table}:${syncRevision}:${row}`
}

export interface MasterTableRow extends MasterRow {
  kind: 'genres' | 'dish_types' | 'cooking_methods'
}

/** 複合 PK テーブル用の Dexie キー（[recipe_id, tag_id] 等）。 */
function compositeKey(table: SyncTableName, rowKey: RowKey): [string, string] {
  if (table === 'recipe_tags') return [rowKey.recipe_id, rowKey.tag_id]
  if (table === 'recipe_methods') return [rowKey.recipe_id, rowKey.method_code]
  throw new Error(`compositeKey: ${table} has no composite key`)
}

export class RecipeDb extends Dexie {
  recipes!: Table<RecipeRow, string>
  recipe_versions!: Table<RecipeVersionRow, string>
  recipe_version_ingredients!: Table<RecipeVersionIngredientRow, string>
  recipe_version_steps!: Table<RecipeVersionStepRow, string>
  cooking_records!: Table<CookingRecordRow, string>
  tags!: Table<TagRow, string>
  recipe_tags!: Table<RecipeTagRow, [string, string]>
  recipe_methods!: Table<RecipeMethodRow, [string, string]>
  genres!: Table<MasterTableRow, string>
  dish_types!: Table<MasterTableRow, string>
  cooking_methods!: Table<MasterTableRow, string>
  sync_meta!: Table<SyncMeta, string>
  drafts!: Table<Draft, string>
  sync_deletion_log!: Table<SyncDeletionLog, string>

  /** この DB が属するユーザー。接続登録や同期先の照合に使う。 */
  readonly uid: string

  constructor(uid: string) {
    super(dbNameForUser(uid))
    this.uid = uid
    this.version(1).stores({
      recipes: 'id, owner_id, updated_at, sync_revision',
      recipe_versions: 'id, recipe_id, [recipe_id+version_no], sync_revision',
      recipe_version_ingredients: 'id, version_id, [version_id+sort_order], sync_revision',
      recipe_version_steps: 'id, version_id, [version_id+sort_order], sync_revision',
      cooking_records: 'id, owner_id, recipe_id, cooked_at, sync_revision',
      tags: 'id, owner_id, name, sync_revision',
      recipe_tags: '[recipe_id+tag_id], recipe_id, tag_id, sync_revision',
      recipe_methods: '[recipe_id+method_code], recipe_id, method_code, sync_revision',
      genres: 'code, sort_order',
      dish_types: 'code, sort_order',
      cooking_methods: 'code, sort_order',
      sync_meta: 'key',
      drafts: 'key, kind, updatedAt',
      sync_deletions_log: '++id, table, syncRevision',
    })
    // v2：削除監査ログを、(table, rowKey, syncRevision) 由来の一意キーを
    // 主キーとする新テーブル sync_deletion_log へ移す（再適用時の重複
    // 登録をキー設計で防ぐ）。Dexie は既存テーブルの主キー変更を
    // サポートしない（UpgradeError になる）ため、旧テーブルは廃止して
    // 新テーブルを作る。監査ログは補助データなので旧行は引き継がない。
    this.version(2).stores({
      sync_deletions_log: null,
      sync_deletion_log: 'key, table, syncRevision',
    })
  }
}

/** RecipeDb を ChangeStore として使うアダプタ。 */
export class DexieChangeStore implements ChangeStore {
  private readonly db: RecipeDb

  /** このストアが書き込む先のユーザー（DB の uid）。同期側の照合用。 */
  readonly uid: string

  constructor(db: RecipeDb) {
    this.db = db
    this.uid = db.uid
  }

  async upsert(table: SyncTableName, row: SyncRow): Promise<void> {
    switch (table) {
      case 'recipes':
        await this.db.recipes.put(row as RecipeRow)
        break
      case 'recipe_versions':
        await this.db.recipe_versions.put(row as RecipeVersionRow)
        break
      case 'recipe_version_ingredients':
        await this.db.recipe_version_ingredients.put(row as RecipeVersionIngredientRow)
        break
      case 'recipe_version_steps':
        await this.db.recipe_version_steps.put(row as RecipeVersionStepRow)
        break
      case 'cooking_records':
        await this.db.cooking_records.put(row as CookingRecordRow)
        break
      case 'tags':
        await this.db.tags.put(row as TagRow)
        break
      case 'recipe_tags':
        await this.db.recipe_tags.put(row as RecipeTagRow)
        break
      case 'recipe_methods':
        await this.db.recipe_methods.put(row as RecipeMethodRow)
        break
    }
  }

  async deleteRow(table: SyncTableName, rowKey: RowKey): Promise<void> {
    if (table === 'recipe_tags' || table === 'recipe_methods') {
      await this.db[table].delete(compositeKey(table, rowKey))
      return
    }
    throw new Error(`deleteRow: ${table} does not support delete events`)
  }

  async logDeletion(
    table: SyncTableName,
    rowKey: RowKey,
    syncRevision: number,
  ): Promise<void> {
    if (table !== 'recipe_methods' && table !== 'recipe_tags') return
    // 主キーが (table, rowKey, syncRevision) 由来の一意キーなので、
    // 同じ削除イベントの再適用は put で同じ行を上書きし、重複しない。
    await this.db.sync_deletion_log.put({
      key: deletionLogKey(table, rowKey, syncRevision),
      table,
      rowKey,
      syncRevision,
      appliedAt: new Date().toISOString(),
    })
  }

  async getCursor(): Promise<{ cursor: number; upperRevision: number | null }> {
    const meta = await this.db.sync_meta.get('cursor')
    return { cursor: meta?.cursor ?? 0, upperRevision: meta?.upperRevision ?? null }
  }

  async putCursor(cursor: number, upperRevision: number): Promise<void> {
    await this.db.sync_meta.put({
      key: 'cursor',
      cursor,
      upperRevision,
      updatedAt: new Date().toISOString(),
    })
  }
}

/** RecipeDb を DraftStore として使うアダプタ。 */
export class DexieDraftStore implements DraftStore {
  private readonly db: RecipeDb

  constructor(db: RecipeDb) {
    this.db = db
  }

  getDraft(key: string): Promise<Draft | undefined> {
    return this.db.drafts.get(key)
  }

  putDraft(draft: Draft): Promise<void> {
    return this.db.drafts.put(draft).then(() => undefined)
  }

  deleteDraft(key: string): Promise<void> {
    return this.db.drafts.delete(key).then(() => undefined)
  }

  listDrafts(kind: DraftKind): Promise<Draft[]> {
    return this.db.drafts.where('kind').equals(kind).toArray()
  }
}

/**
 * ユーザーのローカル DB を開き、接続をセッションへ uid 付きで登録する
 * （E4 のログイン直後に呼ぶ想定）。ログアウト／ユーザー切替／対象
 * ユーザーのデータ削除のときは、SessionManager がこの接続を閉じる。
 *
 * 競合への防御（E3 最終レビュー対応）：DB オープンの待機中にユーザーが
 * 切り替わると、この DB が遅れて登録され、新ユーザーの接続を閉じて
 * しまう可能性がある。そのため、開いた直後にセッションのユーザーと
 * 対象 uid が一致するか確認し、不一致なら開いた DB を閉じて登録せず、
 * SessionAbortedError で中断する。registerDbConnection 側にも同じ
 * 照合がある（二重の防御）。
 */
export async function openUserDb(session: SessionManager, uid: string): Promise<RecipeDb> {
  const db = new RecipeDb(uid)
  await db.open()
  if (session.uid !== uid) {
    db.close()
    throw new SessionAbortedError(
      `openUserDb: session user changed while opening the db for "${uid}"`,
    )
  }
  await session.registerDbConnection(uid, async () => {
    db.close()
  })
  return db
}

/** マスタ3種を Dexie へ入れる（fetchMasters の結果用）。 */
export async function putMasters(
  db: RecipeDb,
  masters: { genres: MasterRow[]; dish_types: MasterRow[]; cooking_methods: MasterRow[] },
): Promise<void> {
  await db.transaction('rw', db.genres, db.dish_types, db.cooking_methods, async () => {
    await db.genres.clear()
    await db.dish_types.clear()
    await db.cooking_methods.clear()
    await db.genres.bulkAdd(masters.genres.map((r) => ({ ...r, kind: 'genres' as const })))
    await db.dish_types.bulkAdd(
      masters.dish_types.map((r) => ({ ...r, kind: 'dish_types' as const })),
    )
    await db.cooking_methods.bulkAdd(
      masters.cooking_methods.map((r) => ({ ...r, kind: 'cooking_methods' as const })),
    )
  })
}
