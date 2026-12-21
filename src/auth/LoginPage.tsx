// レシピ研究所 E4-2: ログイン画面（メール＋パスワード）
// 正は承認済み詳細設計 v1.5.1 第3.5節・第3.6節、実装準備計画 v1.7 E4-2。
// - 登録・外部連携の導線は作らない。再設定導線はE4-8（設計v0.4）で追加。
// - 認証APIを直接呼ばず、AuthProvider の signIn へ入力値を渡す。
// - パスワードは保存・記録せず、認証処理終了後に入力状態をクリアする。
// - エラーは分類済み固定文言のみ表示する（生応答・エラーコードは出さない）。
// 小さな動き: フローティングラベル、ボタンプレス、エラー時のシェイク、
// 送信中スピナー（ローディング完了の前段）。

import { useState, type FormEvent } from 'react'
import { useAuth } from './authContext'
import { PasswordResetRequestForm } from './PasswordResetPage'

export function LoginPage() {
  const { phase, error, signIn, passwordReset } = useAuth()
  const [showReset, setShowReset] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [shakeKey, setShakeKey] = useState(0)
  const submitting = phase === 'authenticating'

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    try {
      const result = await signIn(email, password)
      if (result.status === 'error') {
        setShakeKey((k) => k + 1)
      }
    } finally {
      // 成功・失敗のいずれでもパスワード入力状態をクリアする（AUTH-19）
      setPassword('')
    }
  }

  if (showReset) {
    return (
      <main className="login-main">
        <PasswordResetRequestForm onBack={() => setShowReset(false)} />
      </main>
    )
  }

  return (
    <main className="login-main">
      <form
        key={shakeKey}
        className={shakeKey > 0 && error ? 'login-card shake' : 'login-card'}
        onSubmit={onSubmit}
        noValidate
      >
        <h1 className="login-title">レシピ研究所</h1>
        <p className="login-subtitle">ログイン</p>

        <div className="field">
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder=" "
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
          />
          <label htmlFor="login-email">メールアドレス</label>
        </div>

        <div className="field">
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            placeholder=" "
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
          />
          <label htmlFor="login-password">パスワード</label>
        </div>

        <div className="login-error" aria-live="polite" role={error ? 'alert' : undefined}>
          {error ? error.message : (passwordReset.message ?? '')}
        </div>

        <button type="submit" className="login-button" disabled={submitting}>
          {submitting ? <span className="spinner" aria-hidden="true" /> : null}
          {submitting ? 'ログイン中…' : 'ログイン'}
        </button>
        <button
          type="button"
          className="login-link"
          onClick={() => setShowReset(true)}
          disabled={submitting}
        >
          パスワードを忘れた場合
        </button>
      </form>
    </main>
  )
}
