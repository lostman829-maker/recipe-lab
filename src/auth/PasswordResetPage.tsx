// レシピ研究所 E4-8: パスワード再設定画面（送信・新パスワード・抑止表示）
// 正は承認済み設計 v0.4 第7節。
// - 固定文言のみを表示し、サーバーの生エラー・コードを表示しない。
// - 認証APIを直接呼ばず、AuthProvider 経由の操作を使う。
// - パスワード入力状態は処理終了後（成功・失敗とも）にクリアする。
// 小さな動きは既存ログイン画面の範囲（フローティングラベル、
// ボタンプレス、シェイク、スピナー、reduced-motion対応）を踏襲する。

import { useState, type FormEvent } from 'react'
import { useAuth } from './authContext'

/** 再設定メール送信フォーム（ログイン画面から切り替えて表示）。 */
export function PasswordResetRequestForm({ onBack }: { onBack: () => void }) {
  const { requestPasswordReset, passwordReset } = useAuth()
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [shakeKey, setShakeKey] = useState(0)
  const submitting = passwordReset.busy

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    const result = await requestPasswordReset(email)
    setMessage(result.message)
    if (result.status === 'inputError') {
      setShakeKey((k) => k + 1)
    }
  }

  return (
    <form
      key={shakeKey}
      className={shakeKey > 0 && message ? 'login-card shake' : 'login-card'}
      onSubmit={onSubmit}
      noValidate
    >
      <h1 className="login-title">レシピ研究所</h1>
      <p className="login-subtitle">パスワード再設定</p>
      <p className="auth-note">
        登録メールアドレスへ再設定用のメールを送ります。メールのリンクは、このブラウザ（Safari）で開いてください。
      </p>

      <div className="field">
        <input
          id="reset-email"
          type="email"
          autoComplete="email"
          inputMode="email"
          placeholder=" "
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={submitting}
        />
        <label htmlFor="reset-email">メールアドレス</label>
      </div>

      <div className="login-error" aria-live="polite" role={message ? 'status' : undefined}>
        {message ?? ''}
      </div>

      <button type="submit" className="login-button" disabled={submitting}>
        {submitting ? <span className="spinner" aria-hidden="true" /> : null}
        {submitting ? '送信中…' : '再設定メールを送る'}
      </button>
      <button
        type="button"
        className="login-button login-button-secondary"
        onClick={onBack}
        disabled={submitting}
      >
        ログインへ戻る
      </button>
      <p className="auth-note">
        メール送信には上限があるため、届かない場合は時間をおいてからお試しください。
      </p>
    </form>
  )
}

/** 新パスワード入力フォーム（再設定モード中のみ表示）。 */
function NewPasswordForm() {
  const { updatePassword, cancelPasswordReset, passwordReset } = useAuth()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [shakeKey, setShakeKey] = useState(0)
  const submitting = passwordReset.busy

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    try {
      const result = await updatePassword(password, confirmation)
      if (result.status === 'inputError' || result.status === 'error') {
        setMessage(result.message)
        setShakeKey((k) => k + 1)
      }
    } finally {
      // 成功・失敗のいずれでもパスワード入力状態をクリアする
      setPassword('')
      setConfirmation('')
    }
  }

  return (
    <form
      key={shakeKey}
      className={shakeKey > 0 && message ? 'login-card shake' : 'login-card'}
      onSubmit={onSubmit}
      noValidate
    >
      <h1 className="login-title">レシピ研究所</h1>
      <p className="login-subtitle">新しいパスワード</p>
      <p className="auth-note">8文字以上で入力してください。</p>

      <div className="field">
        <input
          id="reset-new-password"
          type="password"
          autoComplete="new-password"
          placeholder=" "
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={submitting}
        />
        <label htmlFor="reset-new-password">新しいパスワード</label>
      </div>

      <div className="field">
        <input
          id="reset-new-password-confirm"
          type="password"
          autoComplete="new-password"
          placeholder=" "
          value={confirmation}
          onChange={(e) => setConfirmation(e.target.value)}
          disabled={submitting}
        />
        <label htmlFor="reset-new-password-confirm">確認用</label>
      </div>

      <div className="login-error" aria-live="polite" role={message ? 'alert' : undefined}>
        {message ?? passwordReset.message ?? ''}
      </div>

      <button type="submit" className="login-button" disabled={submitting}>
        {submitting ? <span className="spinner" aria-hidden="true" /> : null}
        {submitting ? '変更中…' : 'パスワードを変更する'}
      </button>
      <button
        type="button"
        className="login-button login-button-secondary"
        onClick={() => void cancelPasswordReset()}
        disabled={submitting}
      >
        キャンセル
      </button>
    </form>
  )
}

/**
 * 再設定モード・抑止表示・通知表示の画面。
 * 業務画面は表示せず、bootstrap・同期も開始しない（Orchestrator側で抑止）。
 */
export function PasswordResetPage() {
  const {
    passwordReset,
    interruptPasswordReset,
    retryPasswordResetSignOut,
    dismissPasswordResetNotice,
  } = useAuth()
  const { mode, message, busy, canRetrySignOut } = passwordReset

  if (mode === 'recovery') {
    return (
      <main className="login-main">
        <NewPasswordForm />
      </main>
    )
  }

  return (
    <main className="login-main">
      <div className="login-card" role="status" aria-live="polite">
        <h1 className="login-title">レシピ研究所</h1>
        <p className="login-subtitle">パスワード再設定</p>
        {mode === 'exchanging' || (mode === 'completing' && busy) ? (
          <p className="auth-note">
            <span className="spinner spinner-dark" aria-hidden="true" /> 手続き中…
          </p>
        ) : (
          <p className="auth-note">{message ?? ''}</p>
        )}
        {mode === 'suppressed' ? (
          <button
            type="button"
            className="login-button login-button-secondary"
            onClick={() => void interruptPasswordReset()}
            disabled={busy}
          >
            手続きを中断してサインアウト
          </button>
        ) : null}
        {mode === 'completing' && canRetrySignOut ? (
          <button
            type="button"
            className="login-button"
            onClick={() => void retryPasswordResetSignOut()}
            disabled={busy}
          >
            もう一度試す
          </button>
        ) : null}
        {mode === 'notice' ? (
          <button
            type="button"
            className="login-button"
            onClick={dismissPasswordResetNotice}
          >
            ログインへ戻る
          </button>
        ) : null}
      </div>
    </main>
  )
}
