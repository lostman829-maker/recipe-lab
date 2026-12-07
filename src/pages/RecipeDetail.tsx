import { useState } from 'react'
import { useStore } from '../store'
import type { View } from '../nav'
import { dishTypeLabel, genreLabel, methodLabel, researchStatusLabel } from '../masters'
import { FavoriteButton, OverallRatingText, formatAmount, formatDate, formatDateTime, formatDuration } from '../ui'

export function RecipeDetail({
  recipeId,
  navigate,
  goBack,
}: {
  recipeId: string
  navigate: (v: View) => void
  goBack: () => void
}) {
  const store = useStore()
  const recipe = store.recipeById(recipeId)
  const versions = store.versionsOf(recipeId)
  const current = recipe?.currentVersionId ? store.versionById(recipe.currentVersionId) : undefined
  const [viewingId, setViewingId] = useState<string | null>(null)
  const viewing = viewingId ? store.versionById(viewingId) : current
  const isCurrent = viewing != null && current != null && viewing.id === current.id

  if (!recipe || recipe.deletedAt !== null) {
    return (
      <div className="page">
        <button type="button" className="link-btn" onClick={goBack}>
          ← 戻る
        </button>
        <p className="empty">レシピが見つかりません</p>
      </div>
    )
  }

  const tags = recipe.tagIds
    .map((id) => store.db.tags.find((t) => t.id === id && t.deletedAt === null))
    .filter((t): t is NonNullable<typeof t> => !!t)
  const records = store.recordsOf(recipeId)

  const handleDelete = () => {
    if (window.confirm('このレシピを削除しますか？\n（論理削除です。調理記録は残り、設定画面から復元できます）')) {
      store.deleteRecipe(recipeId)
      goBack()
    }
  }

  return (
    <div className="page">
      <button type="button" className="link-btn" onClick={goBack}>
        ← レシピ一覧
      </button>
      <div className="page-head">
        <h1 className="page-title">{recipe.title}</h1>
        <FavoriteButton active={recipe.isFavorite} onToggle={() => store.toggleFavorite(recipe.id)} />
      </div>

      <div className="card">
        <div className="card-meta">
          ジャンル: {genreLabel(recipe.genreCode) ?? '未設定'} ／ 料理種別: {dishTypeLabel(recipe.dishTypeCode) ?? '未設定'}
        </div>
        <div className="card-meta">
          調理方法: {recipe.methodCodes.length ? recipe.methodCodes.map(methodLabel).join('、') : '未設定'}
        </div>
        <div className="card-meta">研究ステータス: {researchStatusLabel(recipe.researchStatus)}</div>
        {tags.length > 0 && (
          <div className="tag-row">
            {tags.map((t) => (
              <span key={t.id} className="tag">
                {t.name}
              </span>
            ))}
          </div>
        )}
        {recipe.memo && <p className="memo-text">{recipe.memo}</p>}
        <div className="card-meta">作成 {formatDate(recipe.createdAt)} ／ 更新 {formatDateTime(recipe.updatedAt)}</div>
      </div>

      <div className="action-row">
        <button type="button" className="primary-btn" onClick={() => navigate({ name: 'recordNew', recipeId })}>
          調理記録をつける
        </button>
        <button type="button" className="secondary-btn" onClick={() => navigate({ name: 'recipeEdit', recipeId })}>
          編集
        </button>
        <button type="button" className="secondary-btn" onClick={() => navigate({ name: 'versionHistory', recipeId })}>
          バージョン履歴（{versions.length}件）
        </button>
        <button type="button" className="danger-btn" onClick={handleDelete}>
          削除
        </button>
      </div>

      {versions.length > 1 && (
        <div className="field">
          <span>表示するバージョン</span>
          <div className="chip-row">
            {versions.map((v) => (
              <button
                key={v.id}
                type="button"
                className={(viewing?.id === v.id) ? 'chip on' : 'chip'}
                onClick={() => setViewingId(v.id === current?.id ? null : v.id)}
              >
                v{v.versionNo}
                {v.id === current?.id ? '（正式版）' : ''}
              </button>
            ))}
          </div>
        </div>
      )}

      {viewing && (
        <section className="detail-section">
          <h2>
            バージョン {viewing.versionNo} の内容
            {isCurrent ? (
              <span className="badge current">正式版</span>
            ) : (
              <span className="badge readonly">過去バージョン（閲覧専用）</span>
            )}
          </h2>
          {viewing.note && <p className="memo-text">変更メモ: {viewing.note}</p>}
          <p className="card-meta">作成日時: {formatDateTime(viewing.createdAt)}</p>

          <h3>材料</h3>
          {viewing.ingredients.length === 0 ? (
            <p className="muted">材料の登録がありません</p>
          ) : (
            <ul className="ing-list">
              {[...viewing.ingredients]
                .sort((a, b) => a.sortOrder - b.sortOrder)
                .map((i) => (
                  <li key={i.id}>
                    <span>
                      {i.groupName && <span className="group-label">[{i.groupName}] </span>}
                      {i.name}
                    </span>
                    <span className="ing-amount">{formatAmount(i)}</span>
                  </li>
                ))}
            </ul>
          )}

          <h3>工程</h3>
          {viewing.steps.length === 0 ? (
            <p className="muted">工程の登録がありません</p>
          ) : (
            <ol className="step-list">
              {[...viewing.steps]
                .sort((a, b) => a.sortOrder - b.sortOrder)
                .map((s) => (
                  <li key={s.id}>
                    <div>{s.body}</div>
                    {(s.heat || s.durationSec != null) && (
                      <div className="card-meta">
                        {[s.heat, formatDuration(s.durationSec)].filter(Boolean).join(' ／ ')}
                      </div>
                    )}
                  </li>
                ))}
            </ol>
          )}
        </section>
      )}

      <section className="detail-section">
        <h2>このレシピの調理記録（{records.length}件）</h2>
        {records.length === 0 && <p className="muted">まだ調理記録がありません</p>}
        {records.slice(0, 5).map((rec) => (
          <div key={rec.id} className="card clickable" onClick={() => navigate({ name: 'recordDetail', recordId: rec.id })}>
            <div className="card-main">
              <div className="card-title">
                {formatDate(rec.cookedAt)} ／ v{rec.snapshot.recipe.version_no} で調理
              </div>
              <div className="card-meta">
                <OverallRatingText auto={rec.ratingOverallAuto} manual={rec.ratingOverallManual} />
                {rec.memo ? ` ／ ${rec.memo}` : ''}
              </div>
            </div>
          </div>
        ))}
      </section>
    </div>
  )
}
