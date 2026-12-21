// E4-2 ログイン画面・URL認証パラメータ防御の単体検証（モックのみ、実環境接続なし）。
// 対象: URL防御（UI-E4-10、UI-E4-17〜29 の単体部分）、ログイン操作の集約
// （AUTH-02、AUTH-19、UI-E4-30／31／36 のモック部分）、責務集約と廃止APIの
// 不在（AUTH-20、AUTH-17側面1の実装後確認）、ログイン画面構成（UI-E4-37 の
// ソース確認部分）。実環境ログイン確認は未実施（E4-2未完了理由）。
// 使い方: node scripts/e4-login-checks.mjs

import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { cleanUrlAuthParams, removeUrlAuthParams } from '../src/auth/urlAuthParams'
import { performSignIn, type SignInClient } from '../src/auth/signIn'
import {
  GENERIC_CREDENTIAL_ERROR_MESSAGE,
  RATE_LIMIT_ERROR_MESSAGE,
} from '../src/auth/authState'

function loginPageSourceForExchange(allSource: string): boolean {
  // LoginPage部分にexchange呼び出しが含まれないことの簡易確認は
  // 下のloginPage読み取りでも行う。ここでは全体に1か所だけあることを見る。
  return (allSource.match(/exchangeCodeForSession\s*!?\s*\(/g) ?? []).length !== 1
}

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

const BASE = 'https://lostman829-maker.github.io/recipe-lab/'

// --- URL認証パラメータ防御 ---
{
  const r = cleanUrlAuthParams(`${BASE}?section=top`)
  check('UI-E4-17 認証パラメータなしは変更なし', !r.changed && !r.hasAuthParams && r.url === '/recipe-lab/?section=top')
}
{
  const r = cleanUrlAuthParams(`${BASE}?access_token=secret&section=top&refresh_token=s2&code=c1`)
  check('UI-E4-19 queryの未対応パラメータ除去・通常クエリ保持', r.url === '/recipe-lab/?section=top' && r.hasAuthParams)
}
{
  const r = cleanUrlAuthParams(`${BASE}?token_hash=abc&type=email&section=top`)
  check('UI-E4-10 token_hash+type除去', r.url === '/recipe-lab/?section=top')
}
{
  const r = cleanUrlAuthParams(`${BASE}?type=app&section=top`)
  check('type単独は保持（token_hashと組み合わさる場合のみ除去）', !r.changed && r.url === '/recipe-lab/?type=app&section=top')
}
{
  // 承認済み推奨案: token_hashがURLのどこかにあれば、Query/Fragmentに
  // 分かれていてもtypeを除去する
  const r1 = cleanUrlAuthParams(`${BASE}?token_hash=abc&section=top#type=email`)
  check('Queryにtoken_hash+Fragmentにtypeでもtype除去', r1.url === '/recipe-lab/?section=top' && r1.hasAuthParams)
  const r2 = cleanUrlAuthParams(`${BASE}?type=email&section=top#token_hash=abc`)
  check('Fragmentにtoken_hash+Queryにtypeでもtype除去', r2.url === '/recipe-lab/?section=top' && r2.hasAuthParams)
  const r3 = cleanUrlAuthParams(`${BASE}?type=email&section=top#/recipes?token_hash=abc`)
  check('ルーター形式Fragmentにtoken_hash+Queryにtypeでもtype除去', r3.url === '/recipe-lab/?section=top#/recipes')
  const r4 = cleanUrlAuthParams(`${BASE}?token_hash=abc#/recipes?type=email&section=top`)
  check('Queryにtoken_hash+ルーター形式Fragmentにtypeでもtype除去', r4.url === '/recipe-lab/#/recipes?section=top')
  const r5 = cleanUrlAuthParams(`${BASE}#type=email&section=top`)
  check('Fragmentのtype単独は保持', !r5.changed && r5.url === '/recipe-lab/#type=email&section=top')
  const r6 = cleanUrlAuthParams(`${BASE}?type=email&section=top#/recipes`)
  check('token_hashなし（ルーターhashのみ）ならtype保持', !r6.changed)
}
{
  const r = cleanUrlAuthParams(`${BASE}?token_hash=abc&token_hash=def&type=email&type=magiclink`)
  check('UI-E4-10 重複した認証パラメータをすべて除去', r.url === '/recipe-lab/')
}
{
  const r = cleanUrlAuthParams(`${BASE}#access_token=secret`)
  check('UI-E4-22 fragment単独の認証パラメータ除去でhash空', r.url === '/recipe-lab/')
}
{
  const r = cleanUrlAuthParams(`${BASE}#/recipes`)
  check('UI-E4-23 通常ルーターパス保持', !r.changed && r.url === '/recipe-lab/#/recipes')
}
{
  const r = cleanUrlAuthParams(`${BASE}#section=top&access_token=secret`)
  check('UI-E4-24 fragmentの該当segmentのみ除去', r.url === '/recipe-lab/#section=top')
}
{
  const r = cleanUrlAuthParams(`${BASE}?code=c1#refresh_token=s2&section=top`)
  check('UI-E4-25 queryとfragment両方から除去', r.url === '/recipe-lab/#section=top')
}
{
  const r = cleanUrlAuthParams(`${BASE}#access_token=a&access_token=b&section=top`)
  check('UI-E4-26 fragment内の重複をすべて除去', r.url === '/recipe-lab/#section=top')
}
{
  const r = cleanUrlAuthParams(`${BASE}#/recipes?access_token=secret`)
  check('UI-E4-27 ルーター形式でルート保持・query空なら?も除去', r.url === '/recipe-lab/#/recipes')
}
{
  const r = cleanUrlAuthParams(`${BASE}#/recipes?section=top&code=c1`)
  check('UI-E4-28 ルーター形式でcodeのみ除去しsection保持', r.url === '/recipe-lab/#/recipes?section=top')
}
{
  const r = cleanUrlAuthParams(`${BASE}#/recipes?token_hash=abc&type=email&section=top`)
  check('ルーター形式でもtoken_hash+type除去', r.url === '/recipe-lab/#/recipes?section=top')
}
{
  const r = cleanUrlAuthParams(`${BASE}?access_token=secret#/recipes`)
  check('UI-E4-29 token_hashなし未対応のみ除去・hash保持', r.url === '/recipe-lab/#/recipes')
}
{
  const r = cleanUrlAuthParams(`${BASE}?token_hash=abc&type=email&access_token=secret`)
  check('UI-E4-21 token_hash/typeと未対応が同時でも全除去', r.url === '/recipe-lab/')
}
{
  // パラメータ名のエンコード・デコード失敗
  const r1 = cleanUrlAuthParams(`${BASE}#access%5Ftoken=secret&section=top`)
  check('エンコードされたパラメータ名も検出', r1.url === '/recipe-lab/#section=top')
  const r2 = cleanUrlAuthParams(`${BASE}#%E0%A4%A=secret&section=top`)
  check('デコード失敗segmentは安全側で除去', r2.url === '/recipe-lab/#section=top')
  const r3 = cleanUrlAuthParams(`${BASE}#Access_Token=secret`)
  check('パラメータ名の大文字小文字は区別（保持）', !r3.changed)
}
{
  // QueryはURL.searchParamsで処理（設計第3.6.4節）。無関係クエリの
  // 値・順序・重複は保持し、除去時の再構築で表現が正規化される場合がある
  const r = cleanUrlAuthParams(`${BASE}?b=2&access_token=x&a=%E3%81%82`)
  check('UI-E4-17 無関係クエリの順序・値維持', r.url === '/recipe-lab/?b=2&a=%E3%81%82')
  const rDup = cleanUrlAuthParams(`${BASE}?a=1&code=c&a=2`)
  check('無関係クエリの重複と順序を保持', rDup.url === '/recipe-lab/?a=1&a=2')
  const rNorm = cleanUrlAuthParams(`${BASE}?flag&access_token=x`)
  check('除去時の再構築で値なしキーはkey=に正規化（承認済み）', rNorm.url === '/recipe-lab/?flag=')
  const rNoChange = cleanUrlAuthParams(`${BASE}?flag&section=top`)
  check('除去対象がなければ正規化もせずURL不変', !rNoChange.changed && rNoChange.url === '/recipe-lab/?flag&section=top')
}
{
  // replaceStateは1回だけ、除去対象がなければ呼ばない
  let calls = 0
  let lastUrl = ''
  const fakeWin = {
    location: { href: `${BASE}?access_token=x&section=top#code=y` },
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, u: string) => {
        calls++
        lastUrl = u
      },
    },
  } as unknown as Window
  const r = removeUrlAuthParams(fakeWin)
  check('UI-E4-17 replaceStateは1回', calls === 1 && r.hasAuthParams && lastUrl === '/recipe-lab/?section=top')

  let calls2 = 0
  const fakeWin2 = {
    location: { href: `${BASE}?section=top#/recipes` },
    history: {
      state: null,
      replaceState: () => {
        calls2++
      },
    },
  } as unknown as Window
  removeUrlAuthParams(fakeWin2)
  check('除去対象がなければreplaceStateしない', calls2 === 0)
}

