// E4-1 認証基盤の単体検証（モックのみ、実環境接続なし）。
// 対象: 認証状態機械、エラー分類・表示文言変換、Supabase設定解決、
// 認証オプション固定、テスト用クライアント生成口（AUTH-16 の単体部分）。
// 使い方: node scripts/e4-auth-checks.mjs

import {
  AUTH_PHASES,
  AUTH_PHASE_TRANSITIONS,
  classifiedAuthError,
  canTransitionAuthPhase,
  classifyAuthError,
  GENERIC_CREDENTIAL_ERROR_MESSAGE,
  RATE_LIMIT_ERROR_MESSAGE,
  CONFIG_ERROR_MESSAGE,
  type AuthPhase,
} from '../src/auth/authState'
import {
  AUTH_STORAGE_KEY,
  SUPABASE_AUTH_OPTIONS,
  resolveSupabaseConfig,
  createSupabaseClientFromConfig,
} from '../src/data/supabase'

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

// --- 設定解決（AUTH-16 単体部分） ---
check('両方未設定は configError', resolveSupabaseConfig({}).status === 'configError')
check(
  'URLのみは configError で不足を列挙',
  (() => {
    const r = resolveSupabaseConfig({ VITE_SUPABASE_URL: 'https://example.supabase.co' })
    return r.status === 'configError' && r.missing.includes('VITE_SUPABASE_ANON_KEY')
  })(),
)
check(
  '空白のみは未設定扱い',
  resolveSupabaseConfig({ VITE_SUPABASE_URL: '  ', VITE_SUPABASE_ANON_KEY: '\t' }).status ===
    'configError',
)
check(
  '両方あれば ready で前後空白を除去',
  (() => {
    const r = resolveSupabaseConfig({
      VITE_SUPABASE_URL: ' https://example.supabase.co ',
      VITE_SUPABASE_ANON_KEY: ' anon-key ',
    })
    return r.status === 'ready' && r.config.url === 'https://example.supabase.co' && r.config.anonKey === 'anon-key'
  })(),
)

// --- 認証オプション固定（詳細設計 v1.5.1 第3.4節） ---
check('persistSession true', SUPABASE_AUTH_OPTIONS.persistSession === true)
check('autoRefreshToken true', SUPABASE_AUTH_OPTIONS.autoRefreshToken === true)
check('detectSessionInUrl false', SUPABASE_AUTH_OPTIONS.detectSessionInUrl === false)
check("flowType 'pkce'", SUPABASE_AUTH_OPTIONS.flowType === 'pkce')
check('storageKey 専用キー', AUTH_STORAGE_KEY === 'recipe-lab-auth-v1' && SUPABASE_AUTH_OPTIONS.storageKey === AUTH_STORAGE_KEY)

// --- テスト用クライアント生成口（モック注入、キャッシュ非依存） ---
{
  const calls: unknown[] = []
  const mock = { mock: true }
  const client = createSupabaseClientFromConfig(
    { url: 'https://example.supabase.co', anonKey: 'anon-key' },
    ((url: string, key: string, options: unknown) => {
      calls.push([url, key, options])
      return mock
    }) as never,
  )
  check('注入した生成関数が使われる', client === (mock as never) && calls.length === 1)
  const opts = (calls[0] as [string, string, { auth: typeof SUPABASE_AUTH_OPTIONS }])[2]
  check('生成時に固定オプションが渡る', opts.auth === SUPABASE_AUTH_OPTIONS)
}

