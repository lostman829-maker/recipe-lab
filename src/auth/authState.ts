// レシピ研究所 E4-1: 認証状態・初期化状態・エラー分類の基盤
// 正は承認済み詳細設計 v1.5.1 第4.3節（初期化状態機械）と第9.1節（エラー分類）、
// 認証方式設計変更 v1.0（メール＋パスワード、汎用エラー、レート制限案内）。
//
// ここでは型・状態遷移・エラー変換だけを定義する。実際の認証操作
// （signInWithPassword / getSession / onAuthStateChange / signOut）の集約は
// E4-2〜E4-3 の AuthOrchestrator が担う。
//
// 秘密情報の扱い: エラー変換の結果には、入力されたパスワードや
// トークン、Supabase の生応答メッセージを含めない。分類に必要な
// コード・ステータスのみを読み取り、表示文言は固定文言へ変換する。

/** 初期化状態機械の状態（詳細設計 v1.5.1 第4.3節）。 */
export type AuthPhase =
  | 'booting'
  | 'configError'
  | 'signedOut'
  | 'authenticating'
  | 'restoringSession'
  | 'openingDatabase'
  | 'initialSyncing'
  | 'ready'
  | 'readyStale'
  | 'sessionUnverified'
  | 'signingOut'
  | 'bootstrapError'
  | 'fatalDataError'

export const AUTH_PHASES: readonly AuthPhase[] = [
  'booting',
  'configError',
  'signedOut',
  'authenticating',
  'restoringSession',
  'openingDatabase',
  'initialSyncing',
  'ready',
  'readyStale',
  'sessionUnverified',
  'signingOut',
  'bootstrapError',
  'fatalDataError',
]

/**
 * 許可する状態遷移。詳細設計 v1.5.1 第4.3節は13状態の一覧のみで
 * 遷移表自体は規定していないため、本表は第4.4節（統一初期化
 * シーケンス）・第4.4.1節（profiles再試行）・第4.5節（復元時の
 * 分岐、オフライン読み取り専用）・第4.6節（Authイベント）から
 * 導出した実装側の遷移定義である。設計にない遷移を足す場合は
 * 設計変更として扱う。AuthOrchestrator（E4-3）はこの表の範囲で状態を
 * 進める。表にない遷移は設計上の想定外として扱い、単体テストで検出する。
 * 同一状態への遷移（再描画・再試行の開始など）は常に許可する。
 * E4-3追加: 初期化中（restoringSession／openingDatabase／
 * initialSyncing）のログアウト（BOOT-05、第3.8節）に対応するため、
 * これらから signingOut への遷移を許可した。導出定義の変更として
 * レビュー確認対象とする。
 * E4-3 R1修正: fatalDataError画面にもログアウト導線があるため、
 * fatalDataError→signingOut を許可し画面導線と遷移表を一致させた。
 */
export const AUTH_PHASE_TRANSITIONS: Readonly<Record<AuthPhase, readonly AuthPhase[]>> = {
  // 起動直後: 設定不足、セッションなし、セッション復元、認証確認不能のいずれかへ
  booting: ['configError', 'signedOut', 'restoringSession', 'sessionUnverified', 'bootstrapError'],
  // 設定エラーは再読み込み（booting からやり直し）でのみ解消する
  configError: ['booting'],
  signedOut: ['authenticating', 'restoringSession', 'configError'],
  authenticating: ['signedOut', 'restoringSession', 'sessionUnverified', 'bootstrapError'],
  restoringSession: ['openingDatabase', 'signedOut', 'sessionUnverified', 'bootstrapError', 'signingOut'],
  openingDatabase: ['initialSyncing', 'readyStale', 'signedOut', 'bootstrapError', 'fatalDataError', 'signingOut'],
  initialSyncing: ['ready', 'readyStale', 'signedOut', 'bootstrapError', 'fatalDataError', 'signingOut'],
  ready: ['readyStale', 'sessionUnverified', 'signingOut', 'signedOut', 'restoringSession'],
  readyStale: ['ready', 'initialSyncing', 'sessionUnverified', 'signingOut', 'signedOut', 'restoringSession'],
  sessionUnverified: ['ready', 'readyStale', 'signedOut', 'authenticating', 'restoringSession', 'signingOut'],
  signingOut: ['signedOut', 'bootstrapError'],
  bootstrapError: ['booting', 'signedOut', 'restoringSession', 'signingOut'],
  // データ破損等は自動継続しない。復旧案内からの再起動とログアウトのみ
  fatalDataError: ['booting', 'signedOut', 'signingOut'],
}

