import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import type {
  CookingRecord,
  IndividualRatings,
  Ingredient,
  Recipe,
  RecipeStep,
  RecordActuals,
  RecipeVersion,
} from './types'
import { computeAutoRating } from './types'
import { buildSnapshot, initialDB, type MockDB } from './mock'

// データ層のモック実装。
// 本来は Supabase + IndexedDB(Dexie) が正だが、E1/UIプロトタイプでは
// インメモリ＋localStorage で設計書の操作セマンティクスを再現する。
// （バージョン不変、正式版は明示切替のみ、スナップショットは作成時点の内容で固定、等）

const STORAGE_KEY = 'recipe-lab-mock-db-v1'

function loadDB(): MockDB {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return JSON.parse(raw) as MockDB
  } catch {
    // 破損時は初期データで復旧する
  }
  return initialDB()
}

export interface RecipeMetaInput {
  title: string
  genreCode: string | null
  dishTypeCode: string | null
  methodCodes: string[]
  researchStatus: Recipe['researchStatus']
  memo: string | null
  tagIds: string[]
  newTagNames: string[]
}

export interface RecordInput {
  recipeId: string
  recipeVersionId: string
  cookedAt: string
  ratings: IndividualRatings
  ratingOverallManual: number | null
  memo: string | null
  actuals: RecordActuals | null
}

interface Store {
  db: MockDB
  activeRecipes: Recipe[]
  deletedRecipes: Recipe[]
  activeRecords: CookingRecord[]
  versionsOf: (recipeId: string) => RecipeVersion[]
  versionById: (id: string) => RecipeVersion | undefined
  recipeById: (id: string) => Recipe | undefined
  recordsOf: (recipeId: string) => CookingRecord[]
  toggleFavorite: (recipeId: string) => void
  createRecipe: (meta: RecipeMetaInput, note: string | null, ingredients: Ingredient[], steps: RecipeStep[]) => Recipe
  saveRecipeMeta: (recipeId: string, meta: RecipeMetaInput) => void
  createVersion: (recipeId: string, note: string | null, ingredients: Ingredient[], steps: RecipeStep[]) => RecipeVersion
  setCurrentVersion: (recipeId: string, versionId: string) => void
  deleteRecipe: (recipeId: string) => void
  restoreRecipe: (recipeId: string) => void
  createRecord: (input: RecordInput) => CookingRecord
  updateRecord: (
    recordId: string,
    patch: { ratings: IndividualRatings; ratingOverallManual: number | null; memo: string | null; actuals: RecordActuals | null },
  ) => void
  setDisplayName: (name: string) => void
  resetAll: () => void
}

const StoreContext = createContext<Store | null>(null)

