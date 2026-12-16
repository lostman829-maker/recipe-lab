// レシピ研究所 E4-2: URL認証パラメータの検出・除去・不使用
// 正は承認済み詳細設計 v1.5.1 第3.6.4節。
// - access_token / refresh_token / code / token_hash は Query・Fragment
//   双方で検出して除去し、認証情報として使用しない。
// - type は token_hash と組み合わさる場合（同じパラメータ集合内に
//   token_hash がある場合）に除去する。単独の type はアプリ用
//   パラメータの可能性があるため保持する。
// - Fragment は & 区切りの segment として解析し、該当 segment のみ
//   除去する。ルーター形式（#/recipes?...）はルート部分を保持する。
// - パラメータ名のデコードに失敗した segment は安全側に倒して除去する。
// - 無関係な segment は順序と文字列表現を維持する（Query も segment
//   単位で処理し、再エンコードによる表現変化を避ける）。
// - 値の内容は読み取らず、ログ・画面・永続ストレージへ出さない。

const ALWAYS_REMOVE = new Set(['access_token', 'refresh_token', 'code', 'token_hash'])

export interface CleanedUrl {
  /** 除去後の URL 文字列（pathname + search + hash）。 */
  url: string
  /** 認証パラメータ（除去対象）が1つでも存在したか。 */
  hasAuthParams: boolean
  /** URL が変化したか（replaceState が必要か）。 */
  changed: boolean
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

/**
 * & 区切りのパラメータ文字列から認証パラメータ segment を除去する。
 * 空 segment（連続する & や末尾の &）は表現維持のためそのまま残す。
 */
function cleanSegments(paramString: string): SegmentResult {
  if (paramString === '') return { kept: [], removedAny: false }
  const segments = paramString.split('&')
  const names = segments.map(segmentName)
  const hasTokenHash = names.some((n) => n === 'token_hash')
  const kept: string[] = []
  let removedAny = false
  segments.forEach((segment, i) => {
    const name = names[i]
    if (segment === '') {
      kept.push(segment)
      return
    }
    if (name === null) {
      // デコード失敗: 安全側に倒して除去する
      removedAny = true
      return
    }
    if (ALWAYS_REMOVE.has(name) || (name === 'type' && hasTokenHash)) {
      removedAny = true
      return
    }
    kept.push(segment)
  })
  return { kept, removedAny }
}

/**
 * URL 文字列から認証パラメータを除去した結果を返す純粋関数。
 * pathname（base path 含む）と無関係な Query・Fragment を保持する。
 */
export function cleanUrlAuthParams(href: string): CleanedUrl {
  const url = new URL(href)
  let hasAuthParams = false

  // Query
  const rawSearch = url.search.startsWith('?') ? url.search.slice(1) : url.search
  const query = cleanSegments(rawSearch)
  if (query.removedAny) hasAuthParams = true
  const newSearch = query.kept.length > 0 ? `?${query.kept.join('&')}` : ''

  // Fragment
  const rawHash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash
  let newHash = url.hash
  if (rawHash !== '') {
    if (rawHash.startsWith('/')) {
      // ルーター形式: 最初の ? でルート部分と Query 部分に分ける
      const q = rawHash.indexOf('?')
      if (q !== -1) {
        const route = rawHash.slice(0, q)
        const fragQuery = cleanSegments(rawHash.slice(q + 1))
        if (fragQuery.removedAny) {
          hasAuthParams = true
          newHash =
            fragQuery.kept.length > 0 ? `#${route}?${fragQuery.kept.join('&')}` : `#${route}`
        }
      }
      // ? がないルーター形式は全体をルートとして保持する
    } else {
      const frag = cleanSegments(rawHash)
      if (frag.removedAny) {
        hasAuthParams = true
        newHash = frag.kept.length > 0 ? `#${frag.kept.join('&')}` : ''
      }
    }
  }

  const cleaned = `${url.pathname}${newSearch}${newHash}`
  const original = `${url.pathname}${url.search}${url.hash}`
  return { url: cleaned, hasAuthParams, changed: cleaned !== original }
}

/**
 * 現在の URL から認証パラメータを除去し、必要な場合のみ
 * history.replaceState を1回だけ行う。
 * Auth イベント購読・getSession・bootstrap の開始前に呼ぶこと（E4-3）。
 */
export function removeUrlAuthParams(win: Window = window): { hasAuthParams: boolean } {
  const cleaned = cleanUrlAuthParams(win.location.href)
  if (cleaned.changed) {
    win.history.replaceState(win.history.state, '', cleaned.url)
  }
  return { hasAuthParams: cleaned.hasAuthParams }
}
