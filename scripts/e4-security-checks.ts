// E4-7 セキュリティテスト整備（モック＋ビルド成果物検索、実環境接続なし）。
// 対象: SEC-E4-06（dist内の秘密文字列パターン検索）、
//       SEC-E4-07/08 のモック可能部分（エラー文言への秘密情報混入なし、
//       レート制限時に無限リトライしない）、
//       AUTH-15 / UI-E4-12・16・18 のうち起動順序・URL除去後の再利用。
// 実環境部分（SEC-E4-01〜05等）はE4-8へ延期済み。
// SEC-E4-06 は dist が必要なため、先に npm run build を実行すること。
// 使い方: npm run build && node scripts/e4-security-checks.mjs
//         （npm run test:e4:security でも同じ）
//
// 注意: 実キー値はここに書かない。検索パターンは接頭辞＋十分な長さの
// キー材料を要求し、supabase-js 本体に含まれる接頭辞リテラル単体
// （キー判定コード中の文字列）を誤検出しない。anonキーは公開前提の
// ため対象外だが、JWTの role が service_role のものは検出する。

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  classifiedAuthError,
  classifyAuthError,
  RATE_LIMIT_ERROR_MESSAGE,
  type AuthErrorKind,
} from '../src/auth/authState'
import { performSignIn, type SignInClient } from '../src/auth/signIn'
import { cleanUrlAuthParams } from '../src/auth/urlAuthParams'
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
const DUMMY_OTHER_UID = '99999999-9999-4999-8999-999999999999'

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

  // ---- AUTH-15 / UI-E4-12・16・18: 起動順序とURL除去後の再利用 ----
  {
    const mainSource = readFileSync(path.join(process.cwd(), 'src/main.tsx'), 'utf8')
    const removeIndex = mainSource.indexOf('removeUrlAuthParams()')
    const renderIndex = mainSource.indexOf('createRoot(')
    check(
      'UI-E4-18 URL認証パラメータ除去はReact描画開始より前に実行される',
      removeIndex !== -1 && renderIndex !== -1 && removeIndex < renderIndex,
    )
    const urlSource = readFileSync(
      path.join(process.cwd(), 'src/auth/urlAuthParams.ts'),
      'utf8',
    )
    check(
      'AUTH-15 URL認証パラメータの値を永続ストレージへ保存しない',
      !urlSource.includes('localStorage') && !urlSource.includes('sessionStorage'),
    )
    check(
      'AUTH-15 URL認証パラメータの値をログへ出さない',
      !urlSource.includes('console.'),
    )
    // 除去後のURLを再び処理しても変化せず、除去済み値が復活しない（再利用安全）
    const once = cleanUrlAuthParams(
      `https://example.com/recipe-lab/?access_token=${DUMMY_TOKEN}&section=top#refresh_token=${DUMMY_TOKEN}`,
    )
    const twice = cleanUrlAuthParams(`https://example.com${once.url}`)
    check(
      'UI-E4-12/16 URL除去は冪等で、除去後の再処理でも値が復活しない',
      once.changed &&
        !once.url.includes(DUMMY_TOKEN) &&
        !twice.changed &&
        !twice.hasAuthParams &&
        twice.url === once.url,
    )
    check(
      'UI-E4-12/16 除去後も通常パラメータは保持される',
      once.url === '/recipe-lab/?section=top',
    )
  }

  console.log(`e4-security-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
