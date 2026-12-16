// レシピ研究所 E4-1: Supabase クライアント（認証オプションの固定）
// 正は承認済み詳細設計 v1.5.1 第3.4節と認証方式設計変更 v1.0。
// - メール＋パスワード方式。URL 経由の認証は一切受け付けない
//   （detectSessionInUrl: false）。flowType は将来の OAuth との整合のため
//   'pkce' を明示する。
// - セッション保存は supabase-js 標準の localStorage（persistSession: true）。
//   保存キーは専用キー recipe-lab-auth-v1 を明示する。安易な変更は
//   既存セッションが読めなくなるため、移行設計を伴う場合だけ行う。
// - URL／anonキーが未設定の場合は例外ではなく、画面表示可能な
//   設定エラー状態（configError）として返す。モック画面へは
//   フォールバックしない（AUTH-16）。
// - URL と anon キーは import.meta.env（Vite）からのみ読む。
//   ソースへの直書きはしない。トークンや秘密情報をログへ出さない。

import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/** セッション保存キー（詳細設計 v1.5.1 第3.4節）。 */
export const AUTH_STORAGE_KEY = 'recipe-lab-auth-v1'

/** 認証オプションの固定値。テストで検証できるよう公開する。 */
export const SUPABASE_AUTH_OPTIONS = {
  persistSession: true,
  autoRefreshToken: true,
  detectSessionInUrl: false,
  flowType: 'pkce',
  storageKey: AUTH_STORAGE_KEY,
} as const

export interface SupabaseConfig {
  url: string
  anonKey: string
}

export type SupabaseConfigResolution =
  | { status: 'ready'; config: SupabaseConfig }
  | { status: 'configError'; missing: readonly string[] }

export type SupabaseClientResult =
  | { status: 'ready'; client: SupabaseClient }
  | { status: 'configError'; missing: readonly string[] }

/**
 * 環境変数から設定を解決する純粋関数。空白のみの値も未設定として扱う。
 * 値そのものは結果に含めるが、ログへは出さないこと。
 */
export function resolveSupabaseConfig(env: {
  VITE_SUPABASE_URL?: string
  VITE_SUPABASE_ANON_KEY?: string
}): SupabaseConfigResolution {
  const url = env.VITE_SUPABASE_URL?.trim()
  const anonKey = env.VITE_SUPABASE_ANON_KEY?.trim()
  const missing: string[] = []
  if (!url) missing.push('VITE_SUPABASE_URL')
  if (!anonKey) missing.push('VITE_SUPABASE_ANON_KEY')
  if (!url || !anonKey) return { status: 'configError', missing }
  return { status: 'ready', config: { url, anonKey } }
}

/** クライアント生成口。テストではモック生成関数を注入できる。 */
export type SupabaseClientFactory = (
  url: string,
  anonKey: string,
  options: { auth: typeof SUPABASE_AUTH_OPTIONS },
) => SupabaseClient

const defaultFactory: SupabaseClientFactory = (url, anonKey, options) =>
  createClient(url, anonKey, options)

/**
 * 設定からクライアントを生成する。グローバルキャッシュへ依存しないため、
 * テストではモッククライアントや別設定を注入できる。
 */
export function createSupabaseClientFromConfig(
  config: SupabaseConfig,
  factory: SupabaseClientFactory = defaultFactory,
): SupabaseClient {
  return factory(config.url, config.anonKey, { auth: SUPABASE_AUTH_OPTIONS })
}

let cached: SupabaseClientResult | null = null

/**
 * アプリ用クライアント（原則シングルトン）。
 * 設定不足時は例外を投げず configError を返し、呼び出し側が
 * 設定エラー画面を表示する。
 */
export function getSupabaseClient(): SupabaseClientResult {
  if (cached) return cached
  const resolution = resolveSupabaseConfig({
    VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL as string | undefined,
    VITE_SUPABASE_ANON_KEY: import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined,
  })
  cached =
    resolution.status === 'ready'
      ? { status: 'ready', client: createSupabaseClientFromConfig(resolution.config) }
      : resolution
  return cached
}

/** テスト用: シングルトンキャッシュを破棄する。 */
export function resetSupabaseClientCacheForTest(): void {
  cached = null
}
