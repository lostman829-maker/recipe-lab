// レシピ研究所 P0-1 型定義
// 正は P0-1 詳細設計書 v2.3（全文）＋ v2.4 / v2.5 差分。
// 本プロジェクトのデータ層はモック実装のため、材料・工程はバージョンに内包して保持するが、
// 項目・列挙値・スナップショット構造は設計書のテーブル定義に合わせている。

export type RecipeKind = 'single' | 'part' | 'composite'

export type ResearchStatus = 'researching' | 'established' | 'paused'

export interface MasterItem {
  code: string
  label: string
  sortOrder: number
}

export interface Ingredient {
  id: string
  name: string
  /** A形式（数値＋単位）の場合のみ値を持つ */
  amount: number | null
  unit: string | null
  /** B形式（自由入力）の場合のみ値を持つ */
  amountText: string | null
  groupName: string | null
  sortOrder: number
}

export interface RecipeStep {
  id: string
  body: string
  heat: string | null
  durationSec: number | null
  sortOrder: number
}

export interface RecipeVersion {
  id: string
  recipeId: string
  versionNo: number
  note: string | null
  createdAt: string
  ingredients: Ingredient[]
  steps: RecipeStep[]
}

export interface Recipe {
  id: string
  title: string
  kind: RecipeKind
  genreCode: string | null
  dishTypeCode: string | null
  /** 調理方法は複数選択（recipe_methods 相当） */
  methodCodes: string[]
  researchStatus: ResearchStatus
  currentVersionId: string | null
  isFavorite: boolean
  memo: string | null
  tagIds: string[]
  createdAt: string
  updatedAt: string
  revision: number
  deletedAt: string | null
}

export interface Tag {
  id: string
  name: string
  deletedAt: string | null
}

/** スナップショット内の分類（code と作成時点の表示名を保持） */
export interface SnapshotClassificationEntry {
  code: string
  label: string
}

export interface SnapshotIngredient {
  name: string
  amount: number | null
  unit: string | null
  amount_text: string | null
  group_name: string | null
  /** P1（複合レシピ）予約。P0-1 では null */
  component: string | null
}

export interface SnapshotStep {
  body: string
  heat: string | null
  duration_sec: number | null
}

/** 調理記録のスナップショット JSON（設計書 第③章 3.1） */
export interface RecipeSnapshot {
  schema_version: number
  captured_at: string
  recipe: {
    id: string
    title: string
    kind: RecipeKind
    version_id: string
    version_no: number
    version_note: string | null
  }
  classification: {
    genre: SnapshotClassificationEntry | null
    dish_type: SnapshotClassificationEntry | null
    methods: SnapshotClassificationEntry[]
  }
  ingredients: SnapshotIngredient[]
  steps: SnapshotStep[]
  /** P1（複合レシピ）予約。P0-1 では空配列 */
  components: unknown[]
}

export interface RecordActuals {
  schema_version: number
  notes: string
  temperature_c: number | null
  duration_sec: number | null
}

export interface IndividualRatings {
  taste: number | null
  texture: number | null
  aroma: number | null
  look: number | null
  ease: number | null
}

export interface CookingRecord {
  id: string
  recipeId: string
  recipeVersionId: string
  snapshot: RecipeSnapshot
  cookedAt: string
  ratings: IndividualRatings
  /** 入力済み項目のみの平均（小数第2位まで保持）。全未入力なら null */
  ratingOverallAuto: number | null
  /** 手動調整値。null なら自動値を採用 */
  ratingOverallManual: number | null
  memo: string | null
  actuals: RecordActuals | null
  createdAt: string
  updatedAt: string
  revision: number
  deletedAt: string | null
}

/** 有効総合評価 = coalesce(手動, round(自動))（設計書 第③章 3.3） */
export function effectiveRating(r: CookingRecord): number | null {
  if (r.ratingOverallManual != null) return r.ratingOverallManual
  if (r.ratingOverallAuto != null) return Math.round(r.ratingOverallAuto)
  return null
}

/** 個別評価から自動総合（小数第2位まで）を算出する */
export function computeAutoRating(ratings: IndividualRatings): number | null {
  const values = [ratings.taste, ratings.texture, ratings.aroma, ratings.look, ratings.ease].filter(
    (v): v is number => v != null,
  )
  if (values.length === 0) return null
  const avg = values.reduce((a, b) => a + b, 0) / values.length
  return Math.round(avg * 100) / 100
}