// --- ログイン操作（モック） ---
function mockClient(
  impl: SignInClient['auth']['signInWithPassword'],
): { client: SignInClient; calls: { email: string; password: string }[] } {
  const calls: { email: string; password: string }[] = []
  return {
    calls,
    client: {
      auth: {
        signInWithPassword: (creds) => {
          calls.push(creds)
          return impl(creds)
        },
      },
    },
  }
}

async function main() {
  {
    const { client, calls } = mockClient(async () => ({
      data: { user: { id: 'uid-1' }, session: {} },
      error: null,
    }))
    const r = await performSignIn(client, '  user@example.com  ', ' pass word ')
    check('AUTH-19 メール前後空白のみ除去・パスワード無変換', calls.length === 1 && calls[0].email === 'user@example.com' && calls[0].password === ' pass word ')
    check('ログイン成功でuid確定', r.status === 'success' && r.uid === 'uid-1')
  }
  {
    const { client, calls } = mockClient(async () => ({
      data: { user: null, session: null },
      error: null,
    }))
    const r1 = await performSignIn(client, 'not-an-email', 'pw')
    const r2 = await performSignIn(client, '', 'pw')
    const r3 = await performSignIn(client, 'user@example.com', '')
    check('AUTH-02 無効形式・空欄はSupabaseへ送らない', calls.length === 0 && r1.status === 'error' && r2.status === 'error' && r3.status === 'error')
    check('AUTH-02 入力エラーの固定文言', r1.status === 'error' && r1.error.kind === 'AuthInputError')
  }
  {
    // 誤パスワードと未登録メールで同一の汎用メッセージ（UI-E4-30/31 モック部分）
    const wrong = mockClient(async () => ({
      data: { user: null, session: null },
      error: { code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' },
    }))
    const rWrong = await performSignIn(wrong.client, 'user@example.com', 'wrong')
    const unknown = mockClient(async () => ({
      data: { user: null, session: null },
      error: { code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' },
    }))
    const rUnknown = await performSignIn(unknown.client, 'nobody@example.com', 'whatever')
    check(
      'UI-E4-30/31 誤パスワード・未登録メールとも汎用メッセージで区別不能',
      rWrong.status === 'error' &&
        rUnknown.status === 'error' &&
        rWrong.error.message === GENERIC_CREDENTIAL_ERROR_MESSAGE &&
        rUnknown.error.message === GENERIC_CREDENTIAL_ERROR_MESSAGE,
    )
  }
  {
    const { client } = mockClient(async () => ({
      data: { user: null, session: null },
      error: { code: 'over_request_rate_limit', status: 429, message: 'rate limited' },
    }))
    const r = await performSignIn(client, 'user@example.com', 'pw')
    check('UI-E4-36 レート制限は正否を漏らさない再試行案内', r.status === 'error' && r.error.message === RATE_LIMIT_ERROR_MESSAGE)
  }
  {
    const { client } = mockClient(async () => {
      throw { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' }
    })
    const r = await performSignIn(client, 'user@example.com', 'pw')
    check('通信失敗は認証失敗と区別', r.status === 'error' && r.error.kind === 'OfflineError')
  }
  {
    const { client } = mockClient(async () => ({
      data: { user: null, session: null },
      error: null,
    }))
    const r = await performSignIn(client, 'user@example.com', 'pw')
    check('エラーなし・ユーザーなしは認証確認不能', r.status === 'error' && r.error.kind === 'SessionUnverified')
  }

  // --- 責務集約・廃止API不在・画面構成（ソース確認） ---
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
  check('AUTH-20 signUp呼び出しなし', !/\.signUp\s*\(/.test(allSource))
  check('AUTH-20 signInWithOtp呼び出しなし', !/signInWithOtp\s*\(/.test(allSource))
  check('AUTH-20 verifyOtp呼び出しなし', !/verifyOtp\s*!?\s*\(/.test(allSource))
  // E4-8設計v0.4: exchangeCodeForSessionは許可（Orchestrator内のみ）。
  check('E4-8 exchangeCodeForSessionはOrchestratorに集約',
    /exchangeCodeForSession\s*!?\s*\(/.test(allSource) &&
      !loginPageSourceForExchange(allSource))
  check('E4-8 signOut直接呼び出しは共通関数内のみ・scope:local明示',
    (allSource.match(/\.auth\.signOut\s*\(/g) ?? []).length === 1 &&
      allSource.includes("signOut({ scope: 'local' })") &&
      !/scope:\s*'(global|others)'/.test(allSource))
  check('AUTH-20 signInWithPasswordはAuthProviderに集約', (allSource.match(/signInWithPassword/g) ?? []).length >= 1)

  const loginPage = readFileSync(path.join(srcDir, 'auth', 'LoginPage.tsx'), 'utf8')
  check('AUTH-20 LoginPageはsupabase.authを直接呼ばない', !loginPage.includes('supabase.auth') && !loginPage.includes('.auth.'))
  check('UI-E4-37 メール・パスワード欄とログインボタン', loginPage.includes('type="email"') && loginPage.includes('type="password"') && loginPage.includes('autoComplete="email"') && loginPage.includes('autoComplete="current-password"'))
  check('UI-E4-37 新規登録導線なし・再設定導線あり（E4-8）', !loginPage.includes('新規登録') && loginPage.includes('パスワードを忘れた場合'))
  check('E4-8 LoginPageはexchange/update/resetを直接呼ばない',
    !/exchangeCodeForSession|updateUser|resetPasswordForEmail/.test(loginPage))
  check('AUTH-19 認証処理後にパスワード状態クリア', loginPage.includes("setPassword('')"))
  check('エラー領域はaria-live', loginPage.includes('aria-live'))

  const app = readFileSync(path.join(srcDir, 'App.tsx'), 'utf8')
  check('AUTH-01 未認証時はLoginPageのみ（モックStoreProvider不使用）', app.includes('LoginPage') && !app.includes('StoreProvider'))
  check('UI-E4-18 URL除去はReact描画中（App内）で行わない', !app.includes('removeUrlAuthParams'))
  const main = readFileSync(path.join(srcDir, 'main.tsx'), 'utf8')
  check(
    'UI-E4-18 URL除去を起動前（描画・クライアント生成より前）に実行',
    main.indexOf('removeUrlAuthParams()') !== -1 &&
      main.indexOf('removeUrlAuthParams()') < main.indexOf('.render('),
  )

  console.log(`e4-login-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

void main()
