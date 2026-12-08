// レシピ研究所 P0-1 データ層：Supabase クライアント
// URL と anon キーは import.meta.env（Vite）からのみ読む。ソースへの
// 直書きはしない。値が無い環境ではクライアント生成時に例外を投げ、
// モック UI の表示を壊さない（E4 で認証を配線するまで未使用）。

import { createClient, type SupabaseClient } from '@supabase/supabase-js'

let cached: SupabaseClient | null = null

export function getSupabaseClient(): SupabaseClient {
  if (cached) return cached
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
  if (!url || !anonKey) {
    throw new Error(
      'Supabase is not configured: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (see .env.example)',
    )
  }
  cached = createClient(url, anonKey, {
    auth: {
      // E4 で Google＋マジックリンクを配線するまでの既定。
      persistSession: true,
      autoRefreshToken: true,
    },
  })
  return cached
}
