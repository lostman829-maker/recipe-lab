// E4-1 認証基盤の単体検証（モックのみ、実環境接続なし）。
// 対象: 認証状態機械、エラー分類・表示文言変換、Supabase設定解決、
// 認証オプション固定、テスト用クライアント生成口（AUTH-16 の単体部分）。
// 使い方: node scripts/e4-auth-checks.mjs

import {
  AUTH_PHASE_TRANSITIONS,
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

// --- 認証状態機械 ---
const phases = Object.keys(AUTH_PHASE_TRANSITIONS) as AuthPhase[]
check('状態は13種', phases.length === 13)
check('全遷移先が定義済み状態', phases.every((p) => AUTH_PHASE_TRANSITIONS[p].every((t) => phases.includes(t))))
check('同一状態への遷移は許可', phases.every((p) => canTransitionAuthPhase(p, p)))
check('booting→configError 可', canTransitionAuthPhase('booting', 'configError'))
check('booting→signedOut 可', canTransitionAuthPhase('booting', 'signedOut'))
check('signedOut→authenticating 可', canTransitionAuthPhase('signedOut', 'authenticating'))
check('authenticating→restoringSession 可', canTransitionAuthPhase('authenticating', 'restoringSession'))
check('restoringSession→openingDatabase 可', canTransitionAuthPhase('restoringSession', 'openingDatabase'))
check('openingDatabase→initialSyncing 可', canTransitionAuthPhase('openingDatabase', 'initialSyncing'))
check('initialSyncing→ready 可', canTransitionAuthPhase('initialSyncing', 'ready'))
check('ready→signingOut 可', canTransitionAuthPhase('ready', 'signingOut'))
check('signingOut→signedOut 可', canTransitionAuthPhase('signingOut', 'signedOut'))
check('configError→ready 不可', !canTransitionAuthPhase('configError', 'ready'))
check('signedOut→ready 不可（初期化を飛ばせない）', !canTransitionAuthPhase('signedOut', 'ready'))
check('fatalDataError→ready 不可（自動継続しない）', !canTransitionAuthPhase('fatalDataError', 'ready'))

// --- エラー分類・表示文言 ---
{
  const credential = classifyAuthError({ code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' })
  check('invalid_credentials は汎用エラー', credential.kind === 'AuthCredentialError' && credential.message === GENERIC_CREDENTIAL_ERROR_MESSAGE)
  const rate = classifyAuthError({ code: 'over_request_rate_limit', status: 429 })
  check('レート制限は再試行案内', rate.kind === 'AuthRateLimitError' && rate.message === RATE_LIMIT_ERROR_MESSAGE && rate.retryable)
  check('429のみでもレート制限', classifyAuthError({ status: 429 }).kind === 'AuthRateLimitError')
  check('セッション欠落は期限切れ扱い', classifyAuthError({ name: 'AuthSessionMissingError' }).kind === 'SessionExpiredError')
  check('refresh token 無効は期限切れ扱い', classifyAuthError({ code: 'refresh_token_not_found' }).kind === 'SessionExpiredError')
  check('fetch失敗はオフライン扱い', classifyAuthError(new TypeError('Failed to fetch')).kind === 'OfflineError')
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
