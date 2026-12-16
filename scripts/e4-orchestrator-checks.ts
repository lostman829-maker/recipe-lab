// E4-3 AuthOrchestrator・初期化シーケンスの検証（モック中心、実環境接続なし）。
// 対象: AUTH-08〜15・18、BOOT-01〜06 のモック／実Dexie部分。
// 実環境ログイン・実機確認はE4-8へ延期済み（2026-12-17ユーザー承認A）。
// 使い方: node scripts/e4-orchestrator-checks.mjs

import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  AuthOrchestrator,
  type OrchestratorClient,
} from '../src/auth/authOrchestrator'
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

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

async function flush(times = 10) {
  for (let i = 0; i < times; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
  for (let i = 0; i < times; i++) await Promise.resolve()
}

interface MockOptions {
  sessionUid?: string | null
  getSessionError?: unknown
  getSessionBehavior?: (
    attempt: number,
  ) => Promise<{
    data: { session: { user: { id: string; email: string } } | null }
    error: unknown
  }>
  profileBehavior?: (
    uid: string,
    attempt: number,
  ) => Promise<{ data: { id: string; display_name: string | null } | null; error: unknown }>
  signInUid?: string | null
}

function mockClient(options: MockOptions = {}) {
  const calls: string[] = []
  let listener: ((event: string, session: unknown) => void) | null = null
  let profileAttempts = 0
  let getSessionAttempts = 0
  const client: OrchestratorClient = {
    auth: {
      async getSession() {
        calls.push('getSession')
        getSessionAttempts++
        if (options.getSessionBehavior) {
          return options.getSessionBehavior(getSessionAttempts)
        }
        if (options.getSessionError) {
          return { data: { session: null }, error: options.getSessionError }
        }
        const uid = options.sessionUid ?? null
        return {
          data: { session: uid ? { user: { id: uid, email: 'a@example.com' } } : null },
          error: null,
        }
      },
      onAuthStateChange(callback) {
        calls.push('subscribe')
        listener = callback as (event: string, session: unknown) => void
        return { data: { subscription: { unsubscribe: () => calls.push('unsubscribe') } } }
      },
      async signInWithPassword() {
        calls.push('signInWithPassword')
        const uid = options.signInUid ?? null
        return {
          data: { user: uid ? { id: uid } : null, session: uid ? {} : null },
          error: uid ? null : { code: 'invalid_credentials', status: 400 },
        }
      },
      async signOut(opts) {
        calls.push(`signOut:${opts.scope}`)
        return { error: null }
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
                  profileAttempts++
                  if (options.profileBehavior) {
                    return options.profileBehavior(uid, profileAttempts)
                  }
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
      listener?.(event, uid ? { user: { id: uid, email: 'a@example.com' } } : null)
    },
    get profileAttempts() {
      return profileAttempts
    },
    get getSessionAttempts() {
      return getSessionAttempts
    },
  }
}

function stubDb(uid: string, onClose?: () => void): RecipeDb {
  return {
    uid,
    close: () => onClose?.(),
  } as unknown as RecipeDb
}

function makeOrchestrator(
  mock: ReturnType<typeof mockClient>,
  extra: {
    online?: () => boolean
    openDb?: (session: SessionManager, uid: string) => Promise<RecipeDb>
    sessionManager?: SessionManager
    delays?: number[]
  } = {},
) {
  const sessionManager = extra.sessionManager ?? new SessionManager()
  const opened: string[] = []
  const closed: string[] = []
  const orchestrator = new AuthOrchestrator({
    client: mock.client,
    sessionManager,
    isOnline: extra.online ?? (() => true),
    sleep: async (ms) => {
      extra.delays?.push(ms)
    },
    openDb:
      extra.openDb ??
      (async (session, uid) => {
        mock.calls.push(`openDb:${uid}`)
        opened.push(uid)
        const db = stubDb(uid, () => closed.push(uid))
        await session.registerDbConnection(uid, async () => {
          closed.push(uid)
        })
        return db
      }),
  })
  return { orchestrator, sessionManager, opened, closed }
}

async function main() {
  // 起動順序とセッションなし
  {
    const mock = mockClient({ sessionUid: null })
    const { orchestrator, opened } = makeOrchestrator(mock)
    await orchestrator.start()
    check('購読→getSessionの順序（並行開始しない）',
      mock.calls.indexOf('subscribe') < mock.calls.indexOf('getSession'))
    check('セッションなしはsignedOut・DBを開かない',
      orchestrator.getSnapshot().phase === 'signedOut' && opened.length === 0)
  }

  // セッション復元（AUTH-08モック部分、BOOT-01）
  {
    const mock = mockClient({ sessionUid: UID_A })
    const { orchestrator } = makeOrchestrator(mock)
    await orchestrator.start()
    const snap = orchestrator.getSnapshot()
    check('AUTH-08 セッション復元で初期化完了（readyStale・検証済み）',
      snap.phase === 'readyStale' && snap.uid === UID_A &&
        snap.userData?.profileVerified === true && snap.userData?.readOnly === false)
    check('BOOT-01 profiles確認後にだけDBが開く',
      mock.calls.indexOf(`profiles:${UID_A}`) < mock.calls.indexOf(`openDb:${UID_A}`))
    // StrictMode二重start・stop/startで再初期化しない
    await orchestrator.start()
    orchestrator.stop()
    await orchestrator.start()
    check('StrictMode二重Effect・再マウントで多重初期化しない',
      mock.profileAttempts === 1)
    // TOKEN_REFRESHED同一uid（AUTH-09）
    mock.emit('TOKEN_REFRESHED', UID_A)
    await flush()
    check('AUTH-09 トークン更新で再初期化しない', mock.profileAttempts === 1)
    // USER_UPDATEDはプロフィール再取得のみ
    mock.emit('USER_UPDATED', UID_A)
    await flush()
    check('USER_UPDATEDはプロフィール再取得のみ', mock.profileAttempts === 2)
    // ログアウト（AUTH-11）とSIGNED_OUT重複
    await orchestrator.signOut()
    mock.emit('SIGNED_OUT', null)
    await flush()
    check('AUTH-11 ログアウトはscope:local・signedOut・userData破棄',
      mock.calls.includes('signOut:local') &&
        orchestrator.getSnapshot().phase === 'signedOut' &&
        orchestrator.getSnapshot().userData === null)
    // 再ログイン（AUTH-12モック部分）
    mock.emit('SIGNED_IN', UID_A)
    await flush()
    check('AUTH-12 再ログインで再初期化',
      orchestrator.getSnapshot().uid === UID_A &&
        orchestrator.getSnapshot().userData?.profileVerified === true)
  }

  // イベント重複（AUTH-14）
  {
    const mock = mockClient({ sessionUid: UID_A })
    const { orchestrator, opened } = makeOrchestrator(mock)
    const startPromise = orchestrator.start()
    mock.emit('INITIAL_SESSION', UID_A)
    mock.emit('SIGNED_IN', UID_A)
    await startPromise
    await flush()
    check('AUTH-14 INITIAL_SESSION/getSession/SIGNED_IN重複でも初期化は一度',
      mock.profileAttempts === 1 && opened.length === 1)
  }

  // ログイン成功とSIGNED_IN重複、失敗時の汎用エラー
  {
    const mock = mockClient({ sessionUid: null, signInUid: UID_A })
    const { orchestrator, opened } = makeOrchestrator(mock)
    await orchestrator.start()
    const signInPromise = orchestrator.signIn(' a@example.com ', 'pw')
    mock.emit('SIGNED_IN', UID_A)
    const result = await signInPromise
    await flush()
    check('ログイン成功＋SIGNED_IN重複でも初期化は一度',
      result.status === 'success' && opened.length === 1 &&
        orchestrator.getSnapshot().uid === UID_A)
  }
  {
    const mock = mockClient({ sessionUid: null, signInUid: null })
    const { orchestrator } = makeOrchestrator(mock)
    await orchestrator.start()
    const result = await orchestrator.signIn('a@example.com', 'wrong')
    check('ログイン失敗は汎用エラーでsignedOut',
      result.status === 'error' &&
        orchestrator.getSnapshot().phase === 'signedOut' &&
        orchestrator.getSnapshot().error?.kind === 'AuthCredentialError')
  }

  // リフレッシュトークン無効（AUTH-10）
  {
    const mock = mockClient({
      getSessionError: { code: 'refresh_token_not_found', status: 400 },
    })
    const { orchestrator, opened } = makeOrchestrator(mock)
    await orchestrator.start()
    check('AUTH-10 リフレッシュ無効はsignedOut・DBを開かない',
      orchestrator.getSnapshot().phase === 'signedOut' && opened.length === 0)
  }

  // getSession自体の通信失敗（uid未確定）→再試行ボタンで復旧（R1指摘1）
  {
    const offlineError = { name: 'AuthRetryableFetchError', status: 0 }
    const mock = mockClient({
      getSessionBehavior: async (attempt) =>
        attempt === 1
          ? { data: { session: null }, error: offlineError }
          : {
              data: { session: { user: { id: UID_A, email: 'a@example.com' } } },
              error: null,
            },
    })
    const { orchestrator, opened } = makeOrchestrator(mock)
    await orchestrator.start()
    check('getSession通信失敗はuid未確定のsessionUnverified・DBを開かない',
      orchestrator.getSnapshot().phase === 'sessionUnverified' &&
        orchestrator.getSnapshot().uid === null && opened.length === 0)
    await orchestrator.retryBootstrap()
    check('uid未確定でも再試行でgetSession再実行→通常bootstrapへ接続',
      mock.getSessionAttempts === 2 &&
        orchestrator.getSnapshot().phase === 'readyStale' &&
        orchestrator.getSnapshot().uid === UID_A &&
        orchestrator.getSnapshot().userData?.profileVerified === true)
  }

  // getSession通信失敗→オンライン復帰で復旧、多重実行防止（R1指摘1）
  {
    const gate = deferred<{
      data: { session: { user: { id: string; email: string } } }
      error: null
    }>()
    const mock = mockClient({
      getSessionBehavior: async (attempt) => {
        if (attempt === 1) {
          return {
            data: { session: null },
            error: { name: 'AuthRetryableFetchError', status: 0 },
          }
        }
        return gate.promise
      },
    })
    const { orchestrator } = makeOrchestrator(mock)
    await orchestrator.start()
    const onlinePromise = orchestrator.handleOnline()
    const retryPromise = orchestrator.retryBootstrap()
    const onlineAgainPromise = orchestrator.handleOnline()
    await flush()
    check('オンライン復帰と再試行の同時実行でもgetSession再実行は一度',
      mock.getSessionAttempts === 2)
    gate.resolve({
      data: { session: { user: { id: UID_A, email: 'a@example.com' } } },
      error: null,
    })
    await Promise.all([onlinePromise, retryPromise, onlineAgainPromise])
    check('オンライン復帰でuid確定し通常bootstrapへ接続',
      orchestrator.getSnapshot().phase === 'readyStale' &&
        orchestrator.getSnapshot().uid === UID_A &&
        orchestrator.getSnapshot().userData?.profileVerified === true)
  }

  // getSession再実行も失敗→状態維持→次回成功／セッションなし確定
  {
    const mock = mockClient({
      getSessionBehavior: async (attempt) =>
        attempt < 3
          ? {
              data: { session: null },
              error: { name: 'AuthRetryableFetchError', status: 0 },
            }
          : { data: { session: null }, error: null },
    })
    const { orchestrator, opened } = makeOrchestrator(mock)
    await orchestrator.start()
    await orchestrator.retryBootstrap()
    check('getSession再実行失敗でもsessionUnverifiedを維持し再試行可能',
      orchestrator.getSnapshot().phase === 'sessionUnverified' &&
        orchestrator.getSnapshot().error?.kind === 'OfflineError' &&
        mock.getSessionAttempts === 2)
    await orchestrator.handleOnline()
    check('getSession再実行でセッションなし確定ならsignedOut・DBを開かない',
      orchestrator.getSnapshot().phase === 'signedOut' &&
        orchestrator.getSnapshot().uid === null && opened.length === 0)
  }

  // getSession 5xx失敗（uid未確定・bootstrapError）→オンライン復帰で
  // 再実行：失敗時は状態維持、成功時は通常bootstrap、多重実行防止
  // （R2継続指摘1）
  {
    const gate = deferred<{
      data: { session: { user: { id: string; email: string } } }
      error: null
    }>()
    const serverError = { name: 'AuthRetryableFetchError', status: 503 }
    const mock = mockClient({
      getSessionBehavior: async (attempt) => {
        if (attempt <= 2) {
          return { data: { session: null }, error: serverError }
        }
        return gate.promise
      },
    })
    const { orchestrator, opened } = makeOrchestrator(mock)
    await orchestrator.start()
    check('getSession 5xx失敗はuid未確定のbootstrapError・DBを開かない',
      orchestrator.getSnapshot().phase === 'bootstrapError' &&
        orchestrator.getSnapshot().uid === null && opened.length === 0)
    await orchestrator.handleOnline()
    check('uid未確定bootstrapErrorでもオンライン復帰でgetSession再実行・失敗時は状態維持',
      mock.getSessionAttempts === 2 &&
        orchestrator.getSnapshot().phase === 'bootstrapError' &&
        orchestrator.getSnapshot().uid === null && opened.length === 0)
    const onlinePromise = orchestrator.handleOnline()
    const retryPromise = orchestrator.retryBootstrap()
    const onlineAgainPromise = orchestrator.handleOnline()
    await flush()
    check('uid未確定bootstrapErrorのオンライン復帰・再試行同時実行でも再実行は一度',
      mock.getSessionAttempts === 3)
    gate.resolve({
      data: { session: { user: { id: UID_A, email: 'a@example.com' } } },
      error: null,
    })
    await Promise.all([onlinePromise, retryPromise, onlineAgainPromise])
    check('uid未確定bootstrapErrorのオンライン復帰成功で通常bootstrapへ接続',
      orchestrator.getSnapshot().phase === 'readyStale' &&
        orchestrator.getSnapshot().uid === UID_A &&
        orchestrator.getSnapshot().userData?.profileVerified === true)
  }

  // A→B切替（AUTH-13）
  {
    const mock = mockClient({ sessionUid: UID_A })
    const { orchestrator, closed } = makeOrchestrator(mock)
    await orchestrator.start()
    mock.emit('SIGNED_IN', UID_B)
    await flush()
    const snap = orchestrator.getSnapshot()
    check('AUTH-13 A→B切替でA接続クローズ・Bだけ初期化',
      snap.uid === UID_B && snap.userData?.uid === UID_B && closed.includes(UID_A))
  }

  // profiles行なし（BOOT-02、AUTH-18）
  {
    const delays: number[] = []
    const mock = mockClient({
      sessionUid: UID_A,
      profileBehavior: async () => ({ data: null, error: null }),
    })
    const { orchestrator, opened } = makeOrchestrator(mock, { delays })
    await orchestrator.start()
    check('BOOT-02/AUTH-18 profilesなしは再試行4回でbootstrapError・DBを開かない',
      orchestrator.getSnapshot().phase === 'bootstrapError' &&
        mock.profileAttempts === 4 && opened.length === 0)
    check('AUTH-18 再試行間隔1秒→2秒→4秒',
      JSON.stringify(delays) === JSON.stringify([1000, 2000, 4000]))
  }

  // profiles通信失敗→再試行成功（BOOT-03）、401は再試行なし
  {
    const mock = mockClient({
      sessionUid: UID_A,
      profileBehavior: async (uid, attempt) =>
        attempt < 3
          ? { data: null, error: { status: 503 } }
          : { data: { id: uid, display_name: 'テスト' }, error: null },
    })
    const { orchestrator } = makeOrchestrator(mock)
    await orchestrator.start()
    check('BOOT-03 profiles 5xxは再試行して成功',
      orchestrator.getSnapshot().userData?.profile?.displayName === 'テスト' &&
        mock.profileAttempts === 3)
  }
  {
    const mock = mockClient({
      sessionUid: UID_A,
      profileBehavior: async () => ({ data: null, error: { status: 401 } }),
    })
    const { orchestrator, opened } = makeOrchestrator(mock)
    await orchestrator.start()
    check('profiles 401は再試行せずセッション喪失としてsignedOut',
      orchestrator.getSnapshot().phase === 'signedOut' &&
        mock.profileAttempts === 1 && opened.length === 0)
  }

  // profiles 403は再試行なし・PermissionError保持・DB未オープン（R1指摘3）
  {
    const mock = mockClient({
      sessionUid: UID_A,
      profileBehavior: async () => ({ data: null, error: { status: 403 } }),
    })
    const { orchestrator, opened } = makeOrchestrator(mock)
    await orchestrator.start()
    check('profiles 403は再試行せずPermissionError保持でsignedOut・DBを開かない',
      orchestrator.getSnapshot().phase === 'signedOut' &&
        orchestrator.getSnapshot().error?.kind === 'PermissionError' &&
        mock.profileAttempts === 1 && opened.length === 0)
  }

  // fatalDataErrorからログアウトできる（R1指摘2）
  {
    const mock = mockClient({ sessionUid: UID_A })
    const { orchestrator } = makeOrchestrator(mock, {
      openDb: async () => {
        throw { name: 'VersionError' }
      },
    })
    await orchestrator.start()
    check('DBオープン失敗（VersionError）はfatalDataError',
      orchestrator.getSnapshot().phase === 'fatalDataError')
    await orchestrator.signOut()
    check('fatalDataError画面のログアウト導線でsignedOutへ',
      orchestrator.getSnapshot().phase === 'signedOut' &&
        mock.calls.includes('signOut:local'))
  }

  // Aのprofiles取得中にBへ切替（BOOT-04）
  {
    const gate = deferred<{ data: { id: string; display_name: null }; error: null }>()
    const mock = mockClient({
      sessionUid: UID_A,
      profileBehavior: async (uid) => {
        if (uid === UID_A) return gate.promise
        return { data: { id: uid, display_name: null }, error: null }
      },
    })
    const { orchestrator, opened } = makeOrchestrator(mock)
    const startPromise = orchestrator.start()
    await flush()
    mock.emit('SIGNED_IN', UID_B)
    await flush()
    gate.resolve({ data: { id: UID_A, display_name: null }, error: null })
    await startPromise
    await flush()
    check('BOOT-04 A取得中のB切替でAのDBは開かずBだけ初期化',
      orchestrator.getSnapshot().uid === UID_B && !opened.includes(UID_A))
  }

  // AのDBオープン中にログアウト（BOOT-05）
  {
    const gate = deferred<void>()
    const closed: string[] = []
    const mock = mockClient({ sessionUid: UID_A })
    const { orchestrator, sessionManager } = makeOrchestrator(mock, {
      openDb: async (session, uid) => {
        await gate.promise
        const db = stubDb(uid)
        await session.registerDbConnection(uid, async () => {
          closed.push(uid)
        })
        return db
      },
    })
    const startPromise = orchestrator.start()
    await flush()
    const signOutPromise = orchestrator.signOut()
    gate.resolve()
    await Promise.all([startPromise, signOutPromise])
    await flush()
    check('BOOT-05 DBオープン中のログアウトで接続は登録されずsignedOut',
      orchestrator.getSnapshot().phase === 'signedOut' &&
        sessionManager.connectedUid === null && closed.includes(UID_A))
  }

  // AのDBオープン中にBを登録（BOOT-06）
  {
    const gate = deferred<void>()
    const closed: string[] = []
    const mock = mockClient({ sessionUid: UID_A })
    const { orchestrator, sessionManager } = makeOrchestrator(mock, {
      openDb: async (session, uid) => {
        if (uid === UID_A) await gate.promise
        const db = stubDb(uid)
        await session.registerDbConnection(uid, async () => {
          closed.push(uid)
        })
        return db
      },
    })
    const startPromise = orchestrator.start()
    await flush()
    mock.emit('SIGNED_IN', UID_B)
    await flush()
    gate.resolve()
    await startPromise
    await flush()
    check('BOOT-06 Aオープン中のB登録でB接続維持・Aは登録されない',
      orchestrator.getSnapshot().uid === UID_B &&
        sessionManager.connectedUid === UID_B && closed.includes(UID_A))
  }

  // オフライン起動→読み取り専用→オンライン復帰で確認
  {
    let online = false
    const mock = mockClient({ sessionUid: UID_A })
    const { orchestrator, opened } = makeOrchestrator(mock, { online: () => online })
    await orchestrator.start()
    const snap1 = orchestrator.getSnapshot()
    check('オフライン起動はprofiles未確認・読み取り専用でDBを開く',
      snap1.userData?.readOnly === true &&
        snap1.userData?.profileVerified === false && mock.profileAttempts === 0)
    online = true
    await orchestrator.handleOnline()
    const snap2 = orchestrator.getSnapshot()
    check('オンライン復帰でprofiles確認し通常状態へ・DB再オープンなし',
      snap2.userData?.profileVerified === true &&
        snap2.userData?.readOnly === false && opened.length === 1)
  }

  // 未認証オフラインではログイン不可、PASSWORD_RECOVERYは初期化しない
  {
    const mock = mockClient({ sessionUid: null, signInUid: UID_A })
    const { orchestrator } = makeOrchestrator(mock, { online: () => false })
    await orchestrator.start()
    const result = await orchestrator.signIn('a@example.com', 'pw')
    check('未認証オフラインのログインはOfflineErrorでAPIを呼ばない',
      result.status === 'error' && result.error.kind === 'OfflineError' &&
        !mock.calls.includes('signInWithPassword'))
    mock.emit('PASSWORD_RECOVERY', UID_A)
    await flush()
    check('PASSWORD_RECOVERYでは初期化しない',
      orchestrator.getSnapshot().phase === 'signedOut' &&
        orchestrator.getSnapshot().userData === null)
  }

  // bootstrapErrorからの手動再試行
  {
    let fail = true
    const mock = mockClient({
      sessionUid: UID_A,
      profileBehavior: async (uid) =>
        fail
          ? { data: null, error: { status: 400 } }
          : { data: { id: uid, display_name: null }, error: null },
    })
    const { orchestrator } = makeOrchestrator(mock)
    await orchestrator.start()
    check('profiles 400は再試行せずbootstrapError',
      orchestrator.getSnapshot().phase === 'bootstrapError' && mock.profileAttempts === 1)
    fail = false
    await orchestrator.retryBootstrap()
    check('bootstrapErrorから手動再試行で初期化完了',
      orchestrator.getSnapshot().userData?.profileVerified === true)
  }

  // 実Dexieでの接続・ログアウトクローズ
  {
    const mock = mockClient({ sessionUid: UID_A })
    const orchestrator = new AuthOrchestrator({
      client: mock.client,
      isOnline: () => true,
      sleep: async () => {},
    })
    await orchestrator.start()
    const db = orchestrator.getSnapshot().userData?.db
    check('実Dexie接続が開く', !!db && db.isOpen())
    await orchestrator.signOut()
    check('ログアウトで実Dexie接続が閉じる（DB自体は残す）', !!db && !db.isOpen())
  }

  // ソース確認
  {
    const root = process.cwd()
    const app = readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8')
    check('認証済みツリーはkey={uid}で再マウント', app.includes('key={uid}'))
    check('モックStoreProviderを本番経路で使わない', !app.includes('StoreProvider'))
    const orch = readFileSync(
      path.join(root, 'src', 'auth', 'authOrchestrator.ts'),
      'utf8',
    )
    check("ログアウトはscope:'local'", orch.includes("scope: 'local'"))
    check('deleteLocalDataを呼ばない（ログアウトでDBを消さない）',
      !orch.includes('deleteLocalData'))
  }

  console.log(`e4-orchestrator-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

void main()
