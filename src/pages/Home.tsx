import { useStore } from '../store'
import type { View } from '../nav'
import { dishTypeLabel, genreLabel, methodLabel, researchStatusLabel } from '../masters'
import { FavoriteButton, OverallRatingText, formatDate } from '../ui'

export function Home({ navigate }: { navigate: (v: View) => void }) {
  const store = useStore()
  const recent = [...store.activeRecipes]
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, 3)
  const favorites = store.activeRecipes.filter((r) => r.isFavorite).slice(0, 3)
  const recentRecords = [...store.activeRecords]
    .sort((a, b) => (a.cookedAt < b.cookedAt ? 1 : -1))
    .slice(0, 3)

  return (
    <div className="page">
      <h1 className="page-title">レシピ研究所</h1>

      <section className="home-section">
        <div className="section-head">
          <h2>最近更新したレシピ</h2>
          <button type="button" className="link-btn" onClick={() => navigate({ name: 'recipes' })}>
            すべて見る
          </button>
        </div>
        {recent.length === 0 && <p className="muted">まだレシピがありません</p>}
        {recent.map((r) => (
          <div key={r.id} className="card clickable" onClick={() => navigate({ name: 'recipeDetail', recipeId: r.id })}>
            <div className="card-main">
              <div className="card-title">{r.title}</div>
              <div className="card-meta">
                {[genreLabel(r.genreCode), dishTypeLabel(r.dishTypeCode), ...r.methodCodes.map(methodLabel)]
                  .filter(Boolean)
                  .join('・')}
                {' ／ '}
                {researchStatusLabel(r.researchStatus)}
                {' ／ 更新 '}
                {formatDate(r.updatedAt)}
              </div>
            </div>
            <FavoriteButton active={r.isFavorite} onToggle={() => store.toggleFavorite(r.id)} />
          </div>
        ))}
      </section>

      <section className="home-section">
        <div className="section-head">
          <h2>お気に入り</h2>
        </div>
        {favorites.length === 0 && <p className="muted">お気に入りのレシピはまだありません</p>}
        {favorites.map((r) => (
          <div key={r.id} className="card clickable" onClick={() => navigate({ name: 'recipeDetail', recipeId: r.id })}>
            <div className="card-main">
              <div className="card-title">{r.title}</div>
              <div className="card-meta">
                調理回数 {store.recordsOf(r.id).length}回 ／ {researchStatusLabel(r.researchStatus)}
              </div>
            </div>
            <FavoriteButton active={r.isFavorite} onToggle={() => store.toggleFavorite(r.id)} />
          </div>
        ))}
      </section>

      <section className="home-section">
        <div className="section-head">
          <h2>最近の調理記録</h2>
          <button type="button" className="link-btn" onClick={() => navigate({ name: 'records' })}>
            すべて見る
          </button>
        </div>
        {recentRecords.length === 0 && <p className="muted">調理記録はまだありません</p>}
        {recentRecords.map((rec) => (
          <div
            key={rec.id}
            className="card clickable"
            onClick={() => navigate({ name: 'recordDetail', recordId: rec.id })}
          >
            <div className="card-main">
              <div className="card-title">{rec.snapshot.recipe.title}</div>
              <div className="card-meta">
                {formatDate(rec.cookedAt)} ／ v{rec.snapshot.recipe.version_no} ／{' '}
                <OverallRatingText auto={rec.ratingOverallAuto} manual={rec.ratingOverallManual} />
              </div>
            </div>
          </div>
        ))}
      </section>
    </div>
  )
}
