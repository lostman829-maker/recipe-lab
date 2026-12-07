import { useStore } from '../store'
import type { View } from '../nav'
import { OverallRatingText, formatDateTime, formatDuration } from '../ui'

const RATING_LABELS: { key: 'taste' | 'texture' | 'aroma' | 'look' | 'ease'; label: string }[] = [
  { key: 'taste', label: '味' },
  { key: 'texture', label: '食感' },
  { key: 'aroma', label: '香り' },
  { key: 'look', label: '見た目' },
  { key: 'ease', label: '手軽さ' },
]

export function RecordDetail({
  recordId,
  navigate,
  goBack,
}: {
  recordId: string
  navigate: (v: View) => void
  goBack: () => void
}) {
  const store = useStore()
  const record = store.activeRecords.find((r) => r.id === recordId)

  if (!record) {
    return (
      <div className="page">
        <button type="button" className="link-btn" onClick={goBack}>
          ← 戻る
        </button>
        <p className="empty">調理記録が見つかりません</p>
      </div>
    )
  }

  const snap = record.snapshot
  const recipe = store.recipeById(record.recipeId)
  const differsFromCurrent =
    recipe != null && recipe.currentVersionId != null && recipe.currentVersionId !== record.recipeVersionId
  const classification = [
    snap.classification.genre?.label,
    snap.classification.dish_type?.label,
    ...snap.classification.methods.map((m) => m.label),
  ].filter(Boolean)

  return (
    <div className="page">
      <button type="button" className="link-btn" onClick={goBack}>
        ← 戻る
      </button>
      <h1 className="page-title">{snap.recipe.title}</h1>
      <p className="muted">
        調理日時: {formatDateTime(record.cookedAt)} ／ 対象バージョン: v{snap.recipe.version_no}
        {snap.recipe.version_note ? `（${snap.recipe.version_note}）` : ''}
      </p>

      <section className="detail-section">
        <h2>評価</h2>
        <div className="rating-summary">
          <div>
            <OverallRatingText auto={record.ratingOverallAuto} manual={record.ratingOverallManual} />
          </div>
          <ul className="rating-detail-list">
            {RATING_LABELS.map((f) => (
              <li key={f.key}>
                {f.label}: {record.ratings[f.key] ?? '—'}
              </li>
            ))}
          </ul>
        </div>
        {record.memo && (
          <>
            <h3>メモ</h3>
            <p className="memo-text">{record.memo}</p>
          </>
        )}
        {record.actuals?.notes && (
          <>
            <h3>実績メモ</h3>
            <p className="memo-text">{record.actuals.notes}</p>
          </>
        )}
        <div className="action-row">
          <button type="button" className="secondary-btn" onClick={() => navigate({ name: 'recordEdit', recordId })}>
            評価・メモを編集
          </button>
          {recipe && (
            <button
              type="button"
              className="secondary-btn"
              onClick={() => navigate({ name: 'recipeDetail', recipeId: recipe.id })}
            >
              レシピを見る
            </button>
          )}
        </div>
      </section>

      <section className="detail-section">
        <h2>当時のレシピ内容（スナップショット）</h2>
        {differsFromCurrent && (
          <p className="notice-box">現在の正式版とは異なるバージョンの記録です。以下は調理時点の内容です。</p>
        )}
        <div className="card-meta">分類: {classification.length ? classification.join('・') : '未設定'}</div>

        <h3>材料</h3>
        {snap.ingredients.length === 0 ? (
          <p className="muted">材料の記録がありません</p>
        ) : (
          <ul className="ing-list">
            {snap.ingredients.map((i, idx) => (
              <li key={idx}>
                <span>
                  {i.group_name && <span className="group-label">[{i.group_name}] </span>}
                  {i.name}
                </span>
                <span className="ing-amount">
                  {i.amount != null && i.unit != null ? `${i.amount}${i.unit}` : (i.amount_text ?? '')}
                </span>
              </li>
            ))}
          </ul>
        )}

        <h3>工程</h3>
        {snap.steps.length === 0 ? (
          <p className="muted">工程の記録がありません</p>
        ) : (
          <ol className="step-list">
            {snap.steps.map((s, idx) => (
              <li key={idx}>
                <div>{s.body}</div>
                {(s.heat || s.duration_sec != null) && (
                  <div className="card-meta">{[s.heat, formatDuration(s.duration_sec)].filter(Boolean).join(' ／ ')}</div>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}
