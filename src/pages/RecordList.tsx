import { useMemo, useState } from 'react'
import { useStore } from '../store'
import type { View } from '../nav'
import { OverallRatingText, formatDate } from '../ui'

export function RecordList({ navigate }: { navigate: (v: View) => void }) {
  const store = useStore()
  const [recipeFilter, setRecipeFilter] = useState('')

  const records = useMemo(() => {
    const list = [...store.activeRecords].sort((a, b) => (a.cookedAt < b.cookedAt ? 1 : -1))
    return recipeFilter ? list.filter((r) => r.recipeId === recipeFilter) : list
  }, [store.activeRecords, recipeFilter])

  return (
    <div className="page">
      <h1 className="page-title">調理記録</h1>
      <label className="field">
        <span>レシピで絞り込み</span>
        <select value={recipeFilter} onChange={(e) => setRecipeFilter(e.target.value)}>
          <option value="">すべてのレシピ</option>
          {store.activeRecipes.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </select>
      </label>

      {store.activeRecords.length === 0 ? (
        <p className="empty">まだ調理記録がありません</p>
      ) : records.length === 0 ? (
        <p className="empty">条件に合う調理記録がありません</p>
      ) : (
        records.map((rec) => (
          <div key={rec.id} className="card clickable" onClick={() => navigate({ name: 'recordDetail', recordId: rec.id })}>
            <div className="card-main">
              <div className="card-title">
                {rec.snapshot.recipe.title}
                <span className="card-meta"> （v{rec.snapshot.recipe.version_no}）</span>
              </div>
              <div className="card-meta">
                {formatDate(rec.cookedAt)} ／{' '}
                <OverallRatingText auto={rec.ratingOverallAuto} manual={rec.ratingOverallManual} />
              </div>
              {rec.memo && <p className="memo-text">{rec.memo}</p>}
            </div>
          </div>
        ))
      )}
    </div>
  )
}
