// レシピ研究所 E4-3: AuthProvider（AuthOrchestratorのReact接続）
// 正は承認済み詳細設計 v1.5.1 第4.4節・第4.6節、実装準備計画 v1.7 E4-3。
// 認証操作の本体は authOrchestrator.ts に集約し、ここでは生成・購読・
// 同期契機イベント（画面復帰・フォーカス・オンライン／オフライン、
// E4-5）の配線だけを行う。LoginPage等の画面は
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
  passwordResetCode,
  children,
}: {
  client: SupabaseClient
  /** 起動前処理で取り込んだQuery code候補（メモリ内のみ。E4-8）。 */
  passwordResetCode?: string | null
  children: ReactNode
}) {
  const [orchestrator] = useState(
    () =>
      new AuthOrchestrator({
        client: client as unknown as OrchestratorClient,
        passwordResetCode: passwordResetCode ?? null,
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
    const onOffline = () => {
      orchestrator.handleOffline()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void orchestrator.handleSyncTrigger('visible')
      }
    }
    const onFocus = () => {
      void orchestrator.handleSyncTrigger('focus')
    }
    const onStorage = (event: StorageEvent) => {
      orchestrator.handleStorageEvent(event.key)
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('storage', onStorage)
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
  const manualSync = useCallback(() => orchestrator.manualSync(), [orchestrator])
  const requestPasswordReset = useCallback(
    (email: string) => orchestrator.requestPasswordReset(email),
    [orchestrator],
  )
  const updatePassword = useCallback(
    (password: string, confirmation: string) =>
      orchestrator.updatePassword(password, confirmation),
    [orchestrator],
  )
  const cancelPasswordReset = useCallback(
    () => orchestrator.cancelPasswordReset(),
    [orchestrator],
  )
  const retryPasswordResetSignOut = useCallback(
    () => orchestrator.retryPasswordResetSignOut(),
    [orchestrator],
  )
  const interruptPasswordReset = useCallback(
    () => orchestrator.interruptPasswordReset(),
    [orchestrator],
  )
  const dismissPasswordResetNotice = useCallback(
    () => orchestrator.dismissPasswordResetNotice(),
    [orchestrator],
  )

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
      manualSync,
      online: snapshot.online,
      passwordReset: snapshot.passwordReset,
      requestPasswordReset,
      updatePassword,
      cancelPasswordReset,
      retryPasswordResetSignOut,
      interruptPasswordReset,
      dismissPasswordResetNotice,
    }),
    [
      snapshot,
      signIn,
      signOut,
      retryBootstrap,
      retrySync,
      manualSync,
      requestPasswordReset,
      updatePassword,
      cancelPasswordReset,
      retryPasswordResetSignOut,
      interruptPasswordReset,
      dismissPasswordResetNotice,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
