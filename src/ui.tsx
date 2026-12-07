import type { Ingredient } from './types'

export function formatDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
}

/** datetime-local input 用の値（ローカル時刻） */
export function toLocalInputValue(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function formatAmount(i: Pick<Ingredient, 'amount' | 'unit' | 'amountText'>): string {
  if (i.amount != null && i.unit != null) return `${i.amount}${i.unit}`
  if (i.amountText != null) return i.amountText
  return ''
}

export function formatDuration(sec: number | null): string | null {
  if (sec == null) return null
  if (sec % 60 === 0) return `${sec / 60}分`
  if (sec > 60) return `${Math.floor(sec / 60)}分${sec % 60}秒`
  return `${sec}秒`
}

/** 1〜5の星評価入力（タップで解除可） */
export function RatingInput({
  value,
  onChange,
  label,
}: {
  value: number | null
  onChange: (v: number | null) => void
  label: string
}) {
  return (
    <div className="rating-input">
      <span className="rating-label">{label}</span>
      <span className="stars" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            className={value != null && n <= value ? 'star on' : 'star'}
            aria-label={`${label} ${n}`}
            onClick={() => onChange(value === n ? null : n)}
          >
            ★
          </button>
        ))}
      </span>
      <span className="rating-value">{value ?? '—'}</span>
    </div>
  )
}

/** 評価の表示（有効総合が手動の場合は自動値も併記する） */
export function OverallRatingText({
  auto,
  manual,
}: {
  auto: number | null
  manual: number | null
}) {
  if (manual != null) {
    return (
      <span>
        総合 {manual}
        {auto != null && <span className="muted">（自動 {auto.toFixed(2)} を手動調整）</span>}
      </span>
    )
  }
  if (auto != null) return <span>総合 {Math.round(auto)}</span>
  return <span className="muted">未評価</span>
}

export function FavoriteButton({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={active ? 'fav-btn on' : 'fav-btn'}
      aria-label={active ? 'お気に入りを解除' : 'お気に入りに登録'}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
    >
      {active ? '★' : '☆'}
    </button>
  )
}
