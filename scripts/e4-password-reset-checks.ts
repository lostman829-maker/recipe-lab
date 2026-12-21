// E4-8 パスワード再設定フローのモック検証（実環境接続・メール送信なし）。
// 対象: 実装計画v0.1 第5節 分類A〜H＋テスト補強2点（新規-1・新規-2）。
// 使い方: node scripts/e4-password-reset-checks.mjs

import 'fake-indexeddb/auto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  AuthOrchestrator,
  RESET_COMPLETED_MESSAGE,
  RESET_GENERIC_FAILURE_MESSAGE,
  RESET_SENT_MESSAGE,
  type OrchestratorClient,
} from '../src/auth/authOrchestrator'
import {
  createWebAuthMutationLock,
  type LockManagerLike,
} from '../src/auth/authMutationLock'
import {
  BOOTSTRAP_SUPPRESSION_KEY,
  PASSWORD_RESET_REQUEST_KEY,
  PASSWORD_RESET_REQUEST_TTL_MS,
  createPasswordResetStorage,
  isPasswordResetRequestValid,
  type StorageLike,
} from '../src/auth/passwordResetStorage'
import { cleanUrlAuthParams, removeUrlAuthParams } from '../src/auth/urlAuthParams'
import { SessionManager } from '../src/data/session'
import type { RecipeDb } from '../src/data/db'

let passed = 0
let failed = 0
function check(name: string, cond: boolean) {
  if (cond) {
    passed++
  } else {
    failed++
    console.error(`FAIL: ${name}`)
  }
}

const UID_A = '11111111-1111-4111-8111-111111111111'
const UID_B = '22222222-2222-4222-8222-222222222222'
const T0 = 1_700_000_000_000
let nowVal = T0

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