export function canTransitionAuthPhase(from: AuthPhase, to: AuthPhase): boolean {
  if (from === to) return true
  return AUTH_PHASE_TRANSITIONS[from].includes(to)
}

/** エラー分類（詳細設計 v1.5.1 第9.1節）。 */
export type AuthErrorKind =
  | 'ConfigurationError'
  | 'AuthInputError'
  | 'AuthCredentialError'
  | 'AuthRateLimitError'
  | 'SessionExpiredError'
  | 'SessionUnverified'
  | 'OfflineError'
  | 'ProfileBootstrapError'
  | 'MasterDataError'
  | 'SyncRpcError'
  | 'SyncApplyError'
  | 'SyncAbortedError'
  | 'SessionAbortedError'
  | 'IdempotencyConflictError'
  | 'PermissionError'
  | 'StorageError'
  | 'UnknownError'

export interface ClassifiedAuthError {
  kind: AuthErrorKind
  /** 画面表示用の固定文言。生の例外メッセージや秘密情報は含めない。 */
  message: string
  /** 時間を置く、または入力修正・通信回復で再試行できるか。 */
  retryable: boolean
}

/** 未登録メールと誤パスワードを区別できない汎用メッセージ（設計変更 v1.0）。 */
export const GENERIC_CREDENTIAL_ERROR_MESSAGE =
  'メールアドレスまたはパスワードを確認してください。'

export const RATE_LIMIT_ERROR_MESSAGE =
  '試行回数が上限に達しました。時間を空けてから、もう一度お試しください。'

export const CONFIG_ERROR_MESSAGE = 'アプリが設定されていません。'

const MESSAGES: Readonly<Record<AuthErrorKind, { message: string; retryable: boolean }>> = {
  ConfigurationError: { message: CONFIG_ERROR_MESSAGE, retryable: false },
  AuthInputError: { message: '入力内容を確認してください。', retryable: true },
  AuthCredentialError: { message: GENERIC_CREDENTIAL_ERROR_MESSAGE, retryable: true },
  AuthRateLimitError: { message: RATE_LIMIT_ERROR_MESSAGE, retryable: true },
  SessionExpiredError: { message: 'セッションの有効期限が切れました。再度ログインしてください。', retryable: false },
  SessionUnverified: { message: '認証状態を確認できませんでした。通信状態を確認して、もう一度お試しください。', retryable: true },
  OfflineError: { message: 'オフラインのため通信できませんでした。接続を確認して、もう一度お試しください。', retryable: true },
  ProfileBootstrapError: { message: 'アカウント情報を取得できませんでした。もう一度お試しください。', retryable: true },
  MasterDataError: { message: '分類データを取得できませんでした。', retryable: true },
  SyncRpcError: { message: '同期に失敗しました。もう一度お試しください。', retryable: true },
  SyncApplyError: { message: '同期データの反映に失敗しました。もう一度お試しください。', retryable: true },
  // 中断系はエラーとして表示しない（第9.1節）。文言は空にする。
  SyncAbortedError: { message: '', retryable: true },
  SessionAbortedError: { message: '', retryable: true },
  IdempotencyConflictError: { message: '保存内容が競合しています。下書きを確認してください。', retryable: false },
  PermissionError: { message: 'この操作を行う権限がありません。', retryable: false },
  StorageError: { message: 'ローカルデータを開けませんでした。データを消さずに、復旧方法を確認してください。', retryable: false },
  UnknownError: { message: '予期しないエラーが発生しました。もう一度お試しください。', retryable: true },
}

export function classifiedAuthError(kind: AuthErrorKind): ClassifiedAuthError {
  const entry = MESSAGES[kind]
  return { kind, message: entry.message, retryable: entry.retryable }
}

/** 分類に使う最小限の情報だけを取り出す。メッセージ本文は読まない。 */
interface ErrorLike {
  name?: unknown
  code?: unknown
  status?: unknown
}

function asErrorLike(error: unknown): ErrorLike {
  if (typeof error === 'object' && error !== null) return error as ErrorLike
  return {}
}

