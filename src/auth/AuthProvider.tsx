// レシピ研究所 E4-2: AuthProvider（ログイン操作の集約）
// 正は承認済み詳細設計 v1.5.1 第2.3節・第3.6.2節、実装準備計画 v1.7 E4-2。
// E4-2 の範囲はログイン操作の集約まで。セッション復元・Authイベント購読・
// 初期化シーケンス・ログアウト・ユーザー切替は E4-3 の範囲であり、
// ここでは実装しない。

import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { classifiedAuthError, type ClassifiedAuthError } from './authState'
import { performSignIn, type SignInResult } from './signIn'
import { AuthContext, type LoginPhase } from './authContext'

export function AuthProvider({
  client,
  children,
}: {
  client: SupabaseClient
  children: ReactNode
}) {
  const [phase, setPhase] = useState<LoginPhase>('signedOut')
  const [error, setError] = useState<ClassifiedAuthError | null>(null)
  const inFlight = useRef(false)

  const signIn = useCallback(
    async (email: string, password: string): Promise<SignInResult> => {
      if (inFlight.current) {
        return { status: 'error', error: classifiedAuthError('UnknownError') }
      }
      inFlight.current = true
      setPhase('authenticating')
      setError(null)
      try {
        const result = await performSignIn(client, email, password)
        if (result.status === 'success') {
          setPhase('signedIn')
        } else {
          setPhase('signedOut')
          setError(result.error)
        }
        return result
      } finally {
        inFlight.current = false
      }
    },
    [client],
  )

  return <AuthContext.Provider value={{ phase, error, signIn }}>{children}</AuthContext.Provider>
}
