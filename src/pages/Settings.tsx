import { useState } from 'react'
import { useStore } from '../store'
import type { View } from '../nav'
import { formatDateTime } from '../ui'

export function Settings({ navigate }: { navigate: (v: View) => void }) {
  const store = useStore()
  const [displayName, setDisplayName] = useState(store.db.profile.displayName)
  const [saved, setSaved] = useState(false)

  const handleSaveName = () => {
    if (/\S/.test(displayName)) {
      store.setDisplayName(displayName.trim())
      setSaved(true)
    }
  }

  const handleReset = () => {
    if (window.confirm('この端末のローカルデータを削除し、初期状態に戻しますか？（モックデータでの動作です）')) {
      store.resetAll()
      setDisplayName('白井')
    }
  }

  return (
    <div className="page">
      <h1 className="page-title">設定</h1>

      <section className="detail-section">
        <h2>アカウント</h2>
        <label className="field">
          <span>表示名</span>
          <input
            type="text"
            maxLength={50}
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value)
              setSaved(false)
            }}
          />
        </label>
        <div className="action-row">
          <button type="button" className="primary-btn" onClick={handleSaveName}>
            保存する
          </button>
          {saved && <span className="muted">保存しました</span>}
        </div>
        <p className="muted">ログイン状態: モック（未接続）</p>
      </section>

      <section className="detail-section">
        <h2>同期状態</h2>
        <p className="muted">
          状態: 未接続（UIプロトタイプのためダミー表示です）
          <br />
          最終同期日時: —
          <br />
          ※ Supabase 接続は後続の工程（E2/E3）で実装します。
        </p>
      </section>

      <section className="detail-section">
        <h2>削除済みレシピ（{store.deletedRecipes.length}件）</h2>
        {store.deletedRecipes.length === 0 && <p className="muted">削除済みのレシピはありません</p>}
        {store.deletedRecipes.map((r) => (
          <div key={r.id} className="card">
            <div className="card-main">
              <div className="card-title">{r.title}</div>
              <div className="card-meta">削除日時: {r.deletedAt ? formatDateTime(r.deletedAt) : '—'}</div>
            </div>
            <div className="card-side">
              <button type="button" className="primary-btn" onClick={() => store.restoreRecipe(r.id)}>
                復元する
              </button>
            </div>
          </div>
        ))}
        <p className="muted">削除したレシピは無期限に保持され、いつでも復元できます。調理記録は削除されずに残ります。</p>
      </section>

      <section className="detail-section">
        <h2>この端末のデータ</h2>
        <p className="muted">
          現在はモックデータをこの端末（ブラウザ）に保存しています。レシピ {store.db.recipes.length}件 ／ 調理記録{' '}
          {store.db.records.length}件。
        </p>
        <div className="action-row">
          <button type="button" className="danger-btn" onClick={handleReset}>
            ローカルデータを削除（初期状態に戻す）
          </button>
        </div>
      </section>

      <section className="detail-section">
        <h2>このアプリについて</h2>
        <p className="muted">
          レシピ研究所 P0-1（UIプロトタイプ）。モックデータで画面構成と操作感を確認するためのものです。
        </p>
        <button type="button" className="link-btn" onClick={() => navigate({ name: 'home' })}>
          Home へ戻る
        </button>
      </section>
    </div>
  )
}