function now(): string {
  return new Date().toISOString()
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [db, setDb] = useState<MockDB>(loadDB)

  const update = useCallback((fn: (db: MockDB) => MockDB) => {
    setDb((prev) => {
      const next = fn(prev)
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        // 保存失敗時はメモリ上のみで継続する
      }
      return next
    })
  }, [])

  /** 新規タグ名を tags に追加し、ID一覧を返す */
  const resolveTagIds = useCallback((db: MockDB, tagIds: string[], newTagNames: string[]): { db: MockDB; ids: string[] } => {
    let next = db
    const ids = [...tagIds]
    for (const name of newTagNames.map((n) => n.trim()).filter((n) => n.length > 0)) {
      const existing = next.tags.find((t) => t.name === name && t.deletedAt === null)
      if (existing) {
        if (!ids.includes(existing.id)) ids.push(existing.id)
      } else {
        const tag = { id: newId(), name, deletedAt: null }
        next = { ...next, tags: [...next.tags, tag] }
        ids.push(tag.id)
      }
    }
    return { db: next, ids }
  }, [])

  const store = useMemo<Store>(() => {
    const activeRecipes = db.recipes.filter((r) => r.deletedAt === null)
    const deletedRecipes = db.recipes.filter((r) => r.deletedAt !== null)
    const activeRecords = db.records.filter((r) => r.deletedAt === null)
    return {
      db,
      activeRecipes,
      deletedRecipes,
      activeRecords,
      versionsOf: (recipeId) =>
        db.versions.filter((v) => v.recipeId === recipeId).sort((a, b) => b.versionNo - a.versionNo),
      versionById: (id) => db.versions.find((v) => v.id === id),
      recipeById: (id) => db.recipes.find((r) => r.id === id),
      recordsOf: (recipeId) =>
        activeRecords
          .filter((r) => r.recipeId === recipeId)
          .sort((a, b) => (a.cookedAt < b.cookedAt ? 1 : -1)),
      toggleFavorite: (recipeId) =>
        update((d) => ({
          ...d,
          recipes: d.recipes.map((r) =>
            r.id === recipeId ? { ...r, isFavorite: !r.isFavorite, revision: r.revision + 1, updatedAt: now() } : r,
          ),
        })),
      createRecipe: (meta, note, ingredients, steps) => {
        const recipeId = newId()
        const versionId = newId()
        const ts = now()
        const version: RecipeVersion = {
          id: versionId,
          recipeId,
          versionNo: 1,
          note,
          createdAt: ts,
          ingredients,
          steps,
        }
        const recipe: Recipe = {
          id: recipeId,
          title: meta.title,
          kind: 'single',
          genreCode: meta.genreCode,
          dishTypeCode: meta.dishTypeCode,
          methodCodes: meta.methodCodes,
          researchStatus: meta.researchStatus,
          currentVersionId: versionId,
          isFavorite: false,
          memo: meta.memo,
          tagIds: [],
          createdAt: ts,
          updatedAt: ts,
          revision: 1,
          deletedAt: null,
        }
        update((d) => {
          const resolved = resolveTagIds(d, meta.tagIds, meta.newTagNames)
          const withTags = { ...recipe, tagIds: resolved.ids }
          return {
            ...resolved.db,
            recipes: [...resolved.db.recipes, withTags],
            versions: [...resolved.db.versions, version],
          }
        })
        return recipe
      },
      saveRecipeMeta: (recipeId, meta) =>
        update((d) => {
          const resolved = resolveTagIds(d, meta.tagIds, meta.newTagNames)
          return {
            ...resolved.db,
            recipes: resolved.db.recipes.map((r) =>
              r.id === recipeId
                ? {
                    ...r,
                    title: meta.title,
                    genreCode: meta.genreCode,
                    dishTypeCode: meta.dishTypeCode,
                    methodCodes: meta.methodCodes,
                    researchStatus: meta.researchStatus,
                    memo: meta.memo,
                    tagIds: resolved.ids,
                    revision: r.revision + 1,
                    updatedAt: now(),
                  }
                : r,
            ),
          }
        }),
      createVersion: (recipeId, note, ingredients, steps) => {
        const siblings = db.versions.filter((v) => v.recipeId === recipeId)
        const version: RecipeVersion = {
          id: newId(),
          recipeId,
          versionNo: Math.max(0, ...siblings.map((v) => v.versionNo)) + 1,
          note,
          createdAt: now(),
          ingredients,
          steps,
        }
        update((d) => ({
          ...d,
          versions: [...d.versions, version],
          // 親 recipes を touch（revision+1、updated_at 更新。current_version_id は変更しない）
          recipes: d.recipes.map((r) =>
            r.id === recipeId ? { ...r, revision: r.revision + 1, updatedAt: now() } : r,
          ),
        }))
        return version
      },
      setCurrentVersion: (recipeId, versionId) =>
        update((d) => ({
          ...d,
          recipes: d.recipes.map((r) =>
            r.id === recipeId ? { ...r, currentVersionId: versionId, revision: r.revision + 1, updatedAt: now() } : r,
          ),
        })),
      deleteRecipe: (recipeId) =>
        update((d) => ({
          ...d,
          recipes: d.recipes.map((r) =>
            r.id === recipeId ? { ...r, deletedAt: now(), revision: r.revision + 1, updatedAt: now() } : r,
          ),
        })),
      restoreRecipe: (recipeId) =>
        update((d) => ({
          ...d,
          recipes: d.recipes.map((r) =>
            r.id === recipeId ? { ...r, deletedAt: null, revision: r.revision + 1, updatedAt: now() } : r,
          ),
        })),
      createRecord: (input) => {
        const recipe = db.recipes.find((r) => r.id === input.recipeId)
        const version = db.versions.find((v) => v.id === input.recipeVersionId)
        if (!recipe || !version) throw new Error('レシピまたはバージョンが見つかりません')
        const ts = now()
        const record: CookingRecord = {
          id: newId(),
          recipeId: input.recipeId,
          recipeVersionId: input.recipeVersionId,
          snapshot: buildSnapshot(recipe, version, ts),
          cookedAt: input.cookedAt,
          ratings: input.ratings,
          ratingOverallAuto: computeAutoRating(input.ratings),
          ratingOverallManual: input.ratingOverallManual,
          memo: input.memo,
          actuals: input.actuals,
          createdAt: ts,
          updatedAt: ts,
          revision: 1,
          deletedAt: null,
        }
        update((d) => ({ ...d, records: [...d.records, record] }))
        return record
      },
      updateRecord: (recordId, patch) =>
        update((d) => ({
          ...d,
          records: d.records.map((r) =>
            r.id === recordId
              ? {
                  ...r,
                  ratings: patch.ratings,
                  ratingOverallAuto: computeAutoRating(patch.ratings),
                  ratingOverallManual: patch.ratingOverallManual,
                  memo: patch.memo,
                  actuals: patch.actuals,
                  revision: r.revision + 1,
                  updatedAt: now(),
                }
              : r,
          ),
        })),
      setDisplayName: (name) => update((d) => ({ ...d, profile: { displayName: name } })),
      resetAll: () => {
        try {
          localStorage.removeItem(STORAGE_KEY)
        } catch {
          // noop
        }
        setDb(initialDB())
      },
    }
  }, [db, update, resolveTagIds])

  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>
}

export function useStore(): Store {
  const ctx = useContext(StoreContext)
  if (!ctx) throw new Error('useStore は StoreProvider の内側で使ってください')
  return ctx
}
