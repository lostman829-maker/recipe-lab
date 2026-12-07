import { useMemo, useState } from 'react'
import { useStore } from '../store'
import type { View } from '../nav'
import type { Ingredient, RecipeStep } from '../types'
import { COOKING_METHODS, DISH_TYPES, GENRES, RESEARCH_STATUSES } from '../masters'

interface IngredientRow {
  key: number
  name: string
  mode: 'A' | 'B'
  amount: string
  unit: string
  amountText: string
  groupName: string
}

interface StepRow {
  key: number
  body: string
  heat: string
  durationMin: string
}

let rowSeq = 0
const nextKey = () => ++rowSeq

function ingredientToRow(i: Ingredient): IngredientRow {
  return {
    key: nextKey(),
    name: i.name,
    mode: i.amount != null ? 'A' : 'B',
    amount: i.amount != null ? String(i.amount) : '',
    unit: i.unit ?? '',
    amountText: i.amountText ?? '',
    groupName: i.groupName ?? '',
  }
}

function stepToRow(s: RecipeStep): StepRow {
  return {
    key: nextKey(),
    body: s.body,
    heat: s.heat ?? '',
    durationMin: s.durationSec != null ? String(Math.round((s.durationSec / 60) * 10) / 10) : '',
  }
}

function rowsToIngredients(rows: IngredientRow[]): Ingredient[] {
  return rows.map((r, idx) => ({
    id: `ing-new-${r.key}`,
    name: r.name.trim(),
    amount: r.mode === 'A' ? Number(r.amount) : null,
    unit: r.mode === 'A' ? r.unit.trim() : null,
    amountText: r.mode === 'B' ? r.amountText.trim() : null,
    groupName: r.groupName.trim() ? r.groupName.trim() : null,
    sortOrder: idx + 1,
  }))
}

function rowsToSteps(rows: StepRow[]): RecipeStep[] {
  return rows.map((r, idx) => ({
    id: `step-new-${r.key}`,
    body: r.body.trim(),
    heat: r.heat.trim() ? r.heat.trim() : null,
    durationSec: r.durationMin.trim() ? Math.round(Number(r.durationMin) * 60) : null,
    sortOrder: idx + 1,
  }))
}

function contentSignature(ingredients: Ingredient[], steps: RecipeStep[]): string {
  return JSON.stringify({
    i: ingredients.map((i) => [i.name, i.amount, i.unit, i.amountText, i.groupName]),
    s: steps.map((s) => [s.body, s.heat, s.durationSec]),
  })
}

