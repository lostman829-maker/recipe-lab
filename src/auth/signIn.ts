// レシピ研究所 E4-2: ログイン操作の集約（AuthOrchestrator の最小接続口）
// 正は承認済み詳細設計 v1.5.1 第3.6.2節。LoginPage は認証APIを直接呼ばず、
// 本モジュールの performSignIn（AuthProvider 経由）を使う。
// セッション復元・初期化・ログアウトは E4-3 の範囲。

import {
  classifiedAuthError,
  classifyAuthError,
  type ClassifiedAuthError,
} from './authState'

/** signInWithPassword のみに絞ったクライアント形状（モック注入用）。 */
export interface SignInClient {
  auth: {
    signInWithPassword(credentials: { email: string; password: string }): Promise<{
      data: { user: { id: string } | null; session: unknown }
      error: unknown
    }>
  }
}

export type SignInResult =
  | { status: 'success'; uid: string }
  | { status: 'error'; error: ClassifiedAuthError }

// 明らかに不正なメール形式だけを事前に弾く（AUTH-02）。最終判定は
// Supabase 側の結果に従うため、厳密な検証はしない。
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** 空・明らかに不正なメール形式か（前後空白のみ除去して判定）。 */
export function isValidEmailInput(emailInput: string): boolean {
  const email = emailInput.trim()
  return email !== '' && EMAIL_PATTERN.test(email)
}

/**
 * ログイン操作の本体（モックテスト可能）。
 * - メールアドレスは前後空白のみ除去する。
 * - パスワードはトリミング・変換・正規化せずそのまま渡す（AUTH-19）。
 * - 空欄・明らかに不正なメール形式は Supabase へ送らず入力エラーにする。
 * - 失敗は分類済み固定文言へ変換し、生応答・秘密情報を含めない。
 */
export async function performSignIn(
  client: SignInClient,
  emailInput: string,
  password: string,
): Promise<SignInResult> {
  const email = emailInput.trim()
  if (!isValidEmailInput(emailInput) || password === '') {
    return { status: 'error', error: classifiedAuthError('AuthInputError') }
  }
  let response: Awaited<ReturnType<SignInClient['auth']['signInWithPassword']>>
  try {
    response = await client.auth.signInWithPassword({ email, password })
  } catch (error) {
    return { status: 'error', error: classifyAuthError(error) }
  }
  if (response.error) {
    return { status: 'error', error: classifyAuthError(response.error) }
  }
  const uid = response.data.user?.id
  if (!uid) {
    return { status: 'error', error: classifiedAuthError('SessionUnverified') }
  }
  return { status: 'success', uid }
}
