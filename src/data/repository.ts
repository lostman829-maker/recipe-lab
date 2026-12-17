// レシピ研究所 E4-4: ReadRepository（Dexie実データの読み取り層）
// 正は承認済み詳細設計 v1.5.1 第7.2節（分類マスタのローカル保持）、
// 第7.3節（読み取り経路・Home・Repository責務・購読と再描画）、
// 実装準備計画 v1.7 E4-4。
//
// - 画面の通常読み取りはDexieから行う。Supabaseから直接業務データを
//   SELECTして表示する方式は採用しない。
// - マスタはDexieを優先し、Dexieが空の場合だけ固定マスタ
//   （src/masters.ts）を表示用フォールバックとして使う。
// - 論理削除済みは通常表示から除外する。集計でも除外する。
// - スナップショットJSONは書き換えず、そのまま画面用に渡す。

import { useEffect, useRef, useState } from 'react'
import { liveQuery } from 'dexie'
import { COOKING_METHODS, DISH_TYPES, GENRES, researchStatusLabel } from '../masters'
import type { ResearchStatus } from '../types'
import type { RecipeDb } from './db'
import type {
  CookingRecordRow,
  MasterRow,
  RecipeMethodRow,
  RecipeRow,
} from './schema'

export interface Masters {
  genres: MasterRow[]
  dish_types: MasterRow[]
  cooking_methods: MasterRow[]
}

/** マスタの取得元。サーバー未取得であることが画面で分かるようにする。 */
export type MasterSource = 'server' | 'local' | 'fixed'

/**
 * 承認済み必須マスタコード（ジャンル8・料理区分9・調理法11で固定）。
 * 取得値の検証では、これらがすべて存在し重複がないことを確認する。
 * 未知コードはサーバーが正であるため拒否せず保持する（第4.4節手順7）。
 */
export const REQUIRED_MASTER_CODES: Readonly<Record<keyof Masters, readonly string[]>> = {
  genres: GENRES.map((m) => m.code),
  dish_types: DISH_TYPES.map((m) => m.code),
  cooking_methods: COOKING_METHODS.map((m) => m.code),
}

export function validateMasters(masters: Masters): boolean {
  for (const kind of ['genres', 'dish_types', 'cooking_methods'] as const) {
    const codes = masters[kind].map((m) => m.code)
    if (new Set(codes).size !== codes.length) return false
    for (const required of REQUIRED_MASTER_CODES[kind]) {
      if (!codes.includes(required)) return false
    }
    for (const row of masters[kind]) {
      if (!row.code || !row.label) return false
    }
  }
  return true
}

/** 固定マスタ（表示用フォールバック。サーバー値を上書きしたとは扱わない）。 */
export function fixedMasters(): Masters {
  const toRows = (items: typeof GENRES): MasterRow[] =>
    items.map((m) => ({ code: m.code, label: m.label, sort_order: m.sortOrder }))
  return {
    genres: toRows(GENRES),
    dish_types: toRows(DISH_TYPES),
    cooking_methods: toRows(COOKING_METHODS),
  }
}

function labelOf(rows: MasterRow[], code: string | null): string | null {
  if (!code) return null
  return rows.find((r) => r.code === code)?.label ?? code
}

export interface HomeRecipe {
  id: string
  title: string
  genreLabel: string | null
  dishTypeLabel: string | null
  methodLabels: string[]
  researchStatus: ResearchStatus
  researchStatusLabel: string
  isFavorite: boolean
  updatedAt: string
  /** 論理削除済みを除いた調理回数。 */
  cookingCount: number
}

export interface HomeRecord {
  id: string
  recipeId: string
  /** 記録のsnapshotを正とする（当時の表示を維持する）。 */
  title: string
  versionNo: number | null
  cookedAt: string
  ratingOverallAuto: number | null
  ratingOverallManual: number | null
}

export interface HomeData {
  recent: HomeRecipe[]
  favorites: HomeRecipe[]
  recentRecords: HomeRecord[]
  /** ローカルに表示できる業務データが1件でもあるか。 */
  hasLocalData: boolean
}