export function RecipeForm({
  recipeId,
  navigate,
  goBack,
}: {
  recipeId?: string
  navigate: (v: View) => void
  goBack: () => void
}) {
  const store = useStore()
  const isEdit = recipeId != null
  const recipe = isEdit ? store.recipeById(recipeId) : undefined
  const currentVersion =
    recipe?.currentVersionId != null ? store.versionById(recipe.currentVersionId) : undefined

  const [title, setTitle] = useState(recipe?.title ?? '')
  const [genreCode, setGenreCode] = useState(recipe?.genreCode ?? '')
  const [dishTypeCode, setDishTypeCode] = useState(recipe?.dishTypeCode ?? '')
  const [methodCodes, setMethodCodes] = useState<string[]>(recipe?.methodCodes ?? [])
  const [status, setStatus] = useState(recipe?.researchStatus ?? 'researching')
  const [memo, setMemo] = useState(recipe?.memo ?? '')
  const [tagIds, setTagIds] = useState<string[]>(recipe?.tagIds ?? [])
  const [newTagsText, setNewTagsText] = useState('')
  const [note, setNote] = useState('')
  const [ingRows, setIngRows] = useState<IngredientRow[]>(
    currentVersion ? currentVersion.ingredients.map(ingredientToRow) : [ingredientToRow({ id: '', name: '', amount: null, unit: null, amountText: '', groupName: null, sortOrder: 1 })],
  )
  const [stepRows, setStepRows] = useState<StepRow[]>(
    currentVersion ? currentVersion.steps.map(stepToRow) : [{ key: nextKey(), body: '', heat: '', durationMin: '' }],
  )
  const [error, setError] = useState<string | null>(null)

  const tags = store.db.tags.filter((t) => t.deletedAt === null)

  const contentChanged = useMemo(() => {
    if (!isEdit || !currentVersion) return false
    return (
      contentSignature(rowsToIngredients(ingRows), rowsToSteps(stepRows)) !==
      contentSignature(currentVersion.ingredients, currentVersion.steps)
    )
  }, [isEdit, currentVersion, ingRows, stepRows])

  const move = <T,>(arr: T[], idx: number, dir: -1 | 1, set: (a: T[]) => void) => {
    const target = idx + dir
    if (target < 0 || target >= arr.length) return
    const next = [...arr]
    ;[next[idx], next[target]] = [next[target], next[idx]]
    set(next)
  }

  const validate = (): string | null => {
    if (!/\S/.test(title)) return 'タイトルを入力してください'
    if (title.length > 100) return 'タイトルは100文字までです'
    if (ingRows.length === 0) return '材料は1件以上必要です'
    for (const r of ingRows) {
      if (!/\S/.test(r.name)) return '材料名を入力してください'
      if (r.mode === 'A') {
        const n = Number(r.amount)
        if (r.amount.trim() === '' || Number.isNaN(n) || n <= 0 || n > 100000) return `材料「${r.name}」の数量は0より大きく100000以下で入力してください`
        if (!/\S/.test(r.unit)) return `材料「${r.name}」の単位を入力してください`
      } else {
        if (!/\S/.test(r.amountText)) return `材料「${r.name}」の自由入力（分量）を入力してください`
      }
    }
    if (stepRows.length === 0) return '工程は1件以上必要です'
    for (const r of stepRows) {
      if (!/\S/.test(r.body)) return '工程の本文を入力してください'
    }
    return null
  }

  const handleSave = () => {
    const err = validate()
    if (err) {
      setError(err)
      window.scrollTo({ top: 0 })
      return
    }
    const ingredients = rowsToIngredients(ingRows)
    const steps = rowsToSteps(stepRows)
    const meta = {
      title: title.trim(),
      genreCode: genreCode || null,
      dishTypeCode: dishTypeCode || null,
      methodCodes,
      researchStatus: status,
      memo: memo.trim() ? memo.trim() : null,
      tagIds,
      newTagNames: newTagsText.split(/[,、]/).map((s) => s.trim()).filter(Boolean),
    }
    if (!isEdit) {
      const created = store.createRecipe(meta, '初版', ingredients, steps)
      navigate({ name: 'recipeDetail', recipeId: created.id })
      return
    }
    if (!recipe) return
    store.saveRecipeMeta(recipe.id, meta)
    if (contentChanged) {
      store.createVersion(recipe.id, note.trim() ? note.trim() : null, ingredients, steps)
    }
    navigate({ name: 'recipeDetail', recipeId: recipe.id })
  }

  if (isEdit && !recipe) {
    return (
      <div className="page">
        <button type="button" className="link-btn" onClick={goBack}>
          ← 戻る
        </button>
        <p className="empty">レシピが見つかりません</p>
      </div>
    )
  }

  const toggleMethod = (code: string) =>
    setMethodCodes((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]))
  const toggleTag = (id: string) =>
    setTagIds((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]))

  return (
    <div className="page">
      <button type="button" className="link-btn" onClick={goBack}>
        ← 戻る
      </button>
      <h1 className="page-title">{isEdit ? 'レシピを編集' : '新規レシピ'}</h1>
      {isEdit && currentVersion && (
        <p className="muted">
          編集対象は正式版（v{currentVersion.versionNo}）の内容です。材料・工程を変更すると新しいバージョンとして保存されます。
        </p>
      )}
      {error && <p className="error-box">{error}</p>}

      <label className="field">
        <span>タイトル（必須）</span>
        <input type="text" maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>

      <div className="form-grid">
        <label className="field">
          <span>ジャンル</span>
          <select value={genreCode} onChange={(e) => setGenreCode(e.target.value)}>
            <option value="">未設定</option>
            {GENRES.map((g) => (
              <option key={g.code} value={g.code}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>料理種別</span>
          <select value={dishTypeCode} onChange={(e) => setDishTypeCode(e.target.value)}>
            <option value="">未設定</option>
            {DISH_TYPES.map((g) => (
              <option key={g.code} value={g.code}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>研究ステータス</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            {RESEARCH_STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="field">
        <span>調理方法（複数選択可）</span>
        <div className="chip-row">
          {COOKING_METHODS.map((m) => (
            <button
              key={m.code}
              type="button"
              className={methodCodes.includes(m.code) ? 'chip on' : 'chip'}
              onClick={() => toggleMethod(m.code)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <span>タグ</span>
        <div className="chip-row">
          {tags.map((t) => (
            <button
              key={t.id}
              type="button"
              className={tagIds.includes(t.id) ? 'chip on' : 'chip'}
              onClick={() => toggleTag(t.id)}
            >
              {t.name}
            </button>
          ))}
        </div>
        <input
          type="text"
          placeholder="新しいタグ（複数は「、」区切り）"
          value={newTagsText}
          onChange={(e) => setNewTagsText(e.target.value)}
        />
      </div>

      <label className="field">
        <span>メモ</span>
        <textarea rows={2} maxLength={2000} value={memo} onChange={(e) => setMemo(e.target.value)} />
      </label>

      <h2 className="form-section-title">材料</h2>
      {ingRows.map((r, idx) => (
        <div key={r.key} className="edit-row">
          <div className="edit-row-head">
            <span>材料 {idx + 1}</span>
            <span className="row-actions">
              <button type="button" onClick={() => move(ingRows, idx, -1, setIngRows)} disabled={idx === 0}>
                ↑
              </button>
              <button type="button" onClick={() => move(ingRows, idx, 1, setIngRows)} disabled={idx === ingRows.length - 1}>
                ↓
              </button>
              <button type="button" onClick={() => setIngRows(ingRows.filter((x) => x.key !== r.key))}>
                削除
              </button>
            </span>
          </div>
          <input
            type="text"
            placeholder="材料名（必須）"
            maxLength={100}
            value={r.name}
            onChange={(e) => setIngRows(ingRows.map((x) => (x.key === r.key ? { ...x, name: e.target.value } : x)))}
          />
          <div className="inline-row">
            <button
              type="button"
              className={r.mode === 'A' ? 'chip on' : 'chip'}
              onClick={() => setIngRows(ingRows.map((x) => (x.key === r.key ? { ...x, mode: 'A' } : x)))}
            >
              数値＋単位
            </button>
            <button
              type="button"
              className={r.mode === 'B' ? 'chip on' : 'chip'}
              onClick={() => setIngRows(ingRows.map((x) => (x.key === r.key ? { ...x, mode: 'B' } : x)))}
            >
              自由入力
            </button>
          </div>
          {r.mode === 'A' ? (
            <div className="inline-row grow">
              <input
                type="number"
                placeholder="数量"
                value={r.amount}
                onChange={(e) => setIngRows(ingRows.map((x) => (x.key === r.key ? { ...x, amount: e.target.value } : x)))}
              />
              <input
                type="text"
                placeholder="単位（g、ml、個…）"
                maxLength={20}
                value={r.unit}
                onChange={(e) => setIngRows(ingRows.map((x) => (x.key === r.key ? { ...x, unit: e.target.value } : x)))}
              />
            </div>
          ) : (
            <input
              type="text"
              placeholder="分量（少々、適量…）"
              maxLength={100}
              value={r.amountText}
              onChange={(e) => setIngRows(ingRows.map((x) => (x.key === r.key ? { ...x, amountText: e.target.value } : x)))}
            />
          )}
          <input
            type="text"
            placeholder="グループ名（任意。例：ソース）"
            maxLength={50}
            value={r.groupName}
            onChange={(e) => setIngRows(ingRows.map((x) => (x.key === r.key ? { ...x, groupName: e.target.value } : x)))}
          />
        </div>
      ))}
      <button
        type="button"
        className="secondary-btn"
        onClick={() =>
          setIngRows([
            ...ingRows,
            { key: nextKey(), name: '', mode: 'A', amount: '', unit: '', amountText: '', groupName: '' },
          ])
        }
      >
        ＋ 材料を追加
      </button>

      <h2 className="form-section-title">工程</h2>
      {stepRows.map((r, idx) => (
        <div key={r.key} className="edit-row">
          <div className="edit-row-head">
            <span>工程 {idx + 1}</span>
            <span className="row-actions">
              <button type="button" onClick={() => move(stepRows, idx, -1, setStepRows)} disabled={idx === 0}>
                ↑
              </button>
              <button type="button" onClick={() => move(stepRows, idx, 1, setStepRows)} disabled={idx === stepRows.length - 1}>
                ↓
              </button>
              <button type="button" onClick={() => setStepRows(stepRows.filter((x) => x.key !== r.key))}>
                削除
              </button>
            </span>
          </div>
          <textarea
            rows={2}
            placeholder="工程の本文（必須）"
            maxLength={2000}
            value={r.body}
            onChange={(e) => setStepRows(stepRows.map((x) => (x.key === r.key ? { ...x, body: e.target.value } : x)))}
          />
          <div className="inline-row grow">
            <input
              type="text"
              placeholder="火加減（任意。例：弱火）"
              maxLength={50}
              value={r.heat}
              onChange={(e) => setStepRows(stepRows.map((x) => (x.key === r.key ? { ...x, heat: e.target.value } : x)))}
            />
            <input
              type="number"
              placeholder="目安時間（分）"
              value={r.durationMin}
              onChange={(e) => setStepRows(stepRows.map((x) => (x.key === r.key ? { ...x, durationMin: e.target.value } : x)))}
            />
          </div>
        </div>
      ))}
      <button
        type="button"
        className="secondary-btn"
        onClick={() => setStepRows([...stepRows, { key: nextKey(), body: '', heat: '', durationMin: '' }])}
      >
        ＋ 工程を追加
      </button>

      {isEdit && (
        <>
          <label className="field">
            <span>変更メモ（新しいバージョンのメモ）</span>
            <input
              type="text"
              maxLength={500}
              placeholder="例：塩を1g減らした"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {contentChanged ? (
            <p className="notice-box">
              材料・工程が変更されています。保存すると新しいバージョン（v{(currentVersion?.versionNo ?? 0) + 1}）として登録されます。
              正式版は自動では切り替わりません（バージョン履歴から切り替えてください）。
            </p>
          ) : (
            <p className="muted">材料・工程に変更がないため、保存しても新しいバージョンは作られません。</p>
          )}
        </>
      )}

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
