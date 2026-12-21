// レシピ研究所 E4-8: 認証変更ロック（Web Locks API の薄いラッパー）
// 正は承認済み設計 v0.4 第5.5節。
// - 同一オリジン全タブ共通の排他ロックを1つ使う。ロック名はアプリ固有の
//   固定名とし、Supabase 内部の lock:<storageKey> 形式とは別名にする。
// - 取得タイムアウト10秒は取得待ちにのみ適用し、取得後の実行は
//   打ち切らない。steal は使わない。
// - ロック非対応・取得失敗時のフォールバック（localStorage ミューテックス等）
//   は実装しない。呼び出し側は安全側に中止する。
// - 同一タブ内の再入は Web Locks では不可のため、保持中の再取得要求は
//   実行せず 'busy' として返す（Orchestrator 側の排他管理が正）。

/** 認証変更ロック名（Supabase 内部ロックとは別名）。 */
export const AUTH_MUTATION_LOCK_NAME = 'recipe-lab-auth-mutation-v1'

/** ロック取得タイムアウト（取得待ちのみに適用）。 */
export const AUTH_MUTATION_LOCK_TIMEOUT_MS = 10_000

export type AuthMutationLockResult<T> =
  | { status: 'acquired'; value: T }
  | { status: 'unavailable' }
  | { status: 'timeout' }
  | { status: 'rejected' }
  | { status: 'busy' }

export interface AuthMutationLock {
  /** Web Locks が利用できる環境か（機能検出）。 */
  isAvailable(): boolean
  /**
   * ロックを取得できた場合だけ fn を実行し、fn の完了まで保持する。
   * 取得できなかった場合は fn を実行しない。
   */
  runExclusive<T>(fn: () => Promise<T>): Promise<AuthMutationLockResult<T>>
}

/** navigator.locks の最小形状（モック注入用）。 */
export interface LockManagerLike {
  request(
    name: string,
    options: { mode: 'exclusive'; signal?: AbortSignal },
    callback: () => Promise<unknown>,
  ): Promise<unknown>
}

function defaultLockManager(): LockManagerLike | null {
  if (typeof navigator === 'undefined') return null
  const locks = (navigator as { locks?: unknown }).locks
  if (
    typeof locks === 'object' &&
    locks !== null &&
    typeof (locks as { request?: unknown }).request === 'function'
  ) {
    return locks as LockManagerLike
  }
  return null
}

/**
 * Web Locks 実装。lockManager を注入した場合はそれを使い、
 * null を明示した場合は非対応環境として扱う（テスト用）。
 */
export function createWebAuthMutationLock(
  lockManager?: LockManagerLike | null,
  timeoutMs: number = AUTH_MUTATION_LOCK_TIMEOUT_MS,
): AuthMutationLock {
  const manager = lockManager === undefined ? defaultLockManager() : lockManager
  let holding = false
  let acquiring = false

  return {
    isAvailable() {
      return manager !== null
    },
    async runExclusive<T>(fn: () => Promise<T>): Promise<AuthMutationLockResult<T>> {
      if (manager === null) return { status: 'unavailable' }
      if (holding || acquiring) return { status: 'busy' }
      acquiring = true
      const controller = new AbortController()
      let granted = false
      let timedOut = false
      const timer = setTimeout(() => {
        if (!granted) {
          timedOut = true
          controller.abort()
        }
      }, timeoutMs)
      try {
        let value: T | undefined
        let fnError: unknown = null
        let fnThrew = false
        await manager.request(
          AUTH_MUTATION_LOCK_NAME,
          { mode: 'exclusive', signal: controller.signal },
          async () => {
            granted = true
            acquiring = false
            holding = true
            clearTimeout(timer)
            try {
              value = await fn()
            } catch (error) {
              fnThrew = true
              fnError = error
            } finally {
              holding = false
            }
          },
        )
        if (!granted) return { status: timedOut ? 'timeout' : 'rejected' }
        if (fnThrew) throw fnError
        return { status: 'acquired', value: value as T }
      } catch (error) {
        if (!granted) {
          // 取得前の失敗（タイムアウトによる AbortError を含む）。
          // fn は実行されていない。
          return { status: timedOut ? 'timeout' : 'rejected' }
        }
        throw error
      } finally {
        clearTimeout(timer)
        acquiring = false
        holding = false
      }
    },
  }
}
