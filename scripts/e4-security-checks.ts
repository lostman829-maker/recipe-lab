// E4-7 セキュリティテスト整備（モック＋ビルド成果物検索、実環境接続なし）。
// 対象: SEC-E4-06（dist内の秘密文字列パターン検索）、
//       SEC-E4-07/08 のモック可能部分（エラー文言・console捕捉への
//       秘密情報／認証URL混入なし、レート制限時に無限リトライしない）、
//       AUTH-15 / UI-E4-12・16・18・20 のモック可能部分（URL除去後の
//       再読み込み相当の初期化、Authイベント重複時のbootstrap一回、
//       購読→getSession順序、hash内認証パラメータ除去）。
// いずれもID全体のPASSではなく部分確認であり、実画面・実ブラウザ・
// 実機での確認はE4-8へ残す。実環境部分（SEC-E4-01〜05等）もE4-8へ延期済み。
// SEC-E4-06 は dist が必要なため、先に npm run build を実行すること。
// 使い方: npm run build && node scripts/e4-security-checks.mjs
//         （npm run test:e4:security でも同じ）
//
// 注意: 実キー値はここに書かない。検索パターンは接頭辞＋十分な長さの
// キー材料を要求し、supabase-js 本体に含まれる接頭辞リテラル単体
// （キー判定コード中の文字列）を誤検出しない。anonキーは公開前提の
// ため対象外だが、JWTの role が service_role のものは検出する。

import 'fake-indexeddb/auto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  AuthOrchestrator,
  type OrchestratorClient,
} from '../src/auth/authOrchestrator'
import {
  classifiedAuthError,
  classifyAuthError,
  RATE_LIMIT_ERROR_MESSAGE,
  type AuthErrorKind,
} from '../src/auth/authState'
import { performSignIn, type SignInClient } from '../src/auth/signIn'
import {
  cleanUrlAuthParams,
  removeUrlAuthParams,
} from '../src/auth/urlAuthParams'
import { openUserDb, type RecipeDb } from '../src/data/db'
import { fixedMasters } from '../src/data/repository'
import { SessionManager } from '../src/data/session'
import { SyncController } from '../src/data/syncController'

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

// ダミーの秘密情報（実値ではない）。エラー文言へ漏れないことを確認する。
const DUMMY_PASSWORD = 'dummy-password-for-test'
const DUMMY_TOKEN = 'dummy-token-value-for-test'
const DUMMY_CODE = 'dummy-code-value-for-test'
const DUMMY_OTHER_UID = '99999999-9999-4999-8999-999999999999'
const DUMMY_AUTH_URL =
  `https://example.com/recipe-lab/?access_token=${DUMMY_TOKEN}` +
  `&code=${DUMMY_CODE}#refresh_token=${DUMMY_TOKEN}`
const UID_SELF = '11111111-1111-4111-8111-111111111111'

/** console出力を捕捉する（SEC-E4-07のモック部分）。check()は中で呼ばない。 */
async function captureConsole(run: () => Promise<void>): Promise<string> {
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const originals = methods.map((m) => console[m])
  const lines: string[] = []
  for (const m of methods) {
    console[m] = (...args: unknown[]) => {
      lines.push(args.map((a) => String(a)).join(' '))
    }
  }
  try {
    await run()
  } finally {
    methods.forEach((m, i) => {
      console[m] = originals[i]
    })
  }
  return lines.join('\n')
}

