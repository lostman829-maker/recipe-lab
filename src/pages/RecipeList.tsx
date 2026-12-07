import { useMemo, useState } from 'react'
import { useStore } from '../store'
import type { View } from '../nav'
import type { Recipe, ResearchStatus } from '../types'
import { effectiveRating } from '../types'
import { COOKING_METHODS, DISH_TYPES, GENRES, RESEARCH_STATUSES, dishTypeLabel, genreLabel, methodLabel, researchStatusLabel } from '../masters'
import { FavoriteButton, formatDate } from '../ui'

type SortKey = 'updated' | 'created' | 'title' | 'cookCount' | 'rating'
type IngredientMode = 'AND' | 'OR'

export function RecipeList({ navigate }: { navigate: (v: View) => void }) {
  const store = useStore()
  const [keyword, setKeyword] = useState('')
  const [ingredientText, setIngredientText] = useState('')
  const [ingredientMode, setIngredientMode] = useState<IngredientMode>('AND')
  const [genre, setGenre] = useState('')
  const [dishType, setDishType] = useState('')
  const [methods, setMethods] = useState<string[]>([])
  const [status, setStatus] = useState('')
  const [tagId, setTagId] = useState('')
  const [favOnly, setFavOnly] = useState(false)
  const [sort, setSort] = useState<SortKey>('updated')
  const [showFilters, setShowFilters] = useState(false)

  const tags = store.db.tags.filter((t) => t.deletedAt === null)

  const stats = useMemo(() => {
    const map = new Map<string, { count: number; ratingAvg: number | null }>()
    for (const r of store.activeRecipes) {
      const recs = store.recordsOf(r.id)
      const ratings = recs
        .map((rec) => effectiveRating(rec))
        .filter((v): v is number => v != null)
      map.set(r.id, {
        count: recs.length,
        ratingAvg: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null,
      })
    }
    return map
  }, [store])

  const filtered = useMemo(() => {
    const ingredientNames = ingredientText
      .split(/[\s,、]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const match = (r: Recipe): boolean => {
      if (keyword && !r.title.includes(keyword)) return false
      if (ingredientNames.length > 0) {
        // 材料検索は正式版の材料のみが対象（設計書 4.2）
        const version = r.currentVersionId ? store.versionById(r.currentVersionId) : undefined
        const names = version?.ingredients.map((i) => i.name) ?? []
        const hit = (q: string) => names.some((n) => n.includes(q))
        if (ingredientMode === 'AND' ? !ingredientNames.every(hit) : !ingredientNames.some(hit)) return false
      }
      if (genre && r.genreCode !== genre) return false
      if (dishType && r.dishTypeCode !== dishType) return false
      if (methods.length > 0 && !methods.some((m) => r.methodCodes.includes(m))) return false
      if (status && r.researchStatus !== status) return false
      if (tagId && !r.tagIds.includes(tagId)) return false
      if (favOnly && !r.isFavorite) return false
      return true
    }
    const list = store.activeRecipes.filter(match)
    const by = {
      updated: (a: Recipe, b: Recipe) => (a.updatedAt < b.updatedAt ? 1 : -1),
      created: (a: Recipe, b: Recipe) => (a.createdAt < b.createdAt ? 1 : -1),
      title: (a: Recipe, b: Recipe) => a.title.localeCompare(b.title, 'ja'),
      cookCount: (a: Recipe, b: Recipe) => (stats.get(b.id)?.count ?? 0) - (stats.get(a.id)?.count ?? 0),
      rating: (a: Recipe, b: Recipe) => {
        const ra = stats.get(a.id)?.ratingAvg
        const rb = stats.get(b.id)?.ratingAvg
        if (ra == null && rb == null) return 0
        if (ra == null) return 1
        if (rb == null) return -1
        return rb - ra
      },
    }[sort]
    return [...list].sort(by)
  }, [store, keyword, ingredientText, ingredientMode, genre, dishType, methods, status, tagId, favOnly, sort, stats])

  const toggleMethod = (code: string) =>
    setMethods((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]))

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">レシピ一覧</h1>
        <button type="button" className="primary-btn" onClick={() => navigate({ name: 'recipeNew' })}>
          ＋ 新規レシピ
        </button>
      </div>

      <div className="search-box">
        <input
          type="search"
          placeholder="タイトルで検索"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <input
          type="search"
          placeholder="材料名で検索（スペース区切りで複数）"
          value={ingredientText}
          onChange={(e) => setIngredientText(e.target.value)}
        />
        <div className="inline-row">
          <span className="muted">材料の一致条件:</span>
          <button type="button" className={ingredientMode === 'AND' ? 'chip on' : 'chip'} onClick={() => setIngredientMode('AND')}>
            すべて含む（AND）
          </button>
          <button type="button" className={ingredientMode === 'OR' ? 'chip on' : 'chip'} onClick={() => setIngredientMode('OR')}>
            いずれか含む（OR）
          </button>
          <span className="muted">※正式版の材料が対象</span>
        </div>
        <div className="inline-row">
          <label>
            並び替え{' '}
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              <option value="updated">更新日時</option>
              <option value="created">作成日時</option>
              <option value="title">タイトル</option>
              <option value="cookCount">調理回数</option>
              <option value="rating">評価</option>
            </select>
          </label>
          <button type="button" className="chip" onClick={() => setShowFilters((s) => !s)}>
            {showFilters ? '絞り込みを閉じる' : '絞り込み'}
          </button>
          <label className="fav-toggle">
            <input type="checkbox" checked={favOnly} onChange={(e) => setFavOnly(e.target.checked)} />
            お気に入りのみ
          </label>
        </div>
      </div>

      {showFilters && (
        <div className="filter-panel">
          <label className="field">
            <span>ジャンル</span>
            <select value={genre} onChange={(e) => setGenre(e.target.value)}>
              <option value="">指定なし</option>
              {GENRES.map((g) => (
                <option key={g.code} value={g.code}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>料理種別</span>
            <select value={dishType} onChange={(e) => setDishType(e.target.value)}>
              <option value="">指定なし</option>
              {DISH_TYPES.map((g) => (
                <option key={g.code} value={g.code}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span>調理方法（いずれかを含む）</span>
            <div className="chip-row">
              {COOKING_METHODS.map((m) => (
                <button
                  key={m.code}
                  type="button"
                  className={methods.includes(m.code) ? 'chip on' : 'chip'}
                  onClick={() => toggleMethod(m.code)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <label className="field">
            <span>研究ステータス</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as ResearchStatus | '')}>
              <option value="">指定なし</option>
              {RESEARCH_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>タグ</span>
            <select value={tagId} onChange={(e) => setTagId(e.target.value)}>
              <option value="">指定なし</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {store.activeRecipes.length === 0 ? (
        <p className="empty">まだレシピがありません</p>
      ) : filtered.length === 0 ? (
        <p className="empty">条件に合うレシピがありません</p>
      ) : (
        filtered.map((r) => {
          const st = stats.get(r.id)
          const version = r.currentVersionId ? store.versionById(r.currentVersionId) : undefined
          return (
            <div key={r.id} className="card clickable" onClick={() => navigate({ name: 'recipeDetail', recipeId: r.id })}>
              <div className="card-main">
                <div className="card-title">{r.title}</div>
                <div className="card-meta">
                  {[genreLabel(r.genreCode), dishTypeLabel(r.dishTypeCode), ...r.methodCodes.map(methodLabel)]
                    .filter(Boolean)
                    .join('・')}
                </div>
                <div className="card-meta">
                  {researchStatusLabel(r.researchStatus)}
                  {version && ` ／ 正式版 v${version.versionNo}`}
                  {` ／ 調理 ${st?.count ?? 0}回`}
                  {st?.ratingAvg != null && ` ／ 評価 ${st.ratingAvg.toFixed(1)}`}
                  {` ／ 更新 ${formatDate(r.updatedAt)}`}
                </div>
                {r.tagIds.length > 0 && (
                  <div className="tag-row">
                    {r.tagIds
                      .map((id) => tags.find((t) => t.id === id))
                      .filter((t): t is NonNullable<typeof t> => !!t)
                      .map((t) => (
                        <span key={t.id} className="tag">
                          {t.name}
                        </span>
                      ))}
                  </div>
                )}
              </div>
              <FavoriteButton active={r.isFavorite} onToggle={() => store.toggleFavorite(r.id)} />
            </div>
          )
        })
      )}
    </div>
  )
}
