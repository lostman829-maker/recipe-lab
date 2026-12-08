// レシピ研究所 P0-1 データ層：正規化 JSON と冪等性ハッシュ
// 正は詳細設計 v2.5 第2章＋移行 0001_p01_e2.sql の canonicalize_jsonb /
// fn_request_hash。サーバーは {"fn": 関数名, "args": 引数} を正規化して
// SHA-256(hex) を取る。クライアント側は同じ正規化でハッシュを作り、
// E6/E8 での再送前チェック（IDM-09/10）に備える。サーバー自体は
// 受け取った引数から自分でハッシュを計算するため、この値は送信しない。

/**
 * 数値を正準形の文字列にする（v2.5 §2.3：整数は整数表記、小数は末尾
 * ゼロ除去、-0 は 0）。JS の数値はパース時点で 1.0 → 1、100.50 → 100.5
 * になっているため、実質は指数表記の展開と -0 の補正が仕事になる。
 * 分量は numeric(10,3) の範囲を想定する。
 */
export function canonicalNumberText(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error('canonicalNumberText: non-finite number cannot be hashed')
  }
  if (Object.is(value, -0)) return '0'
  if (Number.isInteger(value) && Math.abs(value) < 1e21) return String(value)
  if (Number.isInteger(value)) return BigInt(value).toString()
  const text = String(value)
  if (!/[eE]/.test(text)) return text
  // 指数表記（例：1e-7, 1.25e-5）を小数表記へ展開する。
  const [mantissa, expText] = text.split(/[eE]/)
  const exp = Number(expText)
  const negative = mantissa.startsWith('-')
  const digits = mantissa.replace('-', '').replace('.', '')
  const dotPos = mantissa.replace('-', '').indexOf('.')
  const intDigits = dotPos === -1 ? digits.length : dotPos
  const pointPos = intDigits + exp
  let out: string
  if (pointPos <= 0) {
    out = `0.${'0'.repeat(-pointPos)}${digits}`
  } else if (pointPos >= digits.length) {
    out = digits + '0'.repeat(pointPos - digits.length)
  } else {
    out = `${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`
  }
  out = out.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  return negative ? `-${out}` : out
}

/** JSON 文字列のエスケープ（Postgres jsonb::text と同じ最小限の形）。 */
function escapeJsonString(value: string): string {
  let out = '"'
  for (const ch of value) {
    const code = ch.codePointAt(0) as number
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (ch === '\b') out += '\\b'
    else if (ch === '\f') out += '\\f'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, '0')}`
    else out += ch
  }
  return `${out}"`
}

/** UTF-8 バイト長（jsonb のキー順は「バイト長→バイト順」で決まる）。 */
function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length
}

function compareUtf8(a: string, b: string): number {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  const len = Math.min(ea.length, eb.length)
  for (let i = 0; i < len; i++) {
    if (ea[i] !== eb[i]) return ea[i] - eb[i]
  }
  return ea.length - eb.length
}

/**
 * 値を正規化した JSON 文字列にする。サーバーの canonicalize_jsonb と
 * jsonb::text に合わせる：オブジェクトのキーはバイト長→バイト順で
 * 並べ替え（Postgres jsonb の格納順）、数値は正準形、配列の順序は維持、
 * undefined の値は JSON と同じ扱い（オブジェクトでは除外、配列では null）。
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'null'
  if (typeof value === 'number') return canonicalNumberText(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'string') return escapeJsonString(value)
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    )
    entries.sort(([ka], [kb]) => {
      const lenDiff = utf8Length(ka) - utf8Length(kb)
      return lenDiff !== 0 ? lenDiff : compareUtf8(ka, kb)
    })
    return `{${entries.map(([k, v]) => `${escapeJsonString(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  throw new Error(`canonicalJson: unsupported value of type ${typeof value}`)
}

/** SHA-256（hex）。Web Crypto を使うため async。 */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * 作成系関数の冪等性ハッシュ。サーバーの fn_request_hash と同じ入力
 * {"fn": 関数名, "args": 引数} を正規化して SHA-256 を取る。
 * 関数名はハッシュに含まれるため、同じキーでの関数またぎ（IDM-06）は
 * 内容不一致として検出できる。返値は E6/E8 で create_* 呼び出し時に
 * p_key と一緒に使うためのもので、現時点では UI には配線しない。
 */
export async function requestHash(
  functionName: 'create_recipe' | 'create_recipe_version' | 'create_cooking_record',
  args: unknown,
): Promise<string> {
  return sha256Hex(canonicalJson({ fn: functionName, args }))
}

/** 新しい冪等性キー（uuid）。再送時は同じキーを使い回すこと。 */
export function newRequestKey(): string {
  return crypto.randomUUID()
}