/**
 * Supabase Auth 等のエラーを分類へ変換する。
 * - レート制限（HTTP 429 / over_request_rate_limit 等）は認証情報の
 *   正否を漏らさない再試行案内にする。
 * - 認証情報エラー（invalid_credentials 等）は未登録メールと
 *   誤パスワードを区別できない汎用メッセージにする。
 * - 通信エラーは、fetch 失敗と判定できる根拠がある場合のみ
 *   OfflineError とし、サーバー 5xx は SessionUnverified とする。
 *   根拠のない TypeError は UnknownError とする（誤判定回避）。
 * - それ以外は UnknownError とし、生の例外を表示しない。
 */
export function classifyAuthError(error: unknown): ClassifiedAuthError {
  const { name, code, status } = asErrorLike(error)
  const codeText = typeof code === 'string' ? code : ''
  const nameText = typeof name === 'string' ? name : ''
  const statusNum = typeof status === 'number' ? status : undefined

  if (
    statusNum === 429 ||
    codeText === 'over_request_rate_limit' ||
    codeText === 'over_email_send_rate_limit' ||
    codeText === 'over_sms_send_rate_limit'
  ) {
    return classifiedAuthError('AuthRateLimitError')
  }

  if (
    codeText === 'invalid_credentials' ||
    codeText === 'invalid_grant' ||
    nameText === 'AuthInvalidCredentialsError'
  ) {
    return classifiedAuthError('AuthCredentialError')
  }

  if (
    codeText === 'refresh_token_not_found' ||
    codeText === 'refresh_token_already_used' ||
    codeText === 'session_not_found' ||
    codeText === 'session_expired' ||
    nameText === 'AuthSessionMissingError'
  ) {
    return classifiedAuthError('SessionExpiredError')
  }

  if (
    codeText === 'validation_failed' ||
    codeText === 'email_address_invalid' ||
    codeText === 'weak_password'
  ) {
    return classifiedAuthError('AuthInputError')
  }

  // 通信失敗の判定（指摘①対応）。TypeError はプログラミングエラー
  // でも発生するため、名前だけでは OfflineError としない。
  // 根拠のある場合のみオフライン／通信失敗として扱う:
  // - AuthRetryableFetchError は supabase-js (auth-js) が fetch 自体の
  //   失敗時に status 0、サーバー／ゲートウェイの 5xx 応答時にその
  //   ステータスで生成する専用エラーである。status 0 は fetch 失敗
  //   （第9.1節 OfflineError の「fetch失敗」）に一致する。5xx は
  //   サーバー側の失敗でありオフラインではないため、認証確認が
  //   できない SessionUnverified とする。
  // - 素の TypeError は、ブラウザがオフラインを明示している
  //   (navigator.onLine === false) 場合に限り、fetch 失敗の傍証と
  //   して OfflineError とする。それ以外は誤判定を避けて
  //   UnknownError とする。メッセージ本文には依存しない。
  if (nameText === 'AuthRetryableFetchError') {
    if (statusNum === 0) return classifiedAuthError('OfflineError')
    if (statusNum !== undefined && statusNum >= 500) {
      return classifiedAuthError('SessionUnverified')
    }
    return classifiedAuthError('SessionUnverified')
  }
  if (
    nameText === 'TypeError' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine === false
  ) {
    return classifiedAuthError('OfflineError')
  }

  // 第9.1節の残りの分類。発生箇所が分類を確定できる場合は
  // classifiedAuthError(kind) を直接使うのが正であり、ここでは
  // エラー名・コード・ステータスから一意に決まるものだけを拾う。
  if (statusNum === 403 || codeText === '42501') {
    return classifiedAuthError('PermissionError')
  }
  if (nameText === 'VersionError' || nameText === 'QuotaExceededError') {
    return classifiedAuthError('StorageError')
  }
  const kindByName: Partial<Record<string, AuthErrorKind>> = {
    ConfigurationError: 'ConfigurationError',
    ProfileBootstrapError: 'ProfileBootstrapError',
    MasterDataError: 'MasterDataError',
    SyncRpcError: 'SyncRpcError',
    SyncApplyError: 'SyncApplyError',
    SyncAbortedError: 'SyncAbortedError',
    SessionAbortedError: 'SessionAbortedError',
    IdempotencyConflictError: 'IdempotencyConflictError',
    PermissionError: 'PermissionError',
    StorageError: 'StorageError',
    SessionUnverified: 'SessionUnverified',
  }
  const byName = kindByName[nameText]
  if (byName) return classifiedAuthError(byName)

  return classifiedAuthError('UnknownError')
}
