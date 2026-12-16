// レシピ研究所 E4-2: 認証コンテキスト（型とフック）
import { createContext, useContext } from 'react'
import type { ClassifiedAuthError } from './authState'
import type { SignInResult } from './signIn'

/**
 * E4-2 時点のログイン状態。E4-3 で詳細設計第4.3節の初期化状態機械
 * （authState.ts の AuthPhase）へ接続する。
 * signedIn は「認証成功・初期化は次工程」を表す一時状態であり、
 * 業務画面はまだ表示しない。
 */
export type LoginPhase = 'signedOut' | 'authenticating' | 'signedIn'

export interface AuthContextValue {
  phase: LoginPhase
  error: ClassifiedAuthError | null
  signIn: (email: string, password: string) => Promise<SignInResult>
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used within AuthProvider')
  return value
}