function toHomeRecipe(
  row: RecipeRow,
  methodCodes: string[],
  masters: Masters,
  cookingCount: number,
): HomeRecipe {
  return {
    id: row.id,
    title: row.title,
    genreLabel: labelOf(masters.genres, row.genre_code),
    dishTypeLabel: labelOf(masters.dish_types, row.dish_type_code),
    methodLabels: methodCodes
      .map((code) => labelOf(masters.cooking_methods, code))
      .filter((label): label is string => label !== null),
    researchStatus: row.research_status,
    researchStatusLabel: researchStatusLabel(row.research_status),
    isFavorite: row.is_favorite,
    updatedAt: row.updated_at,
    cookingCount,
  }
}

function snapshotTitleVersion(record: CookingRecordRow): {
  title: string
  versionNo: number | null
} {
  const recipe = (record.snapshot as { recipe?: unknown } | null)?.recipe as
    | { title?: unknown; version_no?: unknown }
    | undefined
  return {
    title: typeof recipe?.title === 'string' ? recipe.title : '（タイトル不明）',
    versionNo: typeof recipe?.version_no === 'number' ? recipe.version_no : null,
  }
}

function toNumberOrNull(value: number | string | null): number | null {
  if (value === null) return null
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : null
}

/**
 * Dexie行からHome表示モデルを組み立てる純粋関数（第7.3節）。
 * - 最近更新したレシピ: deleted_at IS NULL、updated_at降順、上位limit件
 * - お気に入り: 上記のうちis_favorite、updated_at降順、上位limit件
 * - 最近の調理記録: deleted_at IS NULL、cooked_at降順、上位limit件
 */
export function buildHomeData(
  recipes: RecipeRow[],
  methods: RecipeMethodRow[],
  records: CookingRecordRow[],
  masters: Masters,
  limit = 3,
): HomeData {
  const methodsByRecipe = new Map<string, string[]>()
  for (const method of methods) {
    const list = methodsByRecipe.get(method.recipe_id) ?? []
    list.push(method.method_code)
    methodsByRecipe.set(method.recipe_id, list)
  }
  const activeRecords = records.filter((r) => r.deleted_at === null)
  const cookingCountByRecipe = new Map<string, number>()
  for (const record of activeRecords) {
    cookingCountByRecipe.set(
      record.recipe_id,
      (cookingCountByRecipe.get(record.recipe_id) ?? 0) + 1,
    )
  }

  const activeRecipes = recipes
    .filter((r) => r.deleted_at === null)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))
  const toModel = (row: RecipeRow): HomeRecipe =>
    toHomeRecipe(
      row,
      methodsByRecipe.get(row.id) ?? [],
      masters,
      cookingCountByRecipe.get(row.id) ?? 0,
    )

  const recentRecords = [...activeRecords]
    .sort((a, b) => (a.cooked_at < b.cooked_at ? 1 : a.cooked_at > b.cooked_at ? -1 : 0))
    .slice(0, limit)
    .map((record): HomeRecord => {
      const { title, versionNo } = snapshotTitleVersion(record)
      return {
        id: record.id,
        recipeId: record.recipe_id,
        title,
        versionNo,
        cookedAt: record.cooked_at,
        ratingOverallAuto: toNumberOrNull(record.rating_overall_auto),
        ratingOverallManual: record.rating_overall_manual,
      }
    })

  return {
    recent: activeRecipes.slice(0, limit).map(toModel),
    favorites: activeRecipes.filter((r) => r.is_favorite).slice(0, limit).map(toModel),
    recentRecords,
    hasLocalData: activeRecipes.length > 0 || activeRecords.length > 0,
  }
}

export class ReadRepository {
  private readonly db: RecipeDb

  constructor(db: RecipeDb) {
    this.db = db
  }

