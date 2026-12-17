// レシピ研究所 E4-3: 認証コンテキスト（型とフック）
// 状態は詳細設計第4.3節の初期化状態機械（AuthPhase）へ接続済み。
import { createContext, useContext } from 'react'
import type { AuthPhase, ClassifiedAuthError } from './authState'
import type { UserData } from './authOrchestrator'
import type { SignInResult } from './signIn'

export interface AuthContextValue {
  phase: AuthPhase
  uid: string | null
  email: string | null
  error: ClassifiedAuthError | null
  userData: UserData | null
  signIn: (email: string, password: string) => Promise<SignInResult>
  signOut: () => Promise<void>
  retryBootstrap: () => Promise<void>
  /** マスタ取得＋同期の再試行（E4-4。Homeの同期エラーから）。 */
  retrySync: () => Promise<void>
  /** 手動同期（E4-5。Settings／同期状態表示のボタン）。 */
  manualSync: () => Promise<void>
  /** ブラウザのオンライン状態（E4-5。オフライン表示・操作無効化用）。 */
  online: boolean
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used within AuthProvider')
  return value
}
