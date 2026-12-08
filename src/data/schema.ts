// レシピ研究所 P0-1 データ層：サーバー行型（snake_case）
// 正は基本設計 v1.1＋詳細設計 v2.3 第①章 1.3／v2.4／v2.5。
// E3 はデータ層のみ。UI（src/store.tsx のモック）には接続しない。

/** 同期対象テーブル（v2.3 第④章 4.5 項8）。分類マスタ・profiles・
// request_keys・user_sync_state は同期対象外。sync_deletions は
// delete イベントの供給元であり、upsert としては決して返らない。 */
export type SyncTableName =
  | 'recipes'
  | 'recipe_versions'
  | 'recipe_version_ingredients'
  | 'recipe_version_steps'
  | 'cooking_records'
  | 'tags'
  | 'recipe_tags'
  | 'recipe_methods'

export const SYNC_TABLES: readonly SyncTableName[] = [
  'recipes',
  'recipe_versions',
  'recipe_version_ingredients',
  'recipe_version_steps',
  'cooking_records',
  'tags',
  'recipe_tags',
  'recipe_methods',
]

/** 複合主キーを含む行キー（v2.3 第①章 1.3 sync_deletions の row_key 形式）。 */
export type RowKey = Record<string, string>

export interface RecipeRow {
  id: string
  owner_id: string
  title: string
  kind: 'single' | 'part' | 'composite'
  genre_code: string | null
  dish_type_code: string | null
  research_status: 'researching' | 'established' | 'paused'
  current_version_id: string | null
  is_favorite: boolean
  memo: string | null
  created_at: string
  updated_at: string
  revision: number
  deleted_at: string | null
  sync_revision: number
}

export interface RecipeVersionRow {
  id: string
  recipe_id: string
  version_no: number
  note: string | null
  created_by_ai_proposal_id: string | null
  created_at: string
  sync_revision: number
}

export interface RecipeVersionIngredientRow {
  id: string
  version_id: string
  name: string
  /** numeric(10,3)。PostgREST 経由では数値または文字列で届くため両対応する。 */
  amount: number | string | null
  unit: string | null
  amount_text: string | null
  group_name: string | null
  sort_order: number
  sync_revision: number
}

export interface RecipeVersionStepRow {
  id: string
  version_id: string
  body: string
  heat: string | null
  duration_sec: number | null
  sort_order: number
  sync_revision: number
}

export interface CookingRecordRow {
  id: string
  owner_id: string
  recipe_id: string
  recipe_version_id: string
  snapshot: Record<string, unknown>
  cooked_at: string
  rating_taste: number | null
  rating_texture: number | null
  rating_aroma: number | null
  rating_look: number | null
  rating_ease: number | null
  rating_overall_auto: number | string | null
  rating_overall_manual: number | null
  memo: string | null
  actuals: Record<string, unknown> | null
  created_at: string
  updated_at: string
  revision: number
  deleted_at: string | null
  sync_revision: number
}

export interface TagRow {
  id: string
  owner_id: string
  name: string
  created_at: string
  updated_at: string
  revision: number
  deleted_at: string | null
  sync_revision: number
}

export interface RecipeTagRow {
  recipe_id: string
  tag_id: string
  created_at: string
  sync_revision: number
}

export interface RecipeMethodRow {
  recipe_id: string
  method_code: string
  created_at: string
  sync_revision: number
}

/** 同期対象テーブルの行（upsert 時の row 全体）。 */
export type SyncRow =
  | RecipeRow
  | RecipeVersionRow
  | RecipeVersionIngredientRow
  | RecipeVersionStepRow
  | CookingRecordRow
  | TagRow
  | RecipeTagRow
  | RecipeMethodRow

/** 分類マスタ行（同期対象外。直接 SELECT で取得する）。 */
export interface MasterRow {
  code: string
  label: string
  sort_order: number
}

/** get_sync_changes の返す変更1件（v2.3 第④章 4.5 項5）。 */
export type SyncChange =
  | {
      table: SyncTableName
      op: 'upsert'
      sync_revision: number
      row: SyncRow
    }
  | {
      table: 'recipe_methods' | 'recipe_tags'
      op: 'delete'
      sync_revision: number
      row_key: RowKey
    }

/** get_sync_changes の応答全体（v2.3 第④章 4.5）。 */
export interface SyncPage {
  changes: SyncChange[]
  next_cursor: number
  upper_revision: number
  has_more: boolean
}

/**
 * 行から主キー（row_key）を抽出する。単独 PK のテーブルは {id}、
 * 複合 PK は v2.3 第①章 1.3 の sync_deletions 形式と同じ形にする。
 */
export function rowKeyFor(table: SyncTableName, row: SyncRow): RowKey {
  switch (table) {
    case 'recipe_tags': {
      const r = row as RecipeTagRow
      return { recipe_id: r.recipe_id, tag_id: r.tag_id }
    }
    case 'recipe_methods': {
      const r = row as RecipeMethodRow
      return { recipe_id: r.recipe_id, method_code: r.method_code }
    }
    default:
      return { id: (row as { id: string }).id }
  }
}