// --- 認証状態機械（詳細設計 v1.5.1 第4.3節の13状態） ---
// 第4.3節は状態一覧のみで遷移表を規定していない。遷移は第4.4節・
// 第4.4.1節・第4.5節・第4.6節から導出した実装定義であり、ここでは
// 期待遷移表をテスト側に独立に書き、13×13=169通り全てを機械照合
// する。実装側の表だけを変えると不一致で検出される。
const EXPECTED_TRANSITIONS: Record<AuthPhase, readonly AuthPhase[]> = {
  booting: ['configError', 'signedOut', 'restoringSession', 'sessionUnverified', 'bootstrapError'],
  configError: ['booting'],
  signedOut: ['authenticating', 'restoringSession', 'configError'],
  authenticating: ['signedOut', 'restoringSession', 'sessionUnverified', 'bootstrapError'],
  restoringSession: ['openingDatabase', 'signedOut', 'sessionUnverified', 'bootstrapError', 'signingOut'],
  openingDatabase: ['initialSyncing', 'readyStale', 'signedOut', 'bootstrapError', 'fatalDataError', 'signingOut'],
  initialSyncing: ['ready', 'readyStale', 'signedOut', 'bootstrapError', 'fatalDataError', 'signingOut'],
  ready: ['readyStale', 'sessionUnverified', 'signingOut', 'signedOut', 'restoringSession'],
  readyStale: ['ready', 'initialSyncing', 'sessionUnverified', 'signingOut', 'signedOut', 'restoringSession'],
  sessionUnverified: ['ready', 'readyStale', 'signedOut', 'authenticating', 'restoringSession', 'signingOut'],
  signingOut: ['signedOut', 'bootstrapError'],
  bootstrapError: ['booting', 'signedOut', 'restoringSession', 'signingOut'],
  fatalDataError: ['booting', 'signedOut', 'signingOut'],
}
check('状態は13種', AUTH_PHASES.length === 13 && Object.keys(AUTH_PHASE_TRANSITIONS).length === 13)
check(
  '状態一覧が第4.3節の13状態と一致',
  [...AUTH_PHASES].sort().join(',') ===
    [
      'authenticating', 'booting', 'bootstrapError', 'configError', 'fatalDataError',
      'initialSyncing', 'openingDatabase', 'ready', 'readyStale', 'restoringSession',
      'sessionUnverified', 'signedOut', 'signingOut',
    ].join(','),
)
{
  let mismatches = 0
  for (const from of AUTH_PHASES) {
    for (const to of AUTH_PHASES) {
      const expected = from === to || EXPECTED_TRANSITIONS[from].includes(to)
      if (canTransitionAuthPhase(from, to) !== expected) {
        mismatches++
        console.error(`FAIL: 遷移 ${from} -> ${to} expected=${expected}`)
      }
    }
  }
  check('13×13全遷移が期待表と機械照合で一致', mismatches === 0)
}
// 重点ケース（許可）
check('readyStale→initialSyncing 可（手動再同期）', canTransitionAuthPhase('readyStale', 'initialSyncing'))
check('readyStale→ready 可', canTransitionAuthPhase('readyStale', 'ready'))
check('sessionUnverified→restoringSession 可（通信回復後の再確認）', canTransitionAuthPhase('sessionUnverified', 'restoringSession'))
check('sessionUnverified→ready 可', canTransitionAuthPhase('sessionUnverified', 'ready'))
check('sessionUnverified→readyStale 可', canTransitionAuthPhase('sessionUnverified', 'readyStale'))
check('sessionUnverified→signedOut 可（セッション喪失確定）', canTransitionAuthPhase('sessionUnverified', 'signedOut'))
check('sessionUnverified→authenticating 可（再ログイン）', canTransitionAuthPhase('sessionUnverified', 'authenticating'))
check('sessionUnverified→signingOut 可', canTransitionAuthPhase('sessionUnverified', 'signingOut'))
check('bootstrapError→restoringSession 可（再試行ボタンでprofiles取得から）', canTransitionAuthPhase('bootstrapError', 'restoringSession'))
check('bootstrapError→booting 可（再読み込み）', canTransitionAuthPhase('bootstrapError', 'booting'))
check('bootstrapError→signingOut 可（ログアウト導線）', canTransitionAuthPhase('bootstrapError', 'signingOut'))
check('bootstrapError→signedOut 可', canTransitionAuthPhase('bootstrapError', 'signedOut'))
check('fatalDataError→signingOut 可（エラー画面のログアウト導線と一致）', canTransitionAuthPhase('fatalDataError', 'signingOut'))
// 重点ケース（禁止）
check('signedOut→ready 不可（初期化を飛ばせない）', !canTransitionAuthPhase('signedOut', 'ready'))
check('fatalDataError→ready 不可（自動継続しない）', !canTransitionAuthPhase('fatalDataError', 'ready'))
check('configError→ready 不可', !canTransitionAuthPhase('configError', 'ready'))
check('sessionUnverified→openingDatabase 不可（認証確認前にDBを開かない）', !canTransitionAuthPhase('sessionUnverified', 'openingDatabase'))
check('sessionUnverified→initialSyncing 不可', !canTransitionAuthPhase('sessionUnverified', 'initialSyncing'))
check('bootstrapError→ready 不可（再試行経路を飛ばせない）', !canTransitionAuthPhase('bootstrapError', 'ready'))
check('bootstrapError→openingDatabase 不可（profiles確認前にDBを開かない）', !canTransitionAuthPhase('bootstrapError', 'openingDatabase'))
check('fatalDataError→initialSyncing 不可', !canTransitionAuthPhase('fatalDataError', 'initialSyncing'))
check('signedOut→openingDatabase 不可（Dexieを開かない）', !canTransitionAuthPhase('signedOut', 'openingDatabase'))