async function flush(times = 20) {
  for (let i = 0; i < times; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
  for (let i = 0; i < times; i++) await Promise.resolve()
}

async function waitFor(cond: () => boolean, label: string) {
  for (let i = 0; i < 200; i++) {
    if (cond()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error(`waitFor timeout: ${label}`)
}

/** 同一ロック名で直列化される Web Locks フェイク（タブ間共有）。 */
class FakeLockManager implements LockManagerLike {
  private held = false
  private queue: Array<() => void> = []

  async request(
    _name: string,
    options: { mode: 'exclusive'; signal?: AbortSignal },
    callback: () => Promise<unknown>,
  ): Promise<unknown> {
    if (this.held) {
      await new Promise<void>((resolve, reject) => {
        const grant = () => {
          cleanup()
          resolve()
        }
        const onAbort = () => {
          this.queue = this.queue.filter((q) => q !== grant)
          cleanup()
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        }
        const cleanup = () => options.signal?.removeEventListener('abort', onAbort)
        options.signal?.addEventListener('abort', onAbort)
        this.queue.push(grant)
      })
    }
    this.held = true
    try {
      return await callback()
    } finally {
      this.held = false
      const next = this.queue.shift()
      if (next) next()
    }
  }
}

function sharedStorage(): StorageLike & { dump(): string } {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    dump: () => [...map.entries()].map(([k, v]) => `${k}=${v}`).join('&'),
  }
}

interface SharedAuth {
  uid: string | null
}

interface MockOptions {
  resetError?: unknown
  exchangeBehavior?: (shared: SharedAuth) => Promise<{ sessionUid: string | null; error: unknown; noUserId?: boolean }>
  updateError?: unknown
  signOutBehavior?: (attempt: number, shared: SharedAuth) => Promise<{ error: unknown }>
  getSessionBehavior?: (attempt: number, shared: SharedAuth) => Promise<{ uid: string | null; error: unknown }>
  signInBehavior?: (shared: SharedAuth) => Promise<{ uid: string | null; error: unknown }>
}

function mockClient(shared: SharedAuth, options: MockOptions = {}) {
  const calls: string[] = []
  let listener: ((event: string, session: unknown) => void) | null = null
  let signOutAttempts = 0
  let getSessionAttempts = 0
  const sessionOf = (uid: string | null) =>
    uid ? { user: { id: uid, email: 'a@example.com' } } : null
  const client: OrchestratorClient = {
    auth: {
      async getSession() {
        calls.push('getSession')
        getSessionAttempts++
        if (options.getSessionBehavior) {
          const r = await options.getSessionBehavior(getSessionAttempts, shared)
          return { data: { session: sessionOf(r.uid) }, error: r.error }
        }
        return { data: { session: sessionOf(shared.uid) }, error: null }
      },
      onAuthStateChange(callback) {
        calls.push('subscribe')
        listener = callback as (event: string, session: unknown) => void
        return { data: { subscription: { unsubscribe: () => calls.push('unsubscribe') } } }
      },
      async signInWithPassword() {
        calls.push('signInWithPassword')
        if (options.signInBehavior) {
          const r = await options.signInBehavior(shared)
          if (r.uid) shared.uid = r.uid
          return {
            data: { user: r.uid ? { id: r.uid } : null, session: sessionOf(r.uid) },
            error: r.error,
          }
        }
        shared.uid = UID_A
        return { data: { user: { id: UID_A }, session: sessionOf(UID_A) }, error: null }
      },
      async signOut(opts) {
        calls.push(`signOut:${opts.scope}`)
        signOutAttempts++
        if (options.signOutBehavior) {
          const r = await options.signOutBehavior(signOutAttempts, shared)
          if (!r.error) shared.uid = null
          return r
        }
        shared.uid = null
        return { error: null }
      },
      async resetPasswordForEmail(email, opts) {
        calls.push(`resetPasswordForEmail:${email}:${opts.redirectTo}`)
        return { data: {}, error: options.resetError ?? null }
      },
      async exchangeCodeForSession(code) {
        calls.push(`exchangeCodeForSession:${code}`)
        if (options.exchangeBehavior) {
          const r = await options.exchangeBehavior(shared)
          if (r.sessionUid) shared.uid = r.sessionUid
          if (r.noUserId) {
            return { data: { session: { user: {} } }, error: r.error }
          }
          return { data: { session: sessionOf(r.sessionUid) }, error: r.error }
        }
        shared.uid = UID_A
        return { data: { session: sessionOf(UID_A) }, error: null }
      },
      async updateUser(attrs) {
        calls.push(`updateUser:${attrs.password.length}`)
        return { data: {}, error: options.updateError ?? null }
      },
    },
    from() {
      return {
        select() {
          return {
            eq(_column: 'id', uid: string) {
              return {
                async maybeSingle() {
                  calls.push(`profiles:${uid}`)
                  return { data: { id: uid, display_name: null }, error: null }
                },
              }
            },
          }
        },
      }
    },
  }
  return {
    client,
    calls,
    emit(event: string, uid: string | null) {
      listener?.(event, sessionOf(uid))
    },
    count(prefix: string) {
      return calls.filter((c) => c.startsWith(prefix)).length
    },
  }
}

interface TabDeps {
  shared: SharedAuth
  storage: StorageLike
  lockManager: FakeLockManager | null
  code?: string | null
  mockOptions?: MockOptions
  lockTimeoutMs?: number
}

function makeTab(deps: TabDeps) {
  const mock = mockClient(deps.shared, deps.mockOptions)
  const storage = createPasswordResetStorage(deps.storage)
  let syncCount = 0
  const orchestrator = new AuthOrchestrator({
    client: mock.client,
    sessionManager: new SessionManager(),
    isOnline: () => true,
    sleep: async () => {},
    now: () => nowVal,
    passwordResetCode: deps.code ?? null,
    passwordResetStorage: storage,
    passwordResetRedirectTo: 'https://example.invalid/recipe-lab/',
    authMutationLock: createWebAuthMutationLock(
      deps.lockManager,
      deps.lockTimeoutMs ?? 60,
    ),
    openDb: async (session, uid) => {
      mock.calls.push(`openDb:${uid}`)
      await session.registerDbConnection(uid, async () => {})
      return { uid, close: () => {} } as unknown as RecipeDb
    },
    fetchMastersFn: async () => {
      throw new Error('masters unavailable in mock')
    },
    syncRunner: async () => {
      syncCount++
      return { pages: 1, appliedChanges: 0, upperRevision: 0 } as never
    },
  })
  return {
    orchestrator,
    mock,
    storage,
    get syncCount() {
      return syncCount
    },
  }
}

function freshEnv() {
  nowVal = T0
  return {
    shared: { uid: null } as SharedAuth,
    storage: sharedStorage(),
    lockManager: new FakeLockManager(),
  }
}

async function main() {
  // ---------- 分類A: URL防御 ----------
  {
    const r = cleanUrlAuthParams('https://example.invalid/recipe-lab/?code=abc123&foo=1#/recipes?x=2')
    check('A Query codeは候補としてメモリへ・URLから除去・無関係保持',
      r.codeCandidate === 'abc123' && !r.url.includes('code=') && r.url.includes('foo=1') && r.url.includes('#/recipes?x=2'))
    const frag = cleanUrlAuthParams('https://example.invalid/recipe-lab/#access_token=secret&code=xyz')
    check('A Fragmentトークン・codeは候補にせず除去',
      frag.codeCandidate === null && !frag.url.includes('secret') && !frag.url.includes('xyz'))
    let replaceCount = 0
    let replacedUrl = ''
    const fakeWin = {
      location: { href: 'https://example.invalid/recipe-lab/?code=abc123' },
      history: {
        state: null,
        replaceState: (_s: unknown, _t: string, url: string) => {
          replaceCount++
          replacedUrl = url
        },
      },
    } as unknown as Window
    const removed = removeUrlAuthParams(fakeWin)
    check('A replaceStateは1回・候補返却',
      replaceCount === 1 && removed.codeCandidate === 'abc123' && !replacedUrl.includes('abc123'))
  }

  // ---------- 土台: ロック・ストレージ ----------
  {
    const manager = new FakeLockManager()
    const lockA = createWebAuthMutationLock(manager, 40)
    const lockB = createWebAuthMutationLock(manager, 40)
    const order: string[] = []
    const gate = deferred<void>()
    const first = lockA.runExclusive(async () => {
      order.push('a-start')
      await gate.promise
      order.push('a-end')
      return 1
    })
    await flush()
    const second = await lockB.runExclusive(async () => {
      order.push('b')
      return 2
    })
    check('土台 ロック取得タイムアウトで実行しない',
      second.status === 'timeout' && !order.includes('b'))
    gate.resolve()
    const firstResult = await first
    check('土台 取得待ちタイムアウトが取得後の実行を打ち切らない',
      firstResult.status === 'acquired' && order.join(',') === 'a-start,a-end')
    const unavailable = createWebAuthMutationLock(null)
    check('土台 ロック非対応はunavailable・実行しない',
      !unavailable.isAvailable() &&
        (await unavailable.runExclusive(async () => 1)).status === 'unavailable')
    const reentry = await lockA.runExclusive(async () =>
      lockA.runExclusive(async () => 1),
    )
    check('R1新規-1 同一タブ再入はキューへ並ばず即時busyで実行されない',
      reentry.status === 'acquired' && reentry.value.status === 'busy')
    // 外側処理が取得タイムアウトより短く終わる独立した同時呼び出しでも、
    // 待機していた2回目が解放後に遅れて実行されないこと。
    const gate2 = deferred<void>()
    const dupOrder: string[] = []
    const dupFirst = lockA.runExclusive(async () => {
      dupOrder.push('first-start')
      await gate2.promise
      dupOrder.push('first-end')
      return 1
    })
    await flush()
    const dupSecond = await lockA.runExclusive(async () => {
      dupOrder.push('second')
      return 2
    })
    gate2.resolve()
    const dupFirstResult = await dupFirst
    await flush()
    check('R1新規-1 同一タブ同時呼び出しは外側が短時間で終わっても2回目を実行しない',
      dupSecond.status === 'busy' && dupFirstResult.status === 'acquired' &&
        dupOrder.join(',') === 'first-start,first-end')
    const afterRelease = await lockA.runExclusive(async () => 3)
    check('R1新規-1 解放後の同一タブ操作は通常どおり取得できる',
      afterRelease.status === 'acquired' && afterRelease.value === 3)

    const store = sharedStorage()
    const ps = createPasswordResetStorage(store)
    ps.writeRequest(T0)
    ps.writeMarker(T0)
    check('土台 フラグ／マーカーは時刻のみ保存',
      store.dump().includes(String(T0)) && !store.dump().includes('@'))
    check('土台 有効時間30分・境界・未来時刻は期限切れ',
      isPasswordResetRequestValid({ requestedAt: T0 }, T0 + PASSWORD_RESET_REQUEST_TTL_MS) &&
        !isPasswordResetRequestValid({ requestedAt: T0 }, T0 + PASSWORD_RESET_REQUEST_TTL_MS + 1) &&
        !isPasswordResetRequestValid({ requestedAt: T0 + 1000 }, T0) &&
        !isPasswordResetRequestValid(null, T0))
  }

  // ---------- 分類B: 送信画面とフラグ作成 ----------
  {
    const env = freshEnv()
    const tab = makeTab(env)
    await tab.orchestrator.start()
    const invalid = await tab.orchestrator.requestPasswordReset('not-an-email')
    check('B 空・形式不正で未送信',
      invalid.status === 'inputError' && tab.mock.count('resetPasswordForEmail') === 0 &&
        tab.storage.readRequest() === null)
    const sent = await tab.orchestrator.requestPasswordReset('  a@example.com ')
    check('B 送信成功時のみフラグ作成・汎用文言・redirectTo公開URL',
      sent.status === 'sent' && sent.message === RESET_SENT_MESSAGE &&
        tab.storage.readRequest()?.requestedAt === T0 &&
        tab.mock.calls.some((c) => c.includes('https://example.invalid/recipe-lab/')))
    nowVal = T0 + 60_000
    await tab.orchestrator.requestPasswordReset('a@example.com')
    check('B 再送成功で時刻上書き', tab.storage.readRequest()?.requestedAt === T0 + 60_000)
  }
  {
    const env = freshEnv()
    const tab = makeTab({ ...env, mockOptions: { resetError: { status: 429, code: 'over_request_rate_limit' } } })
    tab.storage.writeRequest(T0 - 1000)
    await tab.orchestrator.start()
    const r = await tab.orchestrator.requestPasswordReset('a@example.com')
    check('B レート制限案内・自動リトライなし・既存フラグ不変',
      r.status === 'rateLimited' && tab.mock.count('resetPasswordForEmail') === 1 &&
        tab.storage.readRequest()?.requestedAt === T0 - 1000)
  }
  {
    const env = freshEnv()
    const tab = makeTab({ ...env, lockManager: null })
    await tab.orchestrator.start()
    const r = await tab.orchestrator.requestPasswordReset('a@example.com')
    check('B ロック非対応で送信開始せずフラグも作らない',
      r.status === 'unavailable' && tab.mock.count('resetPasswordForEmail') === 0 &&
        tab.storage.readRequest() === null)
  }

  // ---------- 分類C/H: 交換成功→更新→完了 ----------
  {
    const env = freshEnv()
    const tab = makeTab({ ...env, code: 'code-1' })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    await tab.orchestrator.start()
    const snap = tab.orchestrator.getSnapshot()
    check('C 交換成功で再設定モード・bootstrapなし・交換1回（StrictMode相当）',
      snap.passwordReset.mode === 'recovery' && tab.mock.count('exchangeCodeForSession') === 1 &&
        tab.mock.count('profiles:') === 0 && tab.storage.readRequest() === null &&
        tab.storage.readMarker() !== null)
    check('C claim・codeがストレージへ永続化されない',
      !env.storage.dump().includes('code-1'))
    const short = await tab.orchestrator.updatePassword('short', 'short')
    const mismatch = await tab.orchestrator.updatePassword('longenough1', 'longenough2')
    check('H 8文字未満・確認不一致で未送信',
      short.status === 'inputError' && mismatch.status === 'inputError' &&
        tab.mock.count('updateUser') === 0)
    const done = await tab.orchestrator.updatePassword('new-password-1', 'new-password-1')
    const after = tab.orchestrator.getSnapshot()
    check('H 成功でsignOut(scope:local)＋マーカー消去＋ログイン画面＋完了文言',
      done.status === 'completed' && after.phase === 'signedOut' &&
        after.passwordReset.mode === 'none' && after.passwordReset.message === RESET_COMPLETED_MESSAGE &&
        tab.mock.calls.includes('signOut:local') && tab.storage.readMarker() === null &&
        env.shared.uid === null)
    check('H パスワードがストレージへ出ない', !env.storage.dump().includes('new-password'))
  }

  // ---------- 分類C: 交換失敗・フラグなし・期限切れ ----------
  {
    const env = freshEnv()
    const tab = makeTab({
      ...env,
      code: 'code-x',
      mockOptions: { exchangeBehavior: async () => ({ sessionUid: null, error: { status: 400 } }) },
    })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    check('C 交換失敗で汎用文言・マーカー消去・フラグ復活なし',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'notice' &&
        tab.storage.readMarker() === null && tab.storage.readRequest() === null &&
        tab.mock.count('signOut') === 0)
  }
  for (const [label, requestedAt] of [
    ['フラグなし', null],
    ['期限切れ', T0 - PASSWORD_RESET_REQUEST_TTL_MS - 1],
    ['未来時刻', T0 + 60_000],
  ] as const) {
    const env = freshEnv()
    const tab = makeTab({ ...env, code: 'code-y' })
    if (requestedAt !== null) tab.storage.writeRequest(requestedAt)
    await tab.orchestrator.start()
    check(`C ${label}は交換しない`,
      tab.mock.count('exchangeCodeForSession') === 0 &&
        tab.orchestrator.getSnapshot().passwordReset.mode === 'notice')
  }

  // ---------- 分類C: イベント競合 ----------
  {
    // PASSWORD_RECOVERY先行
    const env = freshEnv()
    const gate = deferred<{ sessionUid: string; error: null }>()
    const tab = makeTab({ ...env, code: 'code-e', mockOptions: { exchangeBehavior: () => gate.promise } })
    tab.storage.writeRequest(T0)
    const startPromise = tab.orchestrator.start()
    await waitFor(() => tab.mock.count('exchangeCodeForSession') === 1, 'exchange start')
    tab.mock.emit('PASSWORD_RECOVERY', UID_A)
    await flush()
    check('C イベント先行でも即時遷移しない',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'exchanging')
    gate.resolve({ sessionUid: UID_A, error: null })
    await startPromise
    check('C イベント先行＋交換成功で再設定モード1回',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'recovery')
    tab.mock.emit('PASSWORD_RECOVERY', UID_A)
    tab.mock.emit('TOKEN_REFRESHED', UID_A)
    await flush()
    check('C 交換後のイベントで二重遷移・bootstrapなし',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'recovery' &&
        tab.mock.count('profiles:') === 0)
    const done = await tab.orchestrator.updatePassword('new-password-2', 'new-password-2')
    check('C TOKEN_REFRESHED反映後も更新できる', done.status === 'completed')
  }
  {
    // claimなしイベント
    const env = freshEnv()
    const tab = makeTab(env)
    await tab.orchestrator.start()
    tab.mock.emit('PASSWORD_RECOVERY', UID_A)
    await flush()
    check('C claimなしイベントで再設定・bootstrap・自動サインアウトなし',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'none' &&
        tab.mock.count('profiles:') === 0 && tab.mock.count('signOut') === 0)
  }
  {
    // claim作成時点で有効なら境界越えでも成立
    const env = freshEnv()
    const gate = deferred<{ sessionUid: string; error: null }>()
    const tab = makeTab({ ...env, code: 'code-b', mockOptions: { exchangeBehavior: () => gate.promise } })
    tab.storage.writeRequest(T0)
    nowVal = T0 + PASSWORD_RESET_REQUEST_TTL_MS - 1000
    const startPromise = tab.orchestrator.start()
    await waitFor(() => tab.mock.count('exchangeCodeForSession') === 1, 'exchange start')
    nowVal = T0 + PASSWORD_RESET_REQUEST_TTL_MS + 60_000
    gate.resolve({ sessionUid: UID_A, error: null })
    await startPromise
    check('C claim作成時点で有効な試行は境界越えでも成立',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'recovery')
    await tab.orchestrator.cancelPasswordReset()
  }

  // ---------- 分類D: 通常ログインとの競合 ----------
  {
    const env = freshEnv()
    env.shared.uid = UID_A
    const tab = makeTab({ ...env, code: 'code-l' })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    check('D ログイン済み着地で通常起動継続・交換なし・フラグ消去・サインアウトなし',
      tab.mock.count('exchangeCodeForSession') === 0 && tab.mock.count('signOut') === 0 &&
        tab.storage.readRequest() === null && tab.orchestrator.getSnapshot().uid === UID_A)
  }
  {
    const env = freshEnv()
    const tab = makeTab({ ...env, code: 'code-m' })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    const r = await tab.orchestrator.signIn('a@example.com', 'password-1')
    check('D 再設定処理中のログインを開始しない',
      r.status === 'error' && tab.mock.count('signInWithPassword') === 0)
    await tab.orchestrator.cancelPasswordReset()
    check('D キャンセルはsignOut(scope:local)＋マーカー消去',
      tab.mock.calls.includes('signOut:local') && tab.storage.readMarker() === null)
  }
  {
    const env = freshEnv()
    const tab = makeTab(env)
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    const r = await tab.orchestrator.signIn('a@example.com', 'password-1')
    check('D 通常ログイン成功でフラグ消去',
      r.status === 'success' && tab.storage.readRequest() === null)
    await tab.orchestrator.signOut()
    check('G 通常ログアウトはsignOut(scope:local)',
      tab.mock.calls.includes('signOut:local') &&
        tab.orchestrator.getSnapshot().phase === 'signedOut')
  }

  // ---------- 分類E: 複数タブ競合 ----------
  {
    const env = freshEnv()
    const gate = deferred<{ sessionUid: string; error: null }>()
    const tab1 = makeTab({ ...env, code: 'code-t', mockOptions: { exchangeBehavior: () => gate.promise } })
    const tab2 = makeTab({ ...env, code: 'code-t' })
    tab1.storage.writeRequest(T0)
    const start1 = tab1.orchestrator.start()
    await waitFor(() => tab1.mock.count('exchangeCodeForSession') === 1, 'tab1 exchange')
    const start2 = tab2.orchestrator.start()
    await flush()
    gate.resolve({ sessionUid: UID_A, error: null })
    await start1
    check('E 両タブ同時でも交換は1回だけ（待機側は未交換）',
      tab1.mock.count('exchangeCodeForSession') + tab2.mock.count('exchangeCodeForSession') === 1 &&
        tab1.orchestrator.getSnapshot().passwordReset.mode === 'recovery')
    // 再設定モード中に別タブのログイン・送信はタイムアウトして実行されない
    const loginTry = await tab2.orchestrator.signIn('a@example.com', 'password-1')
    const sendTry = await tab2.orchestrator.requestPasswordReset('a@example.com')
    check('E 再設定モード中の別タブログイン・送信は実行されない',
      loginTry.status === 'error' && tab2.mock.count('signInWithPassword') === 0 &&
        sendTry.status === 'busy' && tab2.mock.count('resetPasswordForEmail') === 0)
    await tab1.orchestrator.cancelPasswordReset()
    await start2
    check('E 待機側は再確認で交換・サインアウトをしない',
      tab2.mock.count('exchangeCodeForSession') === 0 && tab2.mock.count('signOut') === 0)
  }
  {
    // 交換失敗＋未観測セッション残存 → 自動サインアウトせず抑止
    const env = freshEnv()
    let getSessionCalls = 0
    const tab = makeTab({
      ...env,
      code: 'code-u',
      mockOptions: {
        exchangeBehavior: async () => ({ sessionUid: null, error: { status: 400 } }),
        getSessionBehavior: async () => {
          getSessionCalls++
          return { uid: getSessionCalls === 1 ? null : UID_B, error: null }
        },
      },
    })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    check('E 交換失敗時に未観測セッションがあっても自動サインアウトせず抑止',
      tab.mock.count('signOut') === 0 &&
        tab.orchestrator.getSnapshot().passwordReset.mode === 'suppressed' &&
        tab.storage.readMarker() !== null)
  }
  {
    // ロック非対応・取得タイムアウトで交換しない
    const env = freshEnv()
    const tab = makeTab({ ...env, code: 'code-n', lockManager: null })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    check('E ロック非対応でフラグ消費・交換・サインアウトなし',
      tab.mock.count('exchangeCodeForSession') === 0 && tab.mock.count('signOut') === 0 &&
        tab.storage.readRequest() !== null &&
        tab.orchestrator.getSnapshot().passwordReset.mode === 'notice')
  }
  {
    const env = freshEnv()
    const hold = deferred<void>()
    void env.lockManager.request('hold', { mode: 'exclusive' }, () => hold.promise)
    await flush()
    const tab = makeTab({ ...env, code: 'code-o' })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    check('E ロック取得タイムアウトでフラグ消費・交換なし',
      tab.mock.count('exchangeCodeForSession') === 0 && tab.storage.readRequest() !== null)
    hold.resolve()
    await flush()
  }

  // ---------- 分類F: セッション同一性確認 ----------
  {
    const env = freshEnv()
    const tab = makeTab({ ...env, code: 'code-f' })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    tab.mock.emit('TOKEN_REFRESHED', UID_B)
    await flush()
    const r = await tab.orchestrator.updatePassword('new-password-3', 'new-password-3')
    check('F 別ユーザーイベントで不一致・updateUserも自動サインアウトもしない',
      r.status === 'suppressed' && tab.mock.count('updateUser') === 0 &&
        tab.mock.count('signOut') === 0 && tab.storage.readMarker() !== null)
    // claim終了に伴うロック解放の完了を待ってから明示的に中断する
    // （解放前の同一タブ要求はR1新規-1のガードでbusyになる）。
    await flush()
    const interrupted = await tab.orchestrator.interruptPasswordReset()
    check('F 抑止表示からの明示的中断でsignOut(scope:local)＋マーカー・フラグ消去',
      interrupted.status === 'cancelled' && tab.mock.calls.includes('signOut:local') &&
        tab.storage.readMarker() === null && tab.storage.readRequest() === null)
  }
  {
    const env = freshEnv()
    const tab = makeTab({
      ...env,
      code: 'code-g',
      mockOptions: { exchangeBehavior: async () => ({ sessionUid: null, error: null, noUserId: true }) },
    })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    check('F ユーザーIDなしは確認不能・抑止・マーカー残留',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'suppressed' &&
        tab.mock.count('signOut') === 0 && tab.storage.readMarker() !== null)
  }
  {
    const env = freshEnv()
    const tab = makeTab({ ...env, code: 'code-h' })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    tab.mock.emit('SIGNED_OUT', null)
    await flush()
    const r = await tab.orchestrator.updatePassword('new-password-4', 'new-password-4')
    check('F SIGNED_OUT後はupdateUserも自動サインアウトもしない',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'suppressed' &&
        r.status === 'busy' && tab.mock.count('updateUser') === 0 &&
        tab.mock.count('signOut') === 0)
  }

  // ---------- 分類H: 更新失敗・サインアウト再試行 ----------
  {
    const env = freshEnv()
    const tab = makeTab({ ...env, code: 'code-i', mockOptions: { updateError: { status: 422 } } })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    const r = await tab.orchestrator.updatePassword('new-password-5', 'new-password-5')
    check('H 更新失敗で再入力可能（recovery維持）',
      r.status === 'error' && tab.orchestrator.getSnapshot().passwordReset.mode === 'recovery')
    await tab.orchestrator.cancelPasswordReset()
  }
  {
    const env = freshEnv()
    const tab = makeTab({
      ...env,
      code: 'code-j',
      mockOptions: {
        signOutBehavior: async (attempt) =>
          attempt === 1 ? { error: { status: 500 } } : { error: null },
      },
    })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    const r = await tab.orchestrator.updatePassword('new-password-6', 'new-password-6')
    check('H 更新成功後のサインアウト失敗で再試行案内・更新は1回',
      r.status === 'signOutRetry' && tab.mock.count('updateUser') === 1 &&
        tab.orchestrator.getSnapshot().passwordReset.canRetrySignOut)
    const retry = await tab.orchestrator.retryPasswordResetSignOut()
    check('G/H サインアウト再試行でもscope:local・更新繰り返しなし',
      retry.status === 'completed' && tab.mock.count('updateUser') === 1 &&
        tab.mock.calls.filter((c) => c === 'signOut:local').length === 2 &&
        tab.storage.readMarker() === null)
  }

  // ---------- 新規-1: storageイベントで起動済みタブが抑止へ ----------
  {
    const env = freshEnv()
    env.shared.uid = UID_A
    const tab = makeTab(env)
    await tab.orchestrator.start()
    check('新規-1 前提: 起動済みでready相当', tab.orchestrator.getSnapshot().uid === UID_A)
    const syncBefore = tab.syncCount
    tab.storage.writeMarker(nowVal)
    tab.orchestrator.handleStorageEvent(BOOTSTRAP_SUPPRESSION_KEY)
    check('新規-1 マーカー検知で抑止表示へ切り替わる',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'suppressed')
    await tab.orchestrator.manualSync()
    await tab.orchestrator.handleSyncTrigger('visible')
    await tab.orchestrator.handleOnline()
    await tab.orchestrator.retrySync()
    check('新規-1 抑止中は新規同期・取得を開始しない', tab.syncCount === syncBefore)
    tab.storage.clearMarker()
    tab.orchestrator.handleStorageEvent(BOOTSTRAP_SUPPRESSION_KEY)
    check('新規-1 マーカー消去で抑止解除',
      tab.orchestrator.getSnapshot().passwordReset.mode === 'none')
  }

  // ---------- 新規-2: 起動時マーカー残留掃除 ----------
  {
    const env = freshEnv()
    const tab = makeTab(env)
    tab.storage.writeMarker(T0)
    await tab.orchestrator.start()
    check('新規-2 マーカーあり・セッションなしはロック保持中に消去しログイン画面へ',
      tab.storage.readMarker() === null &&
        tab.orchestrator.getSnapshot().phase === 'signedOut' &&
        tab.orchestrator.getSnapshot().passwordReset.mode === 'none')
  }
  {
    const env = freshEnv()
    env.shared.uid = UID_A
    const tab = makeTab(env)
    tab.storage.writeMarker(T0)
    await tab.orchestrator.start()
    check('新規-2 マーカーあり・セッションありは消さず抑止・bootstrapなし',
      tab.storage.readMarker() !== null &&
        tab.orchestrator.getSnapshot().passwordReset.mode === 'suppressed' &&
        tab.mock.count('profiles:') === 0)
    // 再読み込み相当: claimなしでは更新できず、明示的中断でのみ解消
    const r = await tab.orchestrator.updatePassword('new-password-7', 'new-password-7')
    check('E 再読み込み相当で更新を継続できない',
      r.status === 'busy' && tab.mock.count('updateUser') === 0)
    const interrupted = await tab.orchestrator.interruptPasswordReset()
    check('E 明示的中断でのみサインアウトとマーカー消去',
      interrupted.status === 'cancelled' && tab.storage.readMarker() === null &&
        tab.mock.calls.includes('signOut:local'))
  }
  {
    const env = freshEnv()
    const tab = makeTab({ ...env, lockManager: null })
    tab.storage.writeMarker(T0)
    await tab.orchestrator.start()
    check('新規-2 ロックなしではセッション確認済みでもマーカーを消さない',
      tab.storage.readMarker() !== null &&
        tab.orchestrator.getSnapshot().passwordReset.mode === 'suppressed')
  }
  {
    const env = freshEnv()
    const tab = makeTab({
      ...env,
      mockOptions: {
        getSessionBehavior: async () => ({ uid: null, error: { status: 503, name: 'AuthRetryableFetchError' } }),
      },
    })
    tab.storage.writeMarker(T0)
    await tab.orchestrator.start()
    check('新規-2 セッション存在確認なしにマーカーを消さない',
      tab.storage.readMarker() !== null)
  }
  {
    // マーカー単独では交換を許可しない
    const env = freshEnv()
    const tab = makeTab({ ...env, code: 'code-k' })
    tab.storage.writeMarker(T0)
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    check('E マーカー単独では交換を許可しない・フラグは消さない',
      tab.mock.count('exchangeCodeForSession') === 0 &&
        tab.storage.readRequest() !== null &&
        tab.orchestrator.getSnapshot().passwordReset.mode === 'suppressed')
  }
  {
    // 手続き中タブがロック保持中は中断が実行されない
    const env = freshEnv()
    const tab1 = makeTab({ ...env, code: 'code-p' })
    tab1.storage.writeRequest(T0)
    await tab1.orchestrator.start()
    const tab2 = makeTab(env)
    tab2.storage.writeMarker(T0)
    const r = await tab2.orchestrator.interruptPasswordReset()
    check('E 手続き中タブのロック保持中は中断が実行されない',
      r.status === 'busy' && tab2.mock.count('signOut') === 0 &&
        tab1.orchestrator.getSnapshot().passwordReset.mode === 'recovery')
    await tab1.orchestrator.cancelPasswordReset()
  }

  // ---------- R1新規-1: 同一タブの重複操作（signOut・中断） ----------
  {
    const env = freshEnv()
    const gate = deferred<{ error: null }>()
    const tab = makeTab({ ...env, mockOptions: { signOutBehavior: () => gate.promise } })
    await tab.orchestrator.start()
    await tab.orchestrator.signIn('a@example.com', 'password-1')
    const first = tab.orchestrator.signOut()
    await waitFor(() => tab.mock.count('signOut') === 1, 'signOut start')
    const second = tab.orchestrator.signOut()
    gate.resolve({ error: null })
    await Promise.all([first, second])
    await flush()
    check('R1新規-1 同一タブでsignOutを重ねてもdoSignOutは1回だけ',
      tab.mock.count('signOut') === 1 &&
        tab.orchestrator.getSnapshot().phase === 'signedOut')
  }
  {
    const env = freshEnv()
    env.shared.uid = UID_A
    const gate = deferred<{ error: null }>()
    const tab = makeTab({ ...env, mockOptions: { signOutBehavior: () => gate.promise } })
    tab.storage.writeMarker(T0)
    await tab.orchestrator.start()
    const first = tab.orchestrator.interruptPasswordReset()
    await waitFor(() => tab.mock.count('signOut') === 1, 'interrupt signOut start')
    const second = await tab.orchestrator.interruptPasswordReset()
    gate.resolve({ error: null })
    const firstResult = await first
    await flush()
    check('R1新規-1 同一タブで中断を重ねても2回目はbusyで遅延実行されない',
      second.status === 'busy' && firstResult.status === 'cancelled' &&
        tab.mock.count('signOut') === 1 && tab.storage.readMarker() === null)
  }

  // ---------- R1新規-2: セッション確認失敗で送信・交換へ進まない ----------
  {
    const env = freshEnv()
    const tab = makeTab({
      ...env,
      mockOptions: {
        getSessionBehavior: async (attempt, shared) =>
          attempt === 1
            ? { uid: shared.uid, error: null }
            : { uid: null, error: { status: 503, name: 'AuthRetryableFetchError' } },
      },
    })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    const r = await tab.orchestrator.requestPasswordReset('a@example.com')
    check('R1新規-2 送信経路でセッション確認失敗なら送信もフラグ変更もしない',
      r.status === 'error' && r.message === RESET_GENERIC_FAILURE_MESSAGE &&
        tab.mock.count('resetPasswordForEmail') === 0 &&
        tab.storage.readRequest()?.requestedAt === T0)
  }
  {
    const env = freshEnv()
    const tab = makeTab({
      ...env,
      code: 'code-s',
      mockOptions: {
        getSessionBehavior: async () => ({
          uid: null,
          error: { status: 503, name: 'AuthRetryableFetchError' },
        }),
      },
    })
    tab.storage.writeRequest(T0)
    await tab.orchestrator.start()
    check('R1新規-2 交換経路でセッション確認失敗なら交換もフラグ消費もしない',
      tab.mock.count('exchangeCodeForSession') === 0 &&
        tab.mock.count('signOut') === 0 &&
        tab.storage.readRequest()?.requestedAt === T0 &&
        tab.storage.readMarker() === null &&
        tab.orchestrator.getSnapshot().passwordReset.mode === 'notice' &&
        tab.orchestrator.getSnapshot().passwordReset.message ===
          RESET_GENERIC_FAILURE_MESSAGE)
  }

  // ---------- 分類G: ソース確認 ----------
  {
    const root = process.cwd()
    const srcDir = path.join(root, 'src')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const p = path.join(dir, entry)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(entry)) files.push(p)
      }
    }
    walk(srcDir)
    const allSource = files.map((f) => readFileSync(f, 'utf8')).join('\n')
    check('G signOut直接呼び出しは共通関数内のみ',
      (allSource.match(/\.auth\.signOut\s*\(/g) ?? []).length === 1)
    check('G scope省略・global・othersなし',
      allSource.includes("signOut({ scope: 'local' })") &&
        !/scope:\s*'(global|others)'/.test(allSource))
    check('G verifyOtpなし・exchangeは1か所',
      !/verifyOtp\s*!?\s*\(/.test(allSource) &&
        (allSource.match(/exchangeCodeForSession\s*!?\s*\(/g) ?? []).length === 1)
    const page = readFileSync(path.join(srcDir, 'auth', 'PasswordResetPage.tsx'), 'utf8')
    check('H 新パスワード画面はnew-password・入力クリア・直接APIなし',
      page.includes('autoComplete="new-password"') && page.includes("setPassword('')") &&
        page.includes("setConfirmation('')") && !page.includes('supabase.auth'))
    check('保存キー定数が公開されている',
      PASSWORD_RESET_REQUEST_KEY.length > 0 && BOOTSTRAP_SUPPRESSION_KEY.length > 0)
  }

  console.log(`e4-password-reset-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

void main()
