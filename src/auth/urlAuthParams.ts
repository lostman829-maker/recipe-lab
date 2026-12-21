// レシピ研究所 E4-2: URL認証パラメータの検出・除去・不使用
// 正は承認済み詳細設計 v1.5.1 第3.6.4節。R1レビュー指摘と、
// ユーザー承認済みの推奨案（2026-12-16）に基づく:
// - access_token / refresh_token / code / token_hash は Query・Fragment
//   双方で検出して除去し、認証情報として使用しない。
// - type は単独では除去しない（アプリ用パラメータの可能性があるため）。
//   token_hash が URL のどこか（Query・Fragment のいずれか）に存在する
//   場合のみ、Query 側・Fragment 側に分かれていても type を除去する。
// - Query は設計どおり URL.searchParams で処理する。無関係なクエリの
//   値・順序・重複は保持するが、除去に伴う再構築では文字列表現が
//   正規化される場合がある（例: 値なしキーが key= になる）。
//   除去対象がない場合は URL を一切変更しない。
// - Fragment は & 区切りの segment として解析し、該当 segment のみ
//   除去する。ルーター形式（#/recipes?...）はルート部分を保持する。
// - Fragment のパラメータ名デコードに失敗した segment は安全側に
//   倒して除去する。無関係な segment は順序と表現を維持する。
// - 値の内容はログ・画面・永続ストレージへ出さない。
//
// E4-8（設計v0.4第6節）: Query の code のみ、候補としてメモリへ移して
// 返す限定例外を設ける。URL からは従来どおり除去する。候補を実際に
// 交換するかは AuthOrchestrator がロック取得後に判定する（本モジュール
// ではフラグの読み取り・消費・交換可否の判定を行わない）。
// Fragment の code・トークンは従来どおり常時除去・不使用。

const ALWAYS_REMOVE = new Set(['access_token', 'refresh_token', 'code', 'token_hash'])

export interface CleanedUrl {
  /** 除去後の URL 文字列（pathname + search + hash）。 */
  url: string
  /** 認証パラメータ（除去対象）が1つでも存在したか。 */
  hasAuthParams: boolean
  /** URL が変化したか（replaceState が必要か）。 */
  changed: boolean
  /**
   * Query の code 候補（メモリ内のみで保持し、ログ・画面・永続
   * ストレージへ出さないこと）。なければ null。
   */
  codeCandidate: string | null
}

interface SegmentResult {
  kept: string[]
  removedAny: boolean
}

/** segment のパラメータ名をデコードする。失敗時は null。 */
function segmentName(segment: string): string | null {
  const eq = segment.indexOf('=')
  const raw = eq === -1 ? segment : segment.slice(0, eq)
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '))
  } catch {
    return null
  }
}

/** Fragment のパラメータ部分（ルーター形式では ? 以降）を返す。なければ null。 */
function fragmentParamString(rawHash: string): string | null {
  if (rawHash === '') return null
  if (rawHash.startsWith('/')) {
    const q = rawHash.indexOf('?')
    return q === -1 ? null : rawHash.slice(q + 1)
  }
  return rawHash
}

/** Fragment 側に token_hash segment があるか（type 除去判定用）。 */
function fragmentHasTokenHash(rawHash: string): boolean {
  const params = fragmentParamString(rawHash)
  if (params === null || params === '') return false
  return params.split('&').some((segment) => segment !== '' && segmentName(segment) === 'token_hash')
}

/**
 * & 区切りのパラメータ文字列から認証パラメータ segment を除去する
 * （Fragment 用）。removeType は URL のどこかに token_hash がある場合に
 * true。空 segment（連続する & や末尾の &）は表現維持のため残す。
 */
function cleanSegments(paramString: string, removeType: boolean): SegmentResult {
  if (paramString === '') return { kept: [], removedAny: false }
  const segments = paramString.split('&')
  const kept: string[] = []
  let removedAny = false
  for (const segment of segments) {
    if (segment === '') {
      kept.push(segment)
      continue
    }
    const name = segmentName(segment)
    if (name === null) {
      // デコード失敗: 安全側に倒して除去する
      removedAny = true
      continue
    }
    if (ALWAYS_REMOVE.has(name) || (name === 'type' && removeType)) {
      removedAny = true
      continue
    }
    kept.push(segment)
  }
  return { kept, removedAny }
}

/**
 * URL 文字列から認証パラメータを除去した結果を返す純粋関数。
 * pathname（base path 含む）と無関係な Query・Fragment を保持する。
 */
export function cleanUrlAuthParams(href: string): CleanedUrl {
  const url = new URL(href)
  const rawHash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash
  // type 除去判定: token_hash が Query・Fragment のどこかにあれば除去する
  const removeType = url.searchParams.has('token_hash') || fragmentHasTokenHash(rawHash)
  let hasAuthParams = false

  // Query: 設計どおり URL.searchParams で処理する
  // E4-8: Query の code のみ候補としてメモリへ移す（最初の1件）。
  const codeCandidate = url.searchParams.get('code')
  let newSearch = url.search
  {
    const kept = new URLSearchParams()
    let removedAny = false
    for (const [name, value] of url.searchParams) {
      if (ALWAYS_REMOVE.has(name) || (name === 'type' && removeType)) {
        removedAny = true
        continue
      }
      kept.append(name, value)
    }
    if (removedAny) {
      hasAuthParams = true
      const serialized = kept.toString()
      newSearch = serialized === '' ? '' : `?${serialized}`
    }
  }

  // Fragment: segment 単位で処理する
  let newHash = url.hash
  if (rawHash !== '') {
    if (rawHash.startsWith('/')) {
      // ルーター形式: 最初の ? でルート部分と Query 部分に分ける
      const q = rawHash.indexOf('?')
      if (q !== -1) {
        const route = rawHash.slice(0, q)
        const fragQuery = cleanSegments(rawHash.slice(q + 1), removeType)
        if (fragQuery.removedAny) {
          hasAuthParams = true
          newHash =
            fragQuery.kept.length > 0 ? `#${route}?${fragQuery.kept.join('&')}` : `#${route}`
        }
      }
      // ? がないルーター形式は全体をルートとして保持する
    } else {
      const frag = cleanSegments(rawHash, removeType)
      if (frag.removedAny) {
        hasAuthParams = true
        newHash = frag.kept.length > 0 ? `#${frag.kept.join('&')}` : ''
      }
    }
  }

  const cleaned = `${url.pathname}${newSearch}${newHash}`
  const original = `${url.pathname}${url.search}${url.hash}`
  return { url: cleaned, hasAuthParams, changed: cleaned !== original, codeCandidate }
}

/**
 * 現在の URL から認証パラメータを除去し、必要な場合のみ
 * history.replaceState を1回だけ行う。
 * 起動前（エントリーポイントで React 描画・クライアント生成・
 * 認証処理より前）に呼ぶこと（第3.6.4節・第4.4節）。
 */
export function removeUrlAuthParams(
  win: Window = window,
): { hasAuthParams: boolean; codeCandidate: string | null } {
  const cleaned = cleanUrlAuthParams(win.location.href)
  if (cleaned.changed) {
    win.history.replaceState(win.history.state, '', cleaned.url)
  }
  return { hasAuthParams: cleaned.hasAuthParams, codeCandidate: cleaned.codeCandidate }
}
