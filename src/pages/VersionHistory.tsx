import { useStore } from '../store'
import type { View } from '../nav'
import { formatDateTime } from '../ui'

export function VersionHistory({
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

  if (!recipe) {
    return (
      <div className="page">
        <button type="button" className="link-btn" onClick={goBack}>
          ← 戻る
        </button>
        <p className="empty">レシピが見つかりません</p>
      </div>
    )
  }

  const handleSetCurrent = (versionId: string, versionNo: number) => {
    if (window.confirm(`v${versionNo} を正式版に切り替えますか？`)) {
      store.setCurrentVersion(recipeId, versionId)
    }
  }

  return (
    <div className="page">
      <button type="button" className="link-btn" onClick={goBack}>
        ← レシピ詳細
      </button>
      <h1 className="page-title">バージョン履歴</h1>
      <p className="muted">{recipe.title}（全{versions.length}件）。バージョンは不変で、削除・編集はできません。</p>

      {versions.map((v) => {
        const isCurrent = v.id === recipe.currentVersionId
        const recCount = store.activeRecords.filter(
          (r) => r.recipeId === recipeId && r.recipeVersionId === v.id,
        ).length
        return (
          <div key={v.id} className="card">
            <div className="card-main">
              <div className="card-title">
                バージョン {v.versionNo}
                {isCurrent ? (
                  <span className="badge current">正式版</span>
                ) : (
                  <span className="badge">正式版ではありません</span>
                )}
              </div>
              {v.note && <p className="memo-text">{v.note}</p>}
              <div className="card-meta">
                作成 {formatDateTime(v.createdAt)} ／ 材料 {v.ingredients.length}件 ／ 工程 {v.steps.length}件 ／ 調理記録 {recCount}件
              </div>
            </div>
            <div className="card-side">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate({ name: 'recipeDetail', recipeId })}
              >
                内容を見る
              </button>
              {!isCurrent && (
                <button type="button" className="primary-btn" onClick={() => handleSetCurrent(v.id, v.versionNo)}>
                  正式版にする
                </button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