async function flush(times = 10) {
  for (let i = 0; i < times; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
  for (let i = 0; i < times; i++) await Promise.resolve()
}

/**
 * AuthOrchestratorのモック接続（実環境接続なし）。
 * bootstrap回数はprofiles取得回数とDBオープン回数、Dexie切替回数は
 * SessionManager世代（switchUserのたびに+1）で数える。
 */
function mockOrchestrator(sessionUid: string | null) {
  const calls: string[] = []
  let listener:
    | ((event: string, session: { user: { id: string; email: string } } | null) => void)
    | null = null
  let profileAttempts = 0
  let openDbAttempts = 0
  const client: OrchestratorClient = {
    auth: {
      async getSession() {
        calls.push('getSession')
        return {
          data: {
            session: sessionUid
              ? { user: { id: sessionUid, email: 'self@example.com' } }
              : null,
          },
          error: null,
        }
      },
      onAuthStateChange(callback) {
        calls.push('subscribe')
        listener = callback
        return {
          data: { subscription: { unsubscribe: () => calls.push('unsubscribe') } },
        }
      },
      async signInWithPassword() {
        calls.push('signInWithPassword')
        return { data: { user: null, session: null }, error: { code: 'invalid_credentials' } }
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
                  return { data: { id: uid, display_name: null }, error: null }
                },
              }
            },
          }
        },
      }
    },
  }
  const sessionManager = new SessionManager()
  const orchestrator = new AuthOrchestrator({
    client,
    sessionManager,
    isOnline: () => true,
    sleep: async () => {},
    fetchMastersFn: async () => fixedMasters(),
    syncRunner: async () => ({ upperRevision: 0, appliedChanges: 0, cursor: 0 }),
    writeTransport: {
      rpc: async () => null,
      directUpdate: async () => 0,
      directInsert: async () => null,
      directDelete: async () => 0,
    },
    openDb: async (session, uid): Promise<RecipeDb> => {
      calls.push(`openDb:${uid}`)
      openDbAttempts++
      return openUserDb(session, uid)
    },
  })
  return {
    orchestrator,
    sessionManager,
    calls,
    emit(event: string, uid: string | null) {
      listener?.(event, uid ? { user: { id: uid, email: 'self@example.com' } } : null)
    },
    get profileAttempts() {
      return profileAttempts
    },
    get openDbAttempts() {
      return openDbAttempts
    },
  }
}

function fakeWindow(href: string) {
  const replaced: string[] = []
  const win = {
    location: { href },
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, url: string) => {
        replaced.push(url)
      },
    },
  } as unknown as Window
  return { win, replaced }
}

function listFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...listFiles(full))
    else out.push(full)
  }
  return out
}

