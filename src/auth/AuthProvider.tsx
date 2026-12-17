// レシピ研究所 E4-3: AuthProvider（AuthOrchestratorのReact接続）
// 正は承認済み詳細設計 v1.5.1 第4.4節・第4.6節、実装準備計画 v1.7 E4-3。
// 認証操作の本体は authOrchestrator.ts に集約し、ここでは生成・購読・
// オンライン復帰イベントの配線だけを行う。LoginPage等の画面は
// supabase.auth を直接呼ばない（AUTH-20）。

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  AuthOrchestrator,
  type OrchestratorClient,
} from './authOrchestrator'
import { AuthContext, type AuthContextValue } from './authContext'

export function AuthProvider({
  client,
  children,
}: {
  client: SupabaseClient
  children: ReactNode
}) {
  const [orchestrator] = useState(
    () =>
      new AuthOrchestrator({
        client: client as unknown as OrchestratorClient,
      }),
  )
  const snapshot = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.getSnapshot,
    orchestrator.getSnapshot,
  )

  useEffect(() => {
    // StrictModeの二重EffectでもOrchestrator側で多重初期化を防ぐ。
    void orchestrator.start()
    const onOnline = () => {
      void orchestrator.handleOnline()
    }
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('online', onOnline)
      orchestrator.stop()
    }
  }, [orchestrator])

  const signIn = useCallback(
    (email: string, password: string) => orchestrator.signIn(email, password),
    [orchestrator],
  )
  const signOut = useCallback(() => orchestrator.signOut(), [orchestrator])
  const retryBootstrap = useCallback(
    () => orchestrator.retryBootstrap(),
    [orchestrator],
  )
  const retrySync = useCallback(() => orchestrator.retrySync(), [orchestrator])

  const value = useMemo<AuthContextValue>(
    () => ({
      phase: snapshot.phase,
      uid: snapshot.uid,
      email: snapshot.email,
      error: snapshot.error,
      userData: snapshot.userData,
      signIn,
      signOut,
      retryBootstrap,
      retrySync,
    }),
    [snapshot, signIn, signOut, retryBootstrap, retrySync],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
