// レシピ研究所 E4-8: 再設定要求フラグと bootstrap 抑止マーカーの保存
// 正は承認済み設計 v0.4 第5.5節・第6.1節・第6.2節。
// - 保存するのは真偽値と時刻のみ。メールアドレス・code・トークン・
//   ユーザーID・claim 識別子は保存しない。
// - 要求フラグの有効時間は承認済みの30分。定義箇所は本モジュールの
//   PASSWORD_RESET_REQUEST_TTL_MS 1か所に集約する（実リンク期限が
//   30分より短いと確認できた場合は短い方へ合わせる。第6.2節）。
// - 抑止マーカーは時間経過だけでは自動消去しない。作成時刻は
//   表示・切り分け用であり、解消は明示操作等に限る（第5.5節）。

/** 要求フラグの保存キー。 */
export const PASSWORD_RESET_REQUEST_KEY = 'recipe-lab-password-reset-request-v1'

/** bootstrap 抑止マーカーの保存キー。 */
export const BOOTSTRAP_SUPPRESSION_KEY = 'recipe-lab-bootstrap-suppression-v1'

/**
 * 要求フラグの有効時間（承認済み30分）。
 * 実リンク期限が短いと確認できた場合はこの値を短い方へ合わせ、
 * 変更を再レビューへ出すこと（設計第6.2節）。
 */
export const PASSWORD_RESET_REQUEST_TTL_MS = 30 * 60 * 1000

export interface PasswordResetRequest {
  requestedAt: number
}

export interface BootstrapSuppressionMarker {
  createdAt: number
}

export interface PasswordResetStorage {
  readRequest(): PasswordResetRequest | null
  writeRequest(requestedAt: number): void
  clearRequest(): void
  readMarker(): BootstrapSuppressionMarker | null
  writeMarker(createdAt: number): void
  clearMarker(): void
}

/** localStorage の最小形状（モック注入用）。 */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

function parseTimestamp(raw: string | null, field: string): number | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const value = parsed[field]
    if (typeof value === 'number' && Number.isFinite(value)) return value
    return null
  } catch {
    return null
  }
}

/**
 * localStorage 実装。storage を注入した場合はそれを使い、
 * null を明示した場合は保存不可（読み取りは常に null）として扱う。
 * 保存失敗（容量・プライベートモード等）は例外にせず、読み取り側で
 * 「なし」として安全側に倒す。
 */
export function createPasswordResetStorage(
  storage?: StorageLike | null,
): PasswordResetStorage {
  const store = storage === undefined ? defaultStorage() : storage
  return {
    readRequest() {
      if (!store) return null
      const requestedAt = parseTimestamp(
        safeGet(store, PASSWORD_RESET_REQUEST_KEY),
        'requestedAt',
      )
      return requestedAt === null ? null : { requestedAt }
    },
    writeRequest(requestedAt) {
      safeSet(
        store,
        PASSWORD_RESET_REQUEST_KEY,
        JSON.stringify({ v: 1, requestedAt }),
      )
    },
    clearRequest() {
      safeRemove(store, PASSWORD_RESET_REQUEST_KEY)
    },
    readMarker() {
      if (!store) return null
      const createdAt = parseTimestamp(
        safeGet(store, BOOTSTRAP_SUPPRESSION_KEY),
        'createdAt',
      )
      return createdAt === null ? null : { createdAt }
    },
    writeMarker(createdAt) {
      safeSet(
        store,
        BOOTSTRAP_SUPPRESSION_KEY,
        JSON.stringify({ v: 1, createdAt }),
      )
    },
    clearMarker() {
      safeRemove(store, BOOTSTRAP_SUPPRESSION_KEY)
    },
  }
}

function safeGet(store: StorageLike, key: string): string | null {
  try {
    return store.getItem(key)
  } catch {
    return null
  }
}

function safeSet(store: StorageLike | null, key: string, value: string): void {
  if (!store) return
  try {
    store.setItem(key, value)
  } catch {
    // 保存失敗時は読み取り側で「なし」になり、安全側（交換しない）に倒れる。
  }
}

function safeRemove(store: StorageLike | null, key: string): void {
  if (!store) return
  try {
    store.removeItem(key)
  } catch {
    // 消去失敗は次回起動時の再確認で扱う。
  }
}

/**
 * 要求フラグが有効か（存在し、未来時刻でなく、有効時間内）。
 * 未来時刻は時計ずれ・改変の疑いとして期限切れ扱いにする（第6.1節）。
 */
export function isPasswordResetRequestValid(
  request: PasswordResetRequest | null,
  now: number,
): boolean {
  if (request === null) return false
  if (request.requestedAt > now) return false
  return now - request.requestedAt <= PASSWORD_RESET_REQUEST_TTL_MS
}
