import { getSupabaseClient } from './data/supabase'
import { CONFIG_ERROR_MESSAGE } from './auth/authState'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth } from './auth/authContext'
import { LoginPage } from './auth/LoginPage'
import { PasswordResetPage } from './auth/PasswordResetPage'
import { useState } from 'react'
import { UserDataProvider } from './data/UserDataProvider'
import { Home } from './pages/Home'
import { Settings } from './pages/Settings'

// E4-3〜E4-4: 認証ゲート＋初期化状態に応じた画面分岐。
// - URL認証パラメータの検出・除去は起動前（main.tsx）で完了している。
// - 設定不足時はモック画面へフォールバックせず設定エラーを表示する（AUTH-16）。
// - 未認証時はログイン画面のみを表示し、業務画面・モック画面を表示しない（AUTH-01）。
// - 認証済みツリーは key={uid} で再マウントし、旧ユーザーの画面・
//   メモリ状態を破棄する（詳細設計第4.4節手順4）。
// - E4-4でマスタ・初回同期・実データHomeを接続した。初期化中
//   （initialSyncing）もHomeの骨格と既存ローカルデータを先行表示し、
//   同期中であることを示す（第4.4節手順8、UI-E4-05）。
// - オフライン暫定表示は読み取り専用・認証確認待ちを明示する。
// - E4-5でSettings（アカウント／同期／ログアウト）を実接続し、
//   4タブ（Home／レシピ／調理記録／設定）のシェルにした。レシピ・
//   調理記録はE5／E8接続までプレースホルダとし、モック画面を本番
//   画面として表示しない（計画v1.7 第3.2節）。

function BootstrapScreen({ message }: { message: string }) {
  return (
    <main className="login-main">
      <div className="login-card" role="status" aria-live="polite">
        <h1 className="login-title">レシピ研究所</h1>
        <p className="login-subtitle">
          <span className="spinner spinner-dark" aria-hidden="true" /> {message}
        </p>
      </div>
    </main>
  )
}

function BootstrapErrorScreen() {
  const { phase, error, retryBootstrap, signOut } = useAuth()
  const fatal = phase === 'fatalDataError'
  return (
    <main className="login-main">
      <div className="login-card">
        <h1 className="login-title">レシピ研究所</h1>
        <p className="login-error" role="alert">
          {error?.message ?? '初期化に失敗しました。'}
        </p>
        {!fatal ? (
          <button
            type="button"
            className="login-button"
            onClick={() => void retryBootstrap()}
          >
            もう一度試す
          </button>
        ) : null}
        <button
          type="button"
          className="login-button login-button-secondary"
          onClick={() => void signOut()}
        >
          ログアウト
        </button>
      </div>
    </main>
  )
}

type ShellTab = 'home' | 'recipes' | 'records' | 'settings'

const SHELL_TABS: readonly { id: ShellTab; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'recipes', label: 'レシピ' },
  { id: 'records', label: '調理記録' },
  { id: 'settings', label: '設定' },
]

function PlaceholderPage({ title }: { title: string }) {
  return (
    <div className="page">
      <h1 className="page-title">{title}</h1>
      <p className="muted">この画面は今後の工程で接続します。</p>
    </div>
  )
}

function AuthenticatedShell() {
  const { userData } = useAuth()
  const [tab, setTab] = useState<ShellTab>('home')
  if (!userData) return <BootstrapScreen message="初期化中…" />
  return (
    <div className="app-shell">
      <nav className="sidebar" aria-label="メインナビゲーション">
        <div className="sidebar-logo">レシピ研究所</div>
        {SHELL_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-item${tab === item.id ? ' on' : ''}`}
            aria-current={tab === item.id ? 'page' : undefined}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <main className="main">
        {tab === 'home' ? <Home /> : null}
        {tab === 'recipes' ? <PlaceholderPage title="レシピ" /> : null}
        {tab === 'records' ? <PlaceholderPage title="調理記録" /> : null}
        {tab === 'settings' ? <Settings /> : null}
      </main>
      <nav className="tabbar" aria-label="メインナビゲーション">
        {SHELL_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`tab-item${tab === item.id ? ' on' : ''}`}
            aria-current={tab === item.id ? 'page' : undefined}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
    </div>
  )
}

function AuthGate() {
  const { phase, uid, userData, passwordReset } = useAuth()
  // E4-8: 再設定モード・抑止表示・通知表示中は業務画面を表示しない。
  if (passwordReset.mode !== 'none') {
    return <PasswordResetPage />
  }
  switch (phase) {
    case 'booting':
    case 'restoringSession':
    case 'openingDatabase':
      return <BootstrapScreen message="初期化中…" />
    case 'initialSyncing':
      // DB接続とプロフィール確認が終わっていれば、Homeの骨格と既存
      // ローカルデータを先行表示する（同期完了を待たない）。
      if (userData && uid) {
        return (
          <UserDataProvider key={uid} value={userData}>
            <AuthenticatedShell />
          </UserDataProvider>
        )
      }
      return <BootstrapScreen message="初期化中…" />
    case 'signingOut':
      return <BootstrapScreen message="ログアウト中…" />
    case 'signedOut':
    case 'authenticating':
      return <LoginPage />
    case 'bootstrapError':
    case 'fatalDataError':
      return <BootstrapErrorScreen />
    case 'sessionUnverified':
      if (userData && uid) {
        return (
          <UserDataProvider key={uid} value={userData}>
            <AuthenticatedShell />
          </UserDataProvider>
        )
      }
      return <BootstrapErrorScreen />
    case 'ready':
    case 'readyStale':
      if (userData && uid) {
        return (
          <UserDataProvider key={uid} value={userData}>
            <AuthenticatedShell />
          </UserDataProvider>
        )
      }
      return <BootstrapScreen message="初期化中…" />
    case 'configError':
      return (
        <main className="login-main">
          <div className="login-card">
            <h1 className="login-title">レシピ研究所</h1>
            <p role="alert">{CONFIG_ERROR_MESSAGE}</p>
          </div>
        </main>
      )
  }
}

export default function App({ passwordResetCode }: { passwordResetCode?: string | null }) {
  const supabase = getSupabaseClient()
  if (supabase.status === 'configError') {
    return (
      <div className="app-shell">
        <main className="main">
          <h1 className="page-title">レシピ研究所</h1>
          <p role="alert">{CONFIG_ERROR_MESSAGE}</p>
        </main>
      </div>
    )
  }
  return (
    <AuthProvider client={supabase.client} passwordResetCode={passwordResetCode ?? null}>
      <AuthGate />
    </AuthProvider>
  )
}
