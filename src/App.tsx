import { useState } from 'react'
import { getSupabaseClient } from './data/supabase'
import { CONFIG_ERROR_MESSAGE } from './auth/authState'
import { removeUrlAuthParams } from './auth/urlAuthParams'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth } from './auth/authContext'
import { LoginPage } from './auth/LoginPage'

// E4-2: 認証ゲート。
// - 起動時にまず URL 認証パラメータを検出・除去する（詳細設計第3.6.4節）。
//   除去完了前に Auth イベント購読・getSession・bootstrap を開始しない
//   （購読・初期化自体は E4-3 で接続する）。
// - 設定不足時はモック画面へフォールバックせず設定エラーを表示する（AUTH-16）。
// - 未認証時はログイン画面のみを表示し、業務画面・モック画面を表示しない（AUTH-01）。
// - ログイン成功後の初期化シーケンスと実データ Home は E4-3〜E4-4 で接続する。
//   それまでは業務データを表示しないプレースホルダとする。

function AuthGate() {
  const { phase } = useAuth()
  if (phase === 'signedIn') {
    return (
      <main className="login-main">
        <div className="login-card">
          <h1 className="login-title">レシピ研究所</h1>
          <p className="login-subtitle">ログインしました。初期化は次の工程で接続します。</p>
        </div>
      </main>
    )
  }
  return <LoginPage />
}

export default function App() {
  // URL 認証パラメータの除去を、クライアント生成・認証処理より先に1回だけ行う
  useState(() => removeUrlAuthParams())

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
    <AuthProvider client={supabase.client}>
      <AuthGate />
    </AuthProvider>
  )
}