  /**
   * Dexieのマスタを読む。第7.2節どおりDexieを優先し、3種すべてが
   * 0件（Dexieが完全に空）の場合だけ固定マスタをフォールバックとして
   * 返し、取得元を区別する。一部種別だけ0件の部分欠損では、残りの
   * ローカルマスタ（未知コードを含む）を固定マスタで全置換せず、
   * ローカル値をそのまま返す。欠けた種別のコードはラベル解決時に
   * コードのまま表示される。putMastersはトランザクション内で
   * 入れ替えるため、部分欠損は通常発生しない想定である。
   */
  async getMasters(): Promise<{ masters: Masters; source: 'local' | 'fixed' }> {
    const [genres, dishTypes, methods] = await Promise.all([
      this.db.genres.orderBy('sort_order').toArray(),
      this.db.dish_types.orderBy('sort_order').toArray(),
      this.db.cooking_methods.orderBy('sort_order').toArray(),
    ])
    if (genres.length === 0 && dishTypes.length === 0 && methods.length === 0) {
      return { masters: fixedMasters(), source: 'fixed' }
    }
    const strip = (rows: typeof genres): MasterRow[] =>
      rows.map((r) => ({ code: r.code, label: r.label, sort_order: r.sort_order }))
    return {
      masters: {
        genres: strip(genres),
        dish_types: strip(dishTypes),
        cooking_methods: strip(methods),
      },
      source: 'local',
    }
  }

  /** Home表示データ（Dexie実データ、読み取り専用）。 */
  async getHomeData(limit = 3): Promise<HomeData> {
    const [{ masters }, recipes, methods, records] = await Promise.all([
      this.getMasters(),
      this.db.recipes.toArray(),
      this.db.recipe_methods.toArray(),
      this.db.cooking_records.toArray(),
    ])
    return buildHomeData(recipes, methods, records, masters, limit)
  }
}

/** 購読の所有者（uid＋世代）。世代が進んだら旧購読の結果は無効になる。 */
export interface DexieQueryIdentity {
  uid: string
  generation: number
}

/** uid／世代付きで保持する購読結果。 */
export interface DexieQueryValue<T> {
  identity: DexieQueryIdentity
  value: T
}

/**
 * 購読開始時に捕捉したidentityが現在のidentityと一致するか（第7.3節）。
 * 遅延通知が世代切替後に届いた場合はfalseとなり、結果は破棄される。
 */
export function isDexieQueryIdentityCurrent(
  captured: DexieQueryIdentity,
  current: DexieQueryIdentity,
): boolean {
  return captured.uid === current.uid && captured.generation === current.generation
}

/**
 * 保持中の値が現在のuid／世代のものの場合だけ返す。
 * 世代切替直後で新購読の結果がまだ来ていない間はundefinedとなり、
 * 旧世代の値を表示し続けない。
 */
export function selectDexieQueryValue<T>(
  tagged: DexieQueryValue<T> | undefined,
  current: DexieQueryIdentity,
): T | undefined {
  if (!tagged) return undefined
  return isDexieQueryIdentityCurrent(tagged.identity, current)
    ? tagged.value
    : undefined
}

/**
 * Dexie購読Hook（liveQueryの小さなラッパー。新規ライブラリは追加しない）。
 * 購読開始時のuidと世代を保持し、結果を受け取る直前に最新のuid／世代
 * （refで追跡）と照合する。不一致なら結果を破棄する。値はuid／世代付き
 * で保持し、現在の組み合わせと一致しない古い値は返さない。
 * ログアウト／切替時は購読を解除する。
 * 初期値はundefined（呼び出し側は既存ローカルデータの即時表示と
 * スケルトン表示を区別する）。
 */
export function useDexieQuery<T>(
  uid: string,
  generation: number,
  query: () => Promise<T>,
  deps: readonly unknown[],
): T | undefined {
  const [tagged, setTagged] = useState<DexieQueryValue<T> | undefined>(undefined)
  // 最新のuid／世代。購読コールバックのクロージャ値ではなくこちらと
  // 照合することで、世代切替後の遅延通知を破棄できる。
  const latestIdentityRef = useRef<DexieQueryIdentity>({ uid, generation })
  useEffect(() => {
    latestIdentityRef.current = { uid, generation }
  }, [uid, generation])
  useEffect(() => {
    const captured: DexieQueryIdentity = { uid, generation }
    let active = true
    const subscription = liveQuery(query).subscribe({
      next: (result) => {
        if (!active) return
        if (!isDexieQueryIdentityCurrent(captured, latestIdentityRef.current)) return
        setTagged({ identity: captured, value: result })
      },
      error: () => {
        // 読み取り失敗時は既存表示を消さない。同期状態側で通知する。
      },
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
    // depsは呼び出し側が指定する再購読条件。uid・generationの変更でも
    // 必ず再購読するようHook側でも依存に含める。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, generation, ...deps])
  return selectDexieQueryValue(tagged, { uid, generation })
}