async function main() {
  // ---- SEC-E4-06: ビルド成果物（dist）に秘密文字列パターンが含まれない ----
  {
    const distDir = path.join(process.cwd(), 'dist')
    if (!existsSync(distDir)) {
      // 理由付きスキップにはしない。build未実行は失敗として明示する。
      check('SEC-E4-06 distが存在する（先にnpm run buildを実行すること）', false)
    } else {
      const files = listFiles(distDir)
      check('SEC-E4-06 distに検査対象ファイルがある', files.length > 0)
      const patterns: { name: string; regex: RegExp }[] = [
        // 管理用トークン（接頭辞＋キー材料。接頭辞リテラル単体は対象外）
        { name: 'sbp_管理トークン', regex: /sbp_[A-Za-z0-9]{16,}/ },
        { name: 'sb_secret_秘密キー', regex: /sb_secret_[A-Za-z0-9_-]{16,}/ },
        { name: 'service_role文字列', regex: /service_role/ },
        { name: 'SUPABASE_SERVICE_ROLE環境変数名', regex: /SUPABASE_SERVICE_ROLE/ },
        { name: '秘密鍵PEM', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
      ]
      const hits: string[] = []
      let jwtServiceRole = false
      for (const file of files) {
        const content = readFileSync(file, 'utf8')
        for (const { name, regex } of patterns) {
          if (regex.test(content)) {
            hits.push(`${path.relative(distDir, file)}: ${name}`)
          }
        }
        // JWT形式の文字列はペイロードの role を確認する（値は出力しない）。
        // anonキーは公開前提で許容し、service_role のみ検出する。
        for (const match of content.matchAll(
          /eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g,
        )) {
          try {
            const payload = JSON.parse(
              Buffer.from(match[1], 'base64url').toString('utf8'),
            ) as { role?: unknown }
            if (payload.role === 'service_role') jwtServiceRole = true
          } catch {
            // JWTとして解釈できない文字列は対象外
          }
        }
      }
      if (hits.length > 0) {
        console.error(`SEC-E4-06 検出: ${hits.join(', ')}`)
      }
      check('SEC-E4-06 distに秘密文字列パターンが含まれない', hits.length === 0)
      check('SEC-E4-06 distにservice_roleのJWTが含まれない', !jwtServiceRole)
    }
  }

  // ---- SEC-E4-07: エラー表示文言にトークン/パスワード/他ユーザーIDが含まれない ----
  {
    const allKinds: AuthErrorKind[] = [
      'ConfigurationError',
      'AuthInputError',
      'AuthCredentialError',
      'AuthRateLimitError',
      'SessionExpiredError',
      'SessionUnverified',
      'OfflineError',
      'ProfileBootstrapError',
      'MasterDataError',
      'SyncRpcError',
      'SyncApplyError',
      'SyncAbortedError',
      'SessionAbortedError',
      'IdempotencyConflictError',
      'PermissionError',
      'StorageError',
      'UnknownError',
    ]
    const secrets = [DUMMY_PASSWORD, DUMMY_TOKEN, DUMMY_OTHER_UID]
    check(
      'SEC-E4-07 全エラー分類の固定文言に秘密情報が含まれない',
      allKinds.every((kind) =>
        secrets.every((secret) => !classifiedAuthError(kind).message.includes(secret)),
      ),
    )
    // 生応答メッセージに秘密情報が混ざっていても、分類結果へは伝播しない
    const poisoned = classifyAuthError({
      code: 'invalid_credentials',
      message: `password=${DUMMY_PASSWORD} token=${DUMMY_TOKEN} uid=${DUMMY_OTHER_UID}`,
    })
    check(
      'SEC-E4-07 生応答の秘密情報が分類結果へ伝播しない',
      secrets.every((secret) => !poisoned.message.includes(secret)),
    )
    const poisonedUnknown = classifyAuthError(
      new Error(`boom ${DUMMY_PASSWORD} ${DUMMY_TOKEN} ${DUMMY_OTHER_UID}`),
    )
    check(
      'SEC-E4-07 未知エラーの生メッセージも表示文言へ伝播しない',
      secrets.every((secret) => !poisonedUnknown.message.includes(secret)),
    )
    // ログイン失敗時も、入力パスワードや他ユーザーIDが文言へ入らない
    const client: SignInClient = {
      auth: {
        async signInWithPassword() {
          return {
            data: { user: null, session: null },
            error: {
              code: 'invalid_credentials',
              message: `uid=${DUMMY_OTHER_UID} token=${DUMMY_TOKEN}`,
            },
          }
        },
      },
    }
    const result = await performSignIn(client, 'user@example.com', DUMMY_PASSWORD)
    check(
      'SEC-E4-07 ログイン失敗文言にパスワード/トークン/他ユーザーIDが含まれない',
      result.status === 'error' &&
        secrets.every((secret) => !result.error.message.includes(secret)),
    )
    // 同期失敗の表示状態にも生例外の秘密情報が入らない
    const controller = new SyncController({
      uid: 'self-uid',
      generation: 1,
      runCycle: async () => {
        throw new Error(`rpc failed token=${DUMMY_TOKEN} uid=${DUMMY_OTHER_UID}`)
      },
    })
    const state = await controller.requestSync('manual')
    check(
      'SEC-E4-07 同期失敗文言にトークン/他ユーザーIDが含まれない',
      state.status === 'failed' &&
        state.error !== null &&
        secrets.every((secret) => !state.error!.message.includes(secret)),
    )
    // console捕捉＋認証URL全体の非表示（モック部分。実画面・実ブラウザの
    // console確認はE4-8残し）。生エラー・URL除去の各経路で、ダミー秘密値・
    // 認証URL・URLパラメータ値がconsoleにも表示文言にも出ないことを見る。
    const urlSecrets = [...secrets, DUMMY_CODE, DUMMY_AUTH_URL]
    const surfaced: string[] = []
    const captured = await captureConsole(async () => {
      surfaced.push(
        classifyAuthError(new Error(`failed ${DUMMY_AUTH_URL} ${DUMMY_PASSWORD}`))
          .message,
      )
      const urlClient: SignInClient = {
        auth: {
          async signInWithPassword() {
            return {
              data: { user: null, session: null },
              error: { code: 'invalid_credentials', message: DUMMY_AUTH_URL },
            }
          },
        },
      }
      const loginResult = await performSignIn(
        urlClient,
        'user@example.com',
        DUMMY_PASSWORD,
      )
      if (loginResult.status === 'error') surfaced.push(loginResult.error.message)
      const urlController = new SyncController({
        uid: 'self-uid',
        generation: 1,
        runCycle: async () => {
          throw new Error(`rpc failed ${DUMMY_AUTH_URL}`)
        },
      })
      const syncState = await urlController.requestSync('manual')
      if (syncState.error) surfaced.push(syncState.error.message)
      const { win, replaced } = fakeWindow(DUMMY_AUTH_URL)
      removeUrlAuthParams(win)
      surfaced.push(...replaced)
    })
    check(
      'SEC-E4-07（モック部分）consoleへトークン/パスワード/認証URL/他ユーザーIDが出力されない',
      urlSecrets.every((secret) => !captured.includes(secret)),
    )
    check(
      'SEC-E4-07（モック部分）表示文言・除去後URLへ認証URL全体/パラメータ値が含まれない',
      surfaced.length > 0 &&
        urlSecrets.every((secret) =>
          surfaced.every((text) => !text.includes(secret)),
        ),
    )
  }

  // ---- SEC-E4-08: レート制限時は再試行案内のみで無限リトライしない ----
  {
    let calls = 0
    const client: SignInClient = {
      auth: {
        async signInWithPassword() {
          calls++
          return {
            data: { user: null, session: null },
            error: { code: 'over_request_rate_limit', status: 429, message: 'rate limited' },
          }
        },
      },
    }
    const result = await performSignIn(client, 'user@example.com', DUMMY_PASSWORD)
    check(
      'SEC-E4-08 レート制限は再試行案内の固定文言のみを返す',
      result.status === 'error' &&
        result.error.kind === 'AuthRateLimitError' &&
        result.error.message === RATE_LIMIT_ERROR_MESSAGE &&
        result.error.retryable === true,
    )
    check('SEC-E4-08 レート制限時に自動リトライしない（呼び出し1回のみ）', calls === 1)
    // 例外として投げられるレート制限でも同様に1回で終わる
    let throwCalls = 0
    const throwingClient: SignInClient = {
      auth: {
        async signInWithPassword() {
          throwCalls++
          throw { status: 429, message: `token=${DUMMY_TOKEN}` }
        },
      },
    }
    const thrown = await performSignIn(throwingClient, 'user@example.com', DUMMY_PASSWORD)
    check(
      'SEC-E4-08 例外形式のレート制限でも自動リトライせず案内のみ',
      throwCalls === 1 &&
        thrown.status === 'error' &&
        thrown.error.kind === 'AuthRateLimitError' &&
        !thrown.error.message.includes(DUMMY_TOKEN),
    )
    const signInSource = readFileSync(
      path.join(process.cwd(), 'src/auth/signIn.ts'),
      'utf8',
    )
    check(
      'SEC-E4-08 ログイン処理にタイマー再試行の仕掛けがない',
      !signInSource.includes('setTimeout') && !signInSource.includes('setInterval'),
    )
  }

  // ---- AUTH-15 / UI-E4-12・16・18・20: 起動順序とURL除去後の再利用 ----
  // いずれもモック部分の部分確認。実ブラウザでの再読み込み・実機表示は
  // E4-8残しとし、ID全体のPASSとは扱わない。
  {
    const mainSource = readFileSync(path.join(process.cwd(), 'src/main.tsx'), 'utf8')
    const removeIndex = mainSource.indexOf('removeUrlAuthParams()')
    const renderIndex = mainSource.indexOf('createRoot(')
    check(
      'UI-E4-18（モック部分）URL認証パラメータ除去はReact描画開始より前に実行される',
      removeIndex !== -1 && renderIndex !== -1 && removeIndex < renderIndex,
    )
    // 除去完了前に購読・getSession・bootstrapを開始しないことの直接検査:
    // main.tsx自体に購読/getSession/Orchestrator生成がなく、購読・初期化は
    // 描画後のAuthProvider（useEffect内orchestrator.start）でのみ始まる。
    const providerSource = readFileSync(
      path.join(process.cwd(), 'src/auth/AuthProvider.tsx'),
      'utf8',
    )
    check(
      'UI-E4-18（モック部分）main.tsxで購読/getSession/bootstrapを開始しない',
      !mainSource.includes('onAuthStateChange(') &&
        !mainSource.includes('.getSession(') &&
        !mainSource.includes('new AuthOrchestrator') &&
        !mainSource.includes('getSupabaseClient('),
    )
    check(
      'UI-E4-18（モック部分）購読・初期化開始は描画後のuseEffect内のみ',
      providerSource.indexOf('useEffect(') !== -1 &&
        providerSource.indexOf('orchestrator.start()') >
          providerSource.indexOf('useEffect('),
    )
    const urlSource = readFileSync(
      path.join(process.cwd(), 'src/auth/urlAuthParams.ts'),
      'utf8',
    )
    check(
      'AUTH-15（モック部分）URL認証パラメータの値を永続ストレージへ保存しない',
      !urlSource.includes('localStorage') && !urlSource.includes('sessionStorage'),
    )
    check(
      'AUTH-15（モック部分）URL認証パラメータの値をログへ出さない',
      !urlSource.includes('console.'),
    )
    // 除去後のURLを再び処理しても変化せず、除去済み値が復活しない（再利用安全）
    const once = cleanUrlAuthParams(
      `https://example.com/recipe-lab/?access_token=${DUMMY_TOKEN}&section=top#refresh_token=${DUMMY_TOKEN}`,
    )
    const twice = cleanUrlAuthParams(`https://example.com${once.url}`)
    check(
      'UI-E4-12（モック部分）URL除去は冪等で、除去後の再処理でも値が復活しない',
      once.changed &&
        !once.url.includes(DUMMY_TOKEN) &&
        !twice.changed &&
        !twice.hasAuthParams &&
        twice.url === once.url,
    )
    check(
      'UI-E4-12（モック部分）除去後も通常パラメータは保持される',
      once.url === '/recipe-lab/?section=top',
    )

    // UI-E4-20: hash内のaccess_token/refresh_token/code（単独・組合せ・
    // ルーター形式）を除去し、通常のアプリ用hashは保持する。
    const hashCases: { href: string; expected: string }[] = [
      {
        href: `https://example.com/recipe-lab/#access_token=${DUMMY_TOKEN}&section=top`,
        expected: '/recipe-lab/#section=top',
      },
      {
        href: `https://example.com/recipe-lab/#refresh_token=${DUMMY_TOKEN}&section=top`,
        expected: '/recipe-lab/#section=top',
      },
      {
        href: `https://example.com/recipe-lab/#code=${DUMMY_CODE}&section=top`,
        expected: '/recipe-lab/#section=top',
      },
      {
        href:
          `https://example.com/recipe-lab/#access_token=${DUMMY_TOKEN}` +
          `&refresh_token=${DUMMY_TOKEN}&code=${DUMMY_CODE}&section=top`,
        expected: '/recipe-lab/#section=top',
      },
      {
        href:
          `https://example.com/recipe-lab/#/recipes?access_token=${DUMMY_TOKEN}` +
          `&refresh_token=${DUMMY_TOKEN}&code=${DUMMY_CODE}&section=top`,
        expected: '/recipe-lab/#/recipes?section=top',
      },
    ]
    check(
      'UI-E4-20（モック部分）hash内access_token/refresh_token/codeを単独・組合せ・ルーター形式で除去し通常hashを保持する',
      hashCases.every(({ href, expected }) => {
        const cleaned = cleanUrlAuthParams(href)
        return (
          cleaned.hasAuthParams &&
          cleaned.url === expected &&
          !cleaned.url.includes(DUMMY_TOKEN) &&
          !cleaned.url.includes(DUMMY_CODE)
        )
      }),
    )
    const normalHash = cleanUrlAuthParams(
      'https://example.com/recipe-lab/#/recipes?section=top',
    )
    check(
      'UI-E4-20（モック部分）通常のアプリ用hashは変更せず保持する',
      !normalHash.changed &&
        !normalHash.hasAuthParams &&
        normalHash.url === '/recipe-lab/#/recipes?section=top',
    )

    // AUTH-15/UI-E4-12/16（モック部分）: 除去後URLでの再読み込み相当。
    // 既存セッションなしではURL経由で認証されずログイン画面相当
    // （signedOut）になり、DBは開かれない。購読→getSessionの順序も見る。
    {
      const { win, replaced } = fakeWindow(DUMMY_AUTH_URL)
      const removed = removeUrlAuthParams(win)
      const mock = mockOrchestrator(null)
      const callsBeforeStart = mock.calls.length
      await mock.orchestrator.start()
      const snap = mock.orchestrator.getSnapshot()
      check(
        'AUTH-15（モック部分）除去後URLの再読み込み相当・セッションなしでは認証されずsignedOutになる',
        removed.hasAuthParams &&
          replaced.length === 1 &&
          !replaced[0].includes(DUMMY_TOKEN) &&
          snap.phase === 'signedOut' &&
          snap.uid === null &&
          snap.userData === null,
      )
      check(
        'AUTH-15/UI-E4-12（モック部分）セッションなしではbootstrap・DBオープン・ログイン試行をしない',
        mock.profileAttempts === 0 &&
          mock.openDbAttempts === 0 &&
          !mock.calls.includes('signInWithPassword'),
      )
      check(
        'UI-E4-16/18（モック部分）URL除去の時点では購読/getSession未開始で、開始後は購読→getSessionの順',
        callsBeforeStart === 0 &&
          mock.calls.indexOf('subscribe') !== -1 &&
          mock.calls.indexOf('subscribe') < mock.calls.indexOf('getSession'),
      )
    }

    // AUTH-15/UI-E4-12/16（モック部分）: 既存セッションありでは通常復元し、
    // INITIAL_SESSION/SIGNED_IN/getSession結果が重複・再入しても
    // bootstrap（profiles取得・DBオープン）とDexie切替（世代）は一回だけ。
    {
      const { win } = fakeWindow(DUMMY_AUTH_URL)
      removeUrlAuthParams(win)
      const mock = mockOrchestrator(UID_SELF)
      const startPromise = mock.orchestrator.start()
      // getSession完了前にAuthイベントが重複して届く競合を再現する。
      mock.emit('INITIAL_SESSION', UID_SELF)
      mock.emit('SIGNED_IN', UID_SELF)
      await startPromise
      await flush()
      // 初期化完了後の重複イベントでも再初期化しない。
      mock.emit('INITIAL_SESSION', UID_SELF)
      mock.emit('SIGNED_IN', UID_SELF)
      mock.emit('TOKEN_REFRESHED', UID_SELF)
      await flush()
      const snap = mock.orchestrator.getSnapshot()
      check(
        'AUTH-15（モック部分）除去後URLの再読み込み相当・既存セッションありでは通常復元する',
        snap.phase === 'ready' &&
          snap.uid === UID_SELF &&
          snap.userData?.profileVerified === true,
      )
      check(
        'UI-E4-12/16（モック部分）Authイベント重複・再入でもbootstrapは一回だけ（profiles/DBオープン各1回）',
        mock.profileAttempts === 1 && mock.openDbAttempts === 1,
      )
      check(
        'UI-E4-12（モック部分）Authイベント重複でもDexie切替は一回だけ（世代1）',
        mock.sessionManager.generation === 1 &&
          mock.sessionManager.connectedUid === UID_SELF,
      )
      check(
        'UI-E4-16（モック部分）購読開始後にgetSessionが呼ばれ並行開始しない',
        mock.calls.indexOf('subscribe') !== -1 &&
          mock.calls.indexOf('subscribe') < mock.calls.indexOf('getSession') &&
          mock.calls.filter((c) => c === 'getSession').length === 1,
      )
      await mock.orchestrator.signOut()
    }
  }

  console.log(`e4-security-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
