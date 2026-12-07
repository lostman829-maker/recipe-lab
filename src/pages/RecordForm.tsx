import { useMemo, useState } from 'react'
import { useStore } from '../store'
import type { View } from '../nav'
import type { IndividualRatings } from '../types'
import { computeAutoRating } from '../types'
import { RatingInput, formatDateTime, toLocalInputValue } from '../ui'

const RATING_FIELDS: { key: keyof IndividualRatings; label: string }[] = [
  { key: 'taste', label: '味' },
  { key: 'texture', label: '食感' },
  { key: 'aroma', label: '香り' },
  { key: 'look', label: '見た目' },
  { key: 'ease', label: '手軽さ' },
]

export function RecordForm({
  recipeId,
  recordId,
  navigate,
  goBack,
}: {
  recipeId?: string
  recordId?: string
  navigate: (v: View) => void
  goBack: () => void
}) {
  const store = useStore()
  const isEdit = recordId != null
  const existing = isEdit ? store.activeRecords.find((r) => r.id === recordId) : undefined
  const targetRecipeId = existing?.recipeId ?? recipeId ?? ''
  const recipe = store.recipeById(targetRecipeId)
  const versions = store.versionsOf(targetRecipeId)

  const [versionId, setVersionId] = useState<string>(
    existing?.recipeVersionId ?? recipe?.currentVersionId ?? versions[0]?.id ?? '',
  )
  const [cookedAt, setCookedAt] = useState<string>(
    existing ? toLocalInputValue(existing.cookedAt) : toLocalInputValue(new Date().toISOString()),
  )
  const [ratings, setRatings] = useState<IndividualRatings>(
    existing?.ratings ?? { taste: null, texture: null, aroma: null, look: null, ease: null },
  )
  const [manual, setManual] = useState<number | null>(existing?.ratingOverallManual ?? null)
  const [memo, setMemo] = useState(existing?.memo ?? '')
  const [actualNotes, setActualNotes] = useState(existing?.actuals?.notes ?? '')
  const [error, setError] = useState<string | null>(null)

  const auto = useMemo(() => computeAutoRating(ratings), [ratings])
  const effective = manual ?? (auto != null ? Math.round(auto) : null)

  if (!recipe) {
    return (
      <div className="page">
        <button type="button" className="link-btn" onClick={goBack}>
          ← 戻る
        </button>
        <p className="empty">対象のレシピが見つかりません</p>
      </div>
    )
  }

  const handleSave = () => {
    if (!isEdit && !versionId) {
      setError('対象バージョンを選択してください')
      return
    }
    if (!isEdit && !cookedAt) {
      setError('調理日時を入力してください')
      return
    }
    const actuals = {
      schema_version: 1,
      notes: actualNotes,
      temperature_c: existing?.actuals?.temperature_c ?? null,
      duration_sec: existing?.actuals?.duration_sec ?? null,
    }
    if (isEdit && existing) {
      store.updateRecord(existing.id, {
        ratings,
        ratingOverallManual: manual,
        memo: memo.trim() ? memo.trim() : null,
        actuals,
      })
      navigate({ name: 'recordDetail', recordId: existing.id })
      return
    }
    const created = store.createRecord({
      recipeId: recipe.id,
      recipeVersionId: versionId,
      cookedAt: new Date(cookedAt).toISOString(),
      ratings,
      ratingOverallManual: manual,
      memo: memo.trim() ? memo.trim() : null,
      actuals,
    })
    navigate({ name: 'recordDetail', recordId: created.id })
  }

  return (
    <div className="page">
      <button type="button" className="link-btn" onClick={goBack}>
        ← 戻る
      </button>
      <h1 className="page-title">{isEdit ? '調理記録を編集' : '調理記録をつける'}</h1>
      <p className="muted">対象レシピ: {recipe.title}</p>
      {error && <p className="error-box">{error}</p>}

      {isEdit ? (
        <p className="muted">
          対象バージョン（v{existing ? store.versionById(existing.recipeVersionId)?.versionNo : '?'}）と調理日時（
          {existing ? formatDateTime(existing.cookedAt) : ''}）は変更できません。編集できるのは評価・メモ・実績のみです。
        </p>
      ) : (
        <>
          <label className="field">
            <span>対象バージョン</span>
            <select value={versionId} onChange={(e) => setVersionId(e.target.value)}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.versionNo}
                  {v.id === recipe.currentVersionId ? '（正式版）' : ''}
                  {v.note ? ` - ${v.note}` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>調理日時</span>
            <input type="datetime-local" value={cookedAt} onChange={(e) => setCookedAt(e.target.value)} />
          </label>
          <p className="muted">保存時に、対象バージョンの内容がスナップショットとして記録に保存されます。</p>
        </>
      )}

      <h2 className="form-section-title">個別評価（任意）</h2>
      {RATING_FIELDS.map((f) => (
        <RatingInput
          key={f.key}
          label={f.label}
          value={ratings[f.key]}
          onChange={(v) => setRatings((prev) => ({ ...prev, [f.key]: v }))}
        />
      ))}

      <div className="rating-summary">
        <div>
          自動総合評価:{' '}
          {auto != null ? (
            <strong>{auto.toFixed(2)}</strong>
          ) : (
            <span className="muted">—（個別評価が未入力）</span>
          )}
        </div>
        <RatingInput label="総合評価（手動調整）" value={manual} onChange={setManual} />
        <div className="muted">
          有効な総合評価: {effective != null ? effective : '—'}
          {manual != null && auto != null && '（手動調整が優先されます）'}
        </div>
      </div>

      <label className="field">
        <span>メモ</span>
        <textarea rows={3} maxLength={5000} value={memo} onChange={(e) => setMemo(e.target.value)} />
      </label>
      <label className="field">
        <span>実績メモ（実際に使った量・火加減・時間など）</span>
        <textarea rows={2} value={actualNotes} onChange={(e) => setActualNotes(e.target.value)} />
      </label>

      <div className="action-row">
        <button type="button" className="primary-btn" onClick={handleSave}>
          保存する
        </button>
        <button type="button" className="secondary-btn" onClick={goBack}>
          キャンセル
        </button>
      </div>
    </div>
  )
}