// --- エラー分類・表示文言 ---
{
  const credential = classifyAuthError({ code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' })
  check('invalid_credentials は汎用エラー', credential.kind === 'AuthCredentialError' && credential.message === GENERIC_CREDENTIAL_ERROR_MESSAGE)
  const rate = classifyAuthError({ code: 'over_request_rate_limit', status: 429 })
  check('レート制限は再試行案内', rate.kind === 'AuthRateLimitError' && rate.message === RATE_LIMIT_ERROR_MESSAGE && rate.retryable)
  check('429のみでもレート制限', classifyAuthError({ status: 429 }).kind === 'AuthRateLimitError')
  check('セッション欠落は期限切れ扱い', classifyAuthError({ name: 'AuthSessionMissingError' }).kind === 'SessionExpiredError')
  check('refresh token 無効は期限切れ扱い', classifyAuthError({ code: 'refresh_token_not_found' }).kind === 'SessionExpiredError')
  // 指摘①: TypeError を一律 OfflineError にしない
  check('根拠のないTypeErrorはUnknownError', classifyAuthError(new TypeError('Failed to fetch')).kind === 'UnknownError')
  check('プログラミング起因のTypeErrorもUnknownError', classifyAuthError(new TypeError('x is not a function')).kind === 'UnknownError')
  check(
    'AuthRetryableFetchError status 0 はfetch失敗でOfflineError',
    classifyAuthError({ name: 'AuthRetryableFetchError', status: 0 }).kind === 'OfflineError',
  )
  check(
    'AuthRetryableFetchError 503 はサーバー失敗でSessionUnverified',
    classifyAuthError({ name: 'AuthRetryableFetchError', status: 503 }).kind === 'SessionUnverified',
  )
  {
    const nav = globalThis as { navigator?: unknown }
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
    check(
      'ブラウザがオフライン明示時のTypeErrorはOfflineError',
      classifyAuthError(new TypeError('Failed to fetch')).kind === 'OfflineError',
    )
    if (original) Object.defineProperty(globalThis, 'navigator', original)
    else delete nav.navigator
  }
  // 第9.1節17分類の分岐照合
  check('403はPermissionError', classifyAuthError({ status: 403 }).kind === 'PermissionError')
  check('42501はPermissionError', classifyAuthError({ code: '42501' }).kind === 'PermissionError')
  check('VersionErrorはStorageError', classifyAuthError({ name: 'VersionError' }).kind === 'StorageError')
  check('QuotaExceededErrorはStorageError', classifyAuthError({ name: 'QuotaExceededError' }).kind === 'StorageError')
  check('validation_failedはAuthInputError', classifyAuthError({ code: 'validation_failed' }).kind === 'AuthInputError')
  for (const kind of [
    'ConfigurationError', 'ProfileBootstrapError', 'MasterDataError', 'SyncRpcError',
    'SyncApplyError', 'SyncAbortedError', 'SessionAbortedError',
    'IdempotencyConflictError', 'PermissionError', 'StorageError', 'SessionUnverified',
  ] as const) {
    check(`エラー名 ${kind} は同分類`, classifyAuthError({ name: kind }).kind === kind)
  }
  {
    const kinds = [
      'ConfigurationError', 'AuthInputError', 'AuthCredentialError', 'AuthRateLimitError',
      'SessionExpiredError', 'SessionUnverified', 'OfflineError', 'ProfileBootstrapError',
      'MasterDataError', 'SyncRpcError', 'SyncApplyError', 'SyncAbortedError',
      'SessionAbortedError', 'IdempotencyConflictError', 'PermissionError', 'StorageError',
      'UnknownError',
    ] as const
    check('17分類すべてに固定文言がある（中断系のみ空）', kinds.length === 17 && kinds.every((k) => {
      const c = classifiedAuthError(k)
      return k === 'SyncAbortedError' || k === 'SessionAbortedError' ? c.message === '' : c.message.length > 0
    }))
  }
  check('未知エラーは UnknownError', classifyAuthError(new Error('boom')).kind === 'UnknownError')
  check('nullでも落ちない', classifyAuthError(null).kind === 'UnknownError')
  check('設定エラーメッセージ', CONFIG_ERROR_MESSAGE === 'アプリが設定されていません。')
  // 秘密情報・生メッセージが表示文言へ漏れないこと
  const secret = 'super-secret-password-value'
  const leaked = classifyAuthError({ code: 'invalid_credentials', message: secret })
  check('生メッセージが表示文言に含まれない', !leaked.message.includes(secret))
  const leaked2 = classifyAuthError(new Error(secret))
  check('例外メッセージが表示文言に含まれない', !leaked2.message.includes(secret))
}

console.log(`e4-auth-checks: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
