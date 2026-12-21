import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { removeUrlAuthParams } from './auth/urlAuthParams'

// E4-2（R1レビュー指摘①）: URL 認証パラメータの検出・除去を、
// React 描画・Supabase クライアント生成・認証処理より前に行う
// （詳細設計第3.6.4節・第4.4節）。除去完了前に Auth イベント購読・
// getSession・bootstrap を開始しない（購読・初期化は E4-3）。
const { codeCandidate } = removeUrlAuthParams()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App passwordResetCode={codeCandidate} />
  </StrictMode>,
)
