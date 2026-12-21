// レシピ研究所 E4-3: AuthOrchestrator（認証・初期化の一本化）
// 正は承認済み詳細設計 v1.5.1 第4.4節（統一初期化シーケンス）、
// 第4.4.1節（profiles再試行）、第4.5節（復元時の分岐・オフライン
// 読み取り専用）、第4.6節（Authイベント）、第3.8節（ログアウト）、
// 第6章（uid単位Dexie接続・初期化競合防止）、実装準備計画 v1.7 E4-3。
//
// 責任範囲（E4-3）:
// - 起動順序: URL除去（main.tsxで完了済み）→ onAuthStateChange購読 →
//   getSession()。購読とgetSessionは並行開始しない。
// - 初回ログイン／セッション復元／ユーザー切替を単一の初期化
//   シーケンス（世代無効化 → switchUser → profiles取得 → openUserDb →
//   マスタ取得 → 初回同期 → ready化）
//   へ一本化し、uid／初期化世代単位で重複実行を防ぐ。
// - ログアウト（現在端末のみ、scope:'local'）とteardown。
// - オフライン起動時の読み取り専用暫定表示と、オンライン復帰後の
//   profiles確認。
// E4-5: 同期契機（画面復帰・フォーカス・オンライン復帰・手動同期）を
// SyncControllerへ接続し、Settingsのアカウント／同期／ログアウトを
// 実接続する（第7.4節・第7.5節）。画面復帰とフォーカスは重なるため
// 共通の最終試行時刻で一本化し、短時間の連続実行を抑止する。
// E4-4: DBオープン後に手順7（分類マスタ取得）・手順8（初回同期）・
// 手順9（ready化）を接続する。マスタ取得失敗時は既存マスタ／固定
// マスタで表示を継続し、初回同期失敗時も既存ローカルデータを保持
// したまま readyStale とする（第4.4節手順7〜8）。オフライン暫定
// 表示ではマスタ取得・同期を行わず、オンライン復帰後のprofiles確認
// を経て手順7以降を実行する（第4.5節）。
//
// E4-8: パスワード再設定フロー（承認済み設計v0.4）。再設定モードは
// 13状態へ追加しない独立モードとし、claim・セッション同一性確認・
// bootstrap抑止・サインアウト共通関数をここへ集約する。
//
// 秘密情報: パスワード・トークンを保持・記録しない。セッション
// オブジェクトはuid確定に必要な user.id / user.email のみ読み取る。
// code候補・claimはメモリ内のみで保持し、永続化・記録しない。

import {
  canTransitionAuthPhase,
  classifiedAuthError,
  classifyAuthError,
  type AuthPhase,
  type ClassifiedAuthError,
} from './authState'
import { isValidEmailInput, performSignIn, type SignInResult } from './signIn'
import {
  createWebAuthMutationLock,
  type AuthMutationLock,
} from './authMutationLock'
import {
  BOOTSTRAP_SUPPRESSION_KEY,
  createPasswordResetStorage,
  isPasswordResetRequestValid,
  type PasswordResetStorage,
} from './passwordResetStorage'
import {
  DexieChangeStore,
  DexieDraftStore,
  openUserDb,
  putMasters,
  type RecipeDb,
} from '../data/db'
import {
  WriteCommands,
  createSupabaseWriteTransport,
  type WriteTransport,
} from '../data/writeCommands'
import { SessionAbortedError, SessionManager } from '../data/session'
import {
  ReadRepository,
  validateMasters,
  type MasterSource,
  type Masters,
} from '../data/repository'
import { SyncController } from '../data/syncController'
import {
  SyncClient,
  createSupabaseSyncRpc,
  fetchMasters,
  type SyncCycleResult,
} from '../data/sync'
import type { SupabaseClient } from '@supabase/supabase-js'

/** profiles行。表示名NULLはDB上NULLのまま維持し、画面上でのみ
 * 「未設定」と表示する（2026-12-17ユーザー承認A。自動補完・自動更新なし）。 */
export interface Profile {
  id: string
  displayName: string | null
}

/** 認証済み画面へ渡すユーザーデータ（E4-3時点の範囲）。 */
export interface UserData {
  uid: string
  /** SessionManager世代。非同期結果を画面へ反映する直前の確認に使う。 */
  generation: number
  /** profiles未確認（オフライン暫定表示）の間は null。 */
  profile: Profile | null
  db: RecipeDb
  /** オフライン暫定表示など、書き込み・同期を許可しない状態。 */
  readOnly: boolean
  /** profiles確認（第4.4節手順5）が完了しているか。 */
  profileVerified: boolean
  /** Dexie実データの読み取り層（E4-4）。 */
  repository: ReadRepository
  /** 同期の単一実行・状態管理（E4-4。契機配線はE4-5で接続済み）。 */
  syncController: SyncController
  /** 書き込み共通層（E4-6。フォーム接続はE6／E8）。 */
  writeCommands: WriteCommands
  /** マスタ取得元と取得失敗の分類（サーバー未取得が画面で分かるように）。 */
  dataStatus: {
    masterSource: MasterSource
    masterError: ClassifiedAuthError | null
  }
}

export interface AuthSnapshot {
  phase: AuthPhase
  uid: string | null
  email: string | null
  error: ClassifiedAuthError | null
  userData: UserData | null
  /** ブラウザのオンライン状態（第7.5節の状態表示「オフライン」用）。 */
  online: boolean
  /** パスワード再設定の独立モード状態（設計v0.4第5.2節）。 */
  passwordReset: PasswordResetSnapshot
}

/** 再設定モード（通常の認証フェーズとは独立）。 */
export type PasswordResetMode =
  | 'none'
  | 'exchanging'
  | 'recovery'
  | 'completing'
  | 'suppressed'
  | 'notice'

export interface PasswordResetSnapshot {
  mode: PasswordResetMode
  /** 固定文言のみ（生エラー・コードは含めない）。 */
  message: string | null
  busy: boolean
  /** 更新成功後のサインアウト再試行が可能か。 */
  canRetrySignOut: boolean
}

export const RESET_SENT_MESSAGE =
  '登録されているメールアドレスの場合、再設定用のメールを送信しました。メールを確認してください。'
export const RESET_RATE_LIMIT_MESSAGE =
  'しばらく時間をおいてから、もう一度お試しください。'
export const RESET_GENERIC_FAILURE_MESSAGE =
  'パスワード再設定の手続きを完了できませんでした。最初からやり直してください。'
export const RESET_LOCK_UNAVAILABLE_MESSAGE =
  'このブラウザでは手続きを完了できません。Safariを最新にして、メールのリンクを開き直してください。'
export const RESET_BUSY_MESSAGE = '別のタブで手続き中です。そのタブで完了してください。'
export const RESET_SUPPRESSED_MESSAGE =
  '別のタブでパスワード再設定の手続き中です。そのタブで完了するか、手続きを中断してください。'
export const RESET_COMPLETED_MESSAGE =
  'パスワードを変更しました。新しいパスワードでログインしてください。'
export const RESET_UPDATE_FAILURE_MESSAGE =
  'パスワードを変更できませんでした。もう一度お試しください。'
export const RESET_INPUT_MESSAGE =
  '新しいパスワードは8文字以上で、確認用と一致させてください。'

export type PasswordResetRequestResult =
  | { status: 'sent'; message: string }
  | { status: 'inputError'; message: string }
  | { status: 'rateLimited'; message: string }
  | { status: 'busy'; message: string }
  | { status: 'unavailable'; message: string }
  | { status: 'error'; message: string }

export type PasswordUpdateResult =
  | { status: 'completed'; message: string }
  | { status: 'cancelled' }
  | { status: 'inputError'; message: string }
  | { status: 'error'; message: string }
  | { status: 'signOutRetry'; message: string }
  | { status: 'suppressed'; message: string }
  | { status: 'busy'; message: string }

/** Orchestratorが使うクライアント形状（モック注入用に最小化）。 */
export interface OrchestratorClient {
  auth: {
    getSession(): Promise<{
      data: { session: { user: { id?: string; email?: string | null } } | null }
      error: unknown
    }>
    onAuthStateChange(
      callback: (
        event: string,
        session: { user: { id?: string; email?: string | null } } | null,
      ) => void,
    ): { data: { subscription: { unsubscribe(): void } } }
    resetPasswordForEmail?(
      email: string,
      options: { redirectTo: string },
    ): Promise<{ data: unknown; error: unknown }>
    exchangeCodeForSession?(code: string): Promise<{
      data: { session: { user: { id?: string; email?: string | null } } | null }
      error: unknown
    }>
    updateUser?(attributes: { password: string }): Promise<{
      data: unknown
      error: unknown
    }>
    signInWithPassword(credentials: { email: string; password: string }): Promise<{
      data: { user: { id: string } | null; session: unknown }
      error: unknown
    }>
    signOut(options: { scope: 'local' }): Promise<{ error: unknown }>
  }
  from(table: 'profiles'): {
    select(columns: string): {
      eq(
        column: 'id',
        value: string,
      ): {
        maybeSingle(): Promise<{
          data: { id: string; display_name: string | null } | null
          error: unknown
        }>
      }
    }
  }
}

export interface AuthOrchestratorDeps {
  client: OrchestratorClient
  sessionManager?: SessionManager
  /** DBオープン口（既定はE3のopenUserDb）。テストで差し替え可能。 */
  openDb?: (session: SessionManager, uid: string) => Promise<RecipeDb>
  /** オンライン判定（既定はnavigator.onLine）。 */
  isOnline?: () => boolean
  /** 再試行待機（既定はsetTimeout）。テストで即時化可能。 */
  sleep?: (ms: number) => Promise<void>
  /** teardown直前の下書き保存フック契約（第3.8節。E4では対象画面なし）。 */
  beforeTeardown?: () => Promise<void>
  /** マスタ取得口（既定はfetchMasters）。テストで差し替え可能。 */
  fetchMastersFn?: () => Promise<Masters>
  /** 同期1サイクル実行口（既定はSyncClient.syncCycle）。テストで差し替え可能。 */
  syncRunner?: (db: RecipeDb, uid: string) => Promise<SyncCycleResult>
  /** 現在時刻ms（既定はDate.now）。自動契機の抑止間隔判定用。 */
  now?: () => number
  /** 書き込み通信口（既定はSupabaseクライアント）。テストで差し替え可能。 */
  writeTransport?: WriteTransport
  /** 起動前処理でURLから取り込んだQuery code候補（メモリ内のみ）。 */
  passwordResetCode?: string | null
  /** 認証変更ロック（既定はWeb Locks）。テストで差し替え可能。 */
  authMutationLock?: AuthMutationLock
  /** 要求フラグ／抑止マーカー保存口。テストで差し替え可能。 */
  passwordResetStorage?: PasswordResetStorage
  /** 再設定メールの着地URL（既定は現在の公開URL）。 */
  passwordResetRedirectTo?: string
  /** claim識別子の生成口。テストで差し替え可能。 */
  randomId?: () => string
}

/**
 * 画面復帰・フォーカスによる自動同期の最小間隔（第7.4節「前回試行から
 * 短時間の連続実行を抑止する」）。設計に具体値の規定はないため実装側で
 * 30秒とし、レビュー確認対象とする。手動同期とオンライン復帰は対象外。
 */
export const AUTO_SYNC_MIN_INTERVAL_MS = 30_000

/** 同期契機（第7.4節。初回・書き込み後は別経路）。 */
export type SyncTriggerReason = 'visible' | 'focus' | 'online' | 'manual'

/** profiles再試行間隔（第4.4.1節: 初回＋最大3回、1秒→2秒→4秒）。 */
export const PROFILE_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000]

type SessionLike = { user: { id?: string; email?: string | null } } | null

type ClaimState = 'exchanging' | 'recovery' | 'completing' | 'failed' | 'done'

/**
 * 一時claim（設計v0.4第5.3節）。メモリ内のみで保持し、永続化しない。
 * code・メールアドレス・トークン値は保持しない。
 */
interface PasswordResetClaim {
  claimId: string
  generation: number
  requestedAt: number
  claimedAt: number
  state: ClaimState
  /** 交換結果／同一claimイベントで観測した対象ユーザーID。 */
  observedUid: string | null
  /** 観測したセッションへのメモリ内参照（取得元は交換結果と同一claimイベントのみ）。 */
  sessionRef: SessionLike
  /** 別ユーザーイベント・SIGNED_OUT等で同一性が崩れたか。 */
  identityBroken: boolean
  passwordUpdated: boolean
  finishIntent: 'completed' | 'cancelled'
  /** ロック保持コールバックを終了させる解決関数。 */
  finish: () => void
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status
    return typeof status === 'number' ? status : undefined
  }
  return undefined
}

export class AuthOrchestrator {
  private readonly client: OrchestratorClient
  private readonly sessionManager: SessionManager
  private readonly openDb: (session: SessionManager, uid: string) => Promise<RecipeDb>
  private readonly isOnline: () => boolean
  private readonly sleep: (ms: number) => Promise<void>
  private readonly beforeTeardown?: () => Promise<void>
  private readonly fetchMastersFn: () => Promise<Masters>
  private readonly syncRunner: (db: RecipeDb, uid: string) => Promise<SyncCycleResult>
  private readonly now: () => number
  private readonly writeTransport: WriteTransport
  private readonly resetLock: AuthMutationLock
  private readonly resetStorage: PasswordResetStorage
  private readonly resetRedirectTo: string
  private readonly randomId: () => string
  /** URLから取り込んだcode候補（メモリ内のみ。交換・破棄で消す）。 */
  private codeCandidate: string | null
  private claim: PasswordResetClaim | null = null
  private claimGeneration = 0
  private exchangeInFlight: Promise<void> | null = null
  private sendingReset = false
  /** 自分が呼んだsignOutに伴うSIGNED_OUTでteardownしないための印。 */
  private suppressSignedOutTeardown = false
  /** 画面復帰・フォーカス自動同期の最終試行時刻（共通で一本化）。 */
  private lastAutoSyncAttemptAt: number | null = null
  /** マスタ＋同期の再実行（retrySync）の多重実行防止。 */
  private syncRetryInFlight: Promise<void> | null = null

  private snapshot: AuthSnapshot = {
    phase: 'booting',
    uid: null,
    email: null,
    error: null,
    userData: null,
    online: true,
    passwordReset: { mode: 'none', message: null, busy: false, canRetrySignOut: false },
  }
  private readonly listeners = new Set<() => void>()

  /** Auth初期化世代（第6.3節）。新しい初期化・teardownのたびに進める。 */
  private initGeneration = 0
  /** 実行中の初期化（uid＋世代キー）。重複実行防止用。 */
  private inFlight: { key: string; promise: Promise<void> } | null = null
  private subscription: { unsubscribe(): void } | null = null
  private startPromise: Promise<void> | null = null
  /** uid未確定時のgetSession再実行（多重実行防止用）。 */
  private sessionRetryInFlight: Promise<void> | null = null
  private signingOut = false
  /** イベント処理を直列化するキュー（コールバック内から直接処理しない）。 */
  private eventQueue: Promise<void> = Promise.resolve()

  constructor(deps: AuthOrchestratorDeps) {
    this.client = deps.client
    this.sessionManager = deps.sessionManager ?? new SessionManager()
    this.openDb = deps.openDb ?? openUserDb
    this.isOnline =
      deps.isOnline ??
      (() => typeof navigator === 'undefined' || navigator.onLine !== false)
    this.sleep =
      deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.beforeTeardown = deps.beforeTeardown
    this.now = deps.now ?? (() => Date.now())
    this.resetLock = deps.authMutationLock ?? createWebAuthMutationLock()
    this.resetStorage = deps.passwordResetStorage ?? createPasswordResetStorage()
    this.resetRedirectTo =
      deps.passwordResetRedirectTo ??
      (typeof window !== 'undefined'
        ? `${window.location.origin}${window.location.pathname}`
        : '')
    this.randomId =
      deps.randomId ??
      (() =>
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `${this.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`)
    this.codeCandidate = deps.passwordResetCode ?? null
    this.writeTransport =
      deps.writeTransport ??
      createSupabaseWriteTransport(deps.client as unknown as SupabaseClient)
    this.snapshot = { ...this.snapshot, online: this.isOnline() }
    const supabaseClient = deps.client as unknown as SupabaseClient
    this.fetchMastersFn = deps.fetchMastersFn ?? (() => fetchMasters(supabaseClient))
    this.syncRunner =
      deps.syncRunner ??
      ((db, uid) =>
        new SyncClient({
          rpc: createSupabaseSyncRpc(supabaseClient),
          store: new DexieChangeStore(db),
          session: this.sessionManager,
          uid,
        }).syncCycle())
  }

  getSnapshot = (): AuthSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private setSnapshot(patch: Partial<AuthSnapshot>): void {
    const next = { ...this.snapshot, ...patch }
    // 遷移表（authState.ts）の範囲外は設計上の想定外。状態を壊さず
    // 進めるためここでは止めないが、テストで遷移を検証する。
    void canTransitionAuthPhase(this.snapshot.phase, next.phase)
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }


  private setReset(patch: Partial<PasswordResetSnapshot>): void {
    this.setSnapshot({
      passwordReset: { ...this.snapshot.passwordReset, ...patch },
    })
  }

  private hasSuppressionMarker(): boolean {
    return this.resetStorage.readMarker() !== null
  }

  /**
   * サインアウト共通関数（設計v0.4第5.6節）。SDKのsignOutを呼ぶのは
   * ここだけであり、scopeは引数で受け取らず常に現在の端末のみとする。
   */
  private async signOutLocal(): Promise<boolean> {
    this.suppressSignedOutTeardown = true
    try {
      const result = await this.client.auth.signOut({ scope: 'local' })
      return !result.error
    } catch {
      return false
    } finally {
      this.suppressSignedOutTeardown = false
    }
  }

  /** セッション存在確認（同一性の証明には使わない。第5.5節）。 */
  private async fetchSession(): Promise<SessionLike> {
    const result = await this.client.auth.getSession()
    if (result.error) throw result.error
    return result.data.session
  }

  private async drainEvents(): Promise<void> {
    let queue = this.eventQueue
    await queue
    while (queue !== this.eventQueue) {
      queue = this.eventQueue
      await queue
    }
  }

  /**
   * claimへのセッション観測（取得元は交換結果と同一claimイベントのみ）。
   * 別ユーザーの観測は同一性「不一致」として記録する。
   */
  private observeClaimSession(claim: PasswordResetClaim, session: SessionLike): void {
    const uid = session?.user.id
    if (!uid) {
      claim.identityBroken = true
      return
    }
    if (claim.observedUid === null) {
      claim.observedUid = uid
      claim.sessionRef = session
      return
    }
    if (uid !== claim.observedUid) {
      claim.identityBroken = true
      return
    }
    claim.sessionRef = session
  }

  private claimIdentity(
    claim: PasswordResetClaim,
  ): 'matched' | 'mismatched' | 'unknown' {
    if (claim.identityBroken) return 'mismatched'
    if (claim.observedUid !== null && claim.sessionRef !== null) return 'matched'
    return 'unknown'
  }

  /** claimを破棄してロック保持コールバックを終了させる。 */
  private finishClaim(claim: PasswordResetClaim): void {
    if (this.claim === claim) this.claim = null
    claim.finish()
  }

  /**
   * 同一性不一致・確認不能時の安全中止。updateUserも自動サインアウトも
   * 行わず、マーカーを残して抑止表示へ進む（第5.5節）。
   */
  private finishClaimToSuppressed(claim: PasswordResetClaim): void {
    claim.state = 'failed'
    this.setReset({
      mode: 'suppressed',
      message: RESET_SUPPRESSED_MESSAGE,
      busy: false,
      canRetrySignOut: false,
    })
    this.finishClaim(claim)
  }

  /**
   * storageイベント（別タブのマーカー変化）への対応。新規-1:
   * 起動済みタブでもマーカー検知時点で新規同期・取得を開始せず
   * 抑止表示へ切り替える。マーカー消去時は抑止を解く。
   */
  handleStorageEvent(key: string | null): void {
    if (key !== null && key !== BOOTSTRAP_SUPPRESSION_KEY) return
    if (this.claim) return
    if (this.hasSuppressionMarker()) {
      if (this.snapshot.passwordReset.mode !== 'suppressed') {
        this.setReset({
          mode: 'suppressed',
          message: RESET_SUPPRESSED_MESSAGE,
          busy: false,
          canRetrySignOut: false,
        })
      }
      return
    }
    if (this.snapshot.passwordReset.mode === 'suppressed') {
      this.setReset({ mode: 'none', message: null, busy: false, canRetrySignOut: false })
      if (!this.snapshot.userData && this.snapshot.phase !== 'ready' && this.snapshot.phase !== 'readyStale') {
        this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null })
      }
    }
  }

  /**
   * 起動。購読開始を完了させてからgetSession()を実行する（並行開始
   * しない）。StrictModeの二重Effectや再マウントでも多重初期化しない
   * よう、実行中・完了済みの起動は同じPromiseを返す。stop()後の
   * 再起動では購読だけ張り直し、確定済み状態は再初期化しない。
   */
  start(): Promise<void> {
    if (this.startPromise) return this.startPromise
    this.startPromise = (async () => {
      const { data } = this.client.auth.onAuthStateChange((event, session) => {
        this.enqueueEvent(event, session)
      })
      this.subscription = data.subscription
      if (this.snapshot.phase !== 'booting') return
      // E4-8: code候補がある場合は交換判定を先に行う。交換へ進んだ
      // 場合は再設定モード確定まで、進まなかった場合は通常起動へ接続する。
      if (this.codeCandidate !== null) {
        const code = this.codeCandidate
        this.codeCandidate = null
        const outcome = await this.beginCodeExchange(code)
        if (outcome === 'handled') return
        if (this.snapshot.phase !== 'booting') return
      }
      let session: SessionLike = null
      try {
        session = await this.fetchSession()
      } catch (error) {
        this.handleGetSessionError(error)
        return
      }
      // bootstrap抑止マーカー確認（第5.5節）。マーカーがある間は
      // セッションがあっても業務初期化へ進まない。
      if (this.hasSuppressionMarker()) {
        if (session) {
          this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null })
          this.setReset({
            mode: 'suppressed',
            message: RESET_SUPPRESSED_MESSAGE,
            busy: false,
            canRetrySignOut: false,
          })
          return
        }
        // 新規-2: マーカーあり・セッションなし。ロック保持中に
        // セッション不在を再確認してからマーカーを消去し、ログイン画面へ。
        // 確認なし・ロックなしでは消さない。
        const cleared = await this.cleanupResidualMarker()
        if (cleared) {
          this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
          this.setReset({ mode: 'none', message: null, busy: false, canRetrySignOut: false })
        } else {
          this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null })
          this.setReset({
            mode: 'suppressed',
            message: RESET_SUPPRESSED_MESSAGE,
            busy: false,
            canRetrySignOut: false,
          })
        }
        return
      }
      await this.cleanupExpiredRequest()
      await this.handleSession(session)
    })()
    return this.startPromise
  }

  /**
   * 残留マーカーの掃除（新規-2）。ロック保持中にマーカーとセッション
   * 不在を再確認できた場合だけ消去する。
   */
  private async cleanupResidualMarker(): Promise<boolean> {
    if (!this.resetLock.isAvailable()) return false
    const result = await this.resetLock.runExclusive(async () => {
      if (!this.hasSuppressionMarker()) return true
      let session: SessionLike = null
      try {
        session = await this.fetchSession()
      } catch {
        return false
      }
      if (session) return false
      this.resetStorage.clearMarker()
      return true
    })
    return result.status === 'acquired' && result.value
  }

  /** 期限切れ要求フラグの消去（第6.1節。取得できない場合は持ち越し）。 */
  private async cleanupExpiredRequest(): Promise<void> {
    const request = this.resetStorage.readRequest()
    if (request === null) return
    if (isPasswordResetRequestValid(request, this.now())) return
    if (!this.resetLock.isAvailable()) return
    await this.resetLock.runExclusive(async () => {
      const current = this.resetStorage.readRequest()
      if (current !== null && !isPasswordResetRequestValid(current, this.now())) {
        this.resetStorage.clearRequest()
      }
    })
  }

  /** 購読を解除する（状態・接続は保持。再startで購読だけ張り直す）。 */
  stop(): void {
    this.subscription?.unsubscribe()
    this.subscription = null
    this.startPromise = null
  }

  private handleGetSessionError(error: unknown): void {
    const classified = classifyAuthError(error)
    if (classified.kind === 'SessionExpiredError') {
      // リフレッシュトークン無効等: Dexieと下書きは残しログイン画面へ
      // （AUTH-10）。DBは開かない。再実行時も同様に確定させる。
      this.setSnapshot({
        phase: 'signedOut',
        uid: null,
        email: null,
        userData: null,
        error: classified,
      })
      return
    }
    if (this.snapshot.phase === 'booting') {
      if (classified.kind === 'OfflineError' || !this.isOnline()) {
        this.setSnapshot({ phase: 'sessionUnverified', error: classified })
      } else {
        this.setSnapshot({ phase: 'bootstrapError', error: classified })
      }
      return
    }
    if (
      this.snapshot.phase === 'sessionUnverified' ||
      this.snapshot.phase === 'bootstrapError'
    ) {
      // 再実行も失敗した場合は現在のエラー状態を維持し、再試行導線を
      // 残す（エラー状態同士の遷移を新たに増やさない）。
      this.setSnapshot({ error: classified })
    }
  }

  /**
   * getSession自体の通信失敗でuid未確定のまま sessionUnverified /
   * bootstrapError になった場合の復旧経路。再試行ボタンとオンライン
   * 復帰の両方からここへ接続する。多重実行は1回に束ね、成功後は
   * 通常の handleSession → bootstrap へ接続する。
   */
  private retryGetSession(): Promise<void> {
    if (this.sessionRetryInFlight) return this.sessionRetryInFlight
    const generation = this.initGeneration
    const promise = (async () => {
      let session: SessionLike = null
      try {
        const result = await this.client.auth.getSession()
        if (result.error) throw result.error
        session = result.data.session
      } catch (error) {
        if (generation !== this.initGeneration || this.signingOut) return
        this.handleGetSessionError(error)
        return
      }
      // 再実行中にログイン・切替・ログアウト等で世代が進んだ場合は、
      // 古い結果で現在の状態を上書きしない。
      if (generation !== this.initGeneration || this.signingOut) return
      if (!session) {
        this.setSnapshot({
          phase: 'signedOut',
          uid: null,
          email: null,
          userData: null,
          error: null,
        })
        return
      }
      await this.handleSession(session)
    })().finally(() => {
      if (this.sessionRetryInFlight === promise) this.sessionRetryInFlight = null
    })
    this.sessionRetryInFlight = promise
    return promise
  }

  private enqueueEvent(event: string, session: SessionLike): void {
    // コールバック内から別のSupabase呼び出しを直接開始しない（第4.6節）。
    this.eventQueue = this.eventQueue
      .then(() => this.handleEvent(event, session))
      .catch(() => {
        // 個別イベントの失敗でキューを止めない。状態は各処理で確定する。
      })
  }

  private async handleEvent(event: string, session: SessionLike): Promise<void> {
    // E4-8: claim保持中は認証イベントを通常初期化へ流さず、同一claimの
    // 観測として記録する（第5.3節）。bootstrap・同期は開始しない。
    const claim = this.claim
    if (claim) {
      switch (event) {
        case 'PASSWORD_RECOVERY':
        case 'SIGNED_IN':
        case 'INITIAL_SESSION':
        case 'TOKEN_REFRESHED':
        case 'USER_UPDATED':
          if (session) this.observeClaimSession(claim, session)
          return
        case 'SIGNED_OUT':
          if (this.suppressSignedOutTeardown) return
          // claim対象セッションの失効か確定できないため同一性不一致とし、
          // updateUser・自動サインアウトを行わず抑止表示へ（第5.5節）。
          claim.identityBroken = true
          if (claim.state === 'recovery' || claim.state === 'completing') {
            this.finishClaimToSuppressed(claim)
          }
          return
        default:
          return
      }
    }
    switch (event) {
      case 'INITIAL_SESSION':
      case 'SIGNED_IN':
        if (this.hasSuppressionMarker()) {
          // マーカーがある間はbootstrapを開始しない（第5.5節）。
          if (this.snapshot.passwordReset.mode !== 'suppressed') {
            this.setReset({
              mode: 'suppressed',
              message: RESET_SUPPRESSED_MESSAGE,
              busy: false,
              canRetrySignOut: false,
            })
          }
          return
        }
        await this.handleSession(session)
        return
      case 'TOKEN_REFRESHED': {
        if (this.hasSuppressionMarker()) return
        const uid = session?.user.id
        if (!uid) return
        if (uid !== this.snapshot.uid) {
          await this.handleSession(session)
          return
        }
        // 同一uid: DB再接続・画面再構築はしない（AUTH-09）。
        // 認証確認待ち（オフライン暫定表示）なら再確認を試みる。
        if (this.snapshot.userData && !this.snapshot.userData.profileVerified) {
          await this.bootstrap(uid, session?.user.email ?? null, { reuseDb: true })
        }
        return
      }
      case 'USER_UPDATED': {
        if (this.hasSuppressionMarker()) return
        const uid = session?.user.id
        if (!uid || uid !== this.snapshot.uid) return
        if (this.snapshot.userData?.profileVerified) {
          await this.refreshProfile(uid)
        }
        return
      }
      case 'SIGNED_OUT':
        if (this.signingOut || this.suppressSignedOutTeardown) return
        if (this.snapshot.passwordReset.mode === 'suppressed' && this.hasSuppressionMarker()) {
          return
        }
        await this.teardownToSignedOut(null)
        return
      case 'PASSWORD_RECOVERY':
        // claimなしのイベントでは再設定モード・bootstrapへ入らず、
        // 自動サインアウトもしない（第5.3節）。
        if (this.hasSuppressionMarker()) {
          this.setReset({
            mode: 'suppressed',
            message: RESET_SUPPRESSED_MESSAGE,
            busy: false,
            canRetrySignOut: false,
          })
          return
        }
        if (this.snapshot.phase === 'booting') {
          this.setSnapshot({ phase: 'signedOut', uid: null, userData: null })
        }
        return
      default:
        return
    }
  }

  /**
   * セッション確定の入口（getSession結果・INITIAL_SESSION・SIGNED_IN・
   * ログイン成功応答が競合しても初期化は一度だけ）。
   */
  private async handleSession(session: SessionLike): Promise<void> {
    if (!session) {
      if (this.signingOut) return
      if (
        this.snapshot.phase === 'booting' ||
        this.snapshot.phase === 'restoringSession'
      ) {
        this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null })
      }
      return
    }
    if (this.claim || this.hasSuppressionMarker()) return
    const uid = session.user.id
    if (!uid) return
    const email = session.user.email ?? null
    if (uid === this.snapshot.uid && this.snapshot.userData?.profileVerified) {
      return // 既に同じuidで初期化済み。再初期化しない。
    }
    await this.bootstrap(uid, email, {})
  }

  /**
   * 統一初期化シーケンス（第4.4節手順2〜6。手順7〜9のマスタ・同期・
   * ready化はE4-4）。オフライン時は第4.5節のオフラインシーケンス
   * （profiles確認を後回しにし読み取り専用で開く）。
   */
  private bootstrap(
    uid: string,
    email: string | null,
    options: { reuseDb?: boolean },
  ): Promise<void> {
    const key = `${uid}:${this.initGeneration + 1}:${options.reuseDb ? 'reuse' : 'full'}`
    if (this.inFlight && this.inFlight.key.startsWith(`${uid}:`)) {
      return this.inFlight.promise
    }
    const generation = ++this.initGeneration
    const promise = this.runBootstrap(uid, email, generation, options).finally(() => {
      if (this.inFlight?.key === key) this.inFlight = null
    })
    this.inFlight = { key, promise }
    return promise
  }

  private isStale(generation: number, uid: string): boolean {
    return generation !== this.initGeneration || this.snapshot.uid !== uid
  }

  private async runBootstrap(
    uid: string,
    email: string | null,
    generation: number,
    options: { reuseDb?: boolean },
  ): Promise<void> {
    const reuseDb =
      options.reuseDb === true &&
      this.snapshot.uid === uid &&
      this.snapshot.userData !== null
    const existingDb = reuseDb ? this.snapshot.userData?.db : undefined

    // 手順2〜4: 世代無効化（initGeneration更新済み）、旧画面・メモリ
    // 状態の破棄（userDataを外す。key={uid}再マウントはApp側）、
    // switchUserで旧接続を閉じる（close完了を待つ）。旧ユーザーの
    // SyncControllerは新規受付を止める（第4.4節手順2）。
    this.snapshot.userData?.syncController.stop()
    this.snapshot.userData?.writeCommands.stop()
    this.lastAutoSyncAttemptAt = null
    this.setSnapshot({
      phase: 'restoringSession',
      uid,
      email,
      error: null,
      userData: reuseDb ? this.snapshot.userData : null,
    })
    try {
      await this.sessionManager.switchUser(uid)
    } catch {
      // close失敗でも初期化は止めない（旧接続参照は破棄済み）。
    }
    if (this.isStale(generation, uid)) return

    const online = this.isOnline()
    let profile: Profile | null = null
    if (online) {
      // 手順5: profiles取得（第4.4.1節の再試行仕様）。
      const result = await this.fetchProfileWithRetry(uid, generation)
      if (this.isStale(generation, uid)) return
      if (result.status === 'sessionLost') {
        await this.teardownToSignedOut(result.error)
        return
      }
      if (result.status === 'error') {
        this.setSnapshot({ phase: 'bootstrapError', error: result.error, userData: null })
        return
      }
      profile = result.profile
    }

    // 手順6: openUserDb（オフライン暫定表示でも同じ防御を通す）。
    this.setSnapshot({ phase: 'openingDatabase' })
    let db: RecipeDb
    try {
      db = existingDb ?? (await this.openDb(this.sessionManager, uid))
    } catch (error) {
      if (error instanceof SessionAbortedError || this.isStale(generation, uid)) {
        return // 古い処理の正常な破棄。エラー画面に出さない。
      }
      const classified = classifyAuthError(error)
      this.setSnapshot({
        phase: classified.kind === 'StorageError' ? 'fatalDataError' : 'bootstrapError',
        error: classified,
        userData: null,
      })
      return
    }
    if (this.isStale(generation, uid)) return

    const verified = online && profile !== null
    const repository = new ReadRepository(db)
    const syncController = new SyncController({
      uid,
      generation: this.sessionManager.generation,
      runCycle: () => this.syncRunner(db, uid),
      // 抑止条件（第7.4節）: プロフィール確認前・オフラインでは開始しない。
      canSync: () =>
        this.snapshot.uid === uid &&
        this.snapshot.userData?.profileVerified === true &&
        this.isOnline() &&
        !this.signingOut &&
        this.claim === null &&
        !this.hasSuppressionMarker(),
    })
    const writeCommands = new WriteCommands({
      uid,
      generation: this.sessionManager.generation,
      transport: this.writeTransport,
      // 受付条件（第7.7節手順1）: プロフィール確認済み・ログアウト中で
      // なく、現在のuidと一致する場合だけ。オフラインはWriteCommands側で
      // 下書き保持へ分岐する。
      canWrite: () =>
        this.snapshot.uid === uid &&
        this.snapshot.userData?.profileVerified === true &&
        !this.signingOut &&
        this.claim === null &&
        !this.hasSuppressionMarker(),
      isOnline: () => this.isOnline(),
      isCurrent: () =>
        generation === this.initGeneration &&
        this.snapshot.uid === uid &&
        !this.signingOut,
      // 書き込み成功後の同期（第7.4節）。結果はready判定へも反映する。
      requestSync: async () => {
        const state = await syncController.requestSync('write')
        this.applySyncOutcome(uid, generation, state.status)
        return state
      },
      draftStore: new DexieDraftStore(db),
    })
    const userData: UserData = {
      uid,
      generation: this.sessionManager.generation,
      profile,
      db,
      readOnly: !verified,
      profileVerified: verified,
      repository,
      syncController,
      writeCommands,
      dataStatus: { masterSource: 'fixed', masterError: null },
    }

    if (!verified) {
      // オフライン暫定表示（第4.5節）。マスタ取得・初回同期は行わず、
      // 既存Dexieマスタ（なければ固定マスタ）で読み取り専用表示する。
      const { source } = await repository.getMasters().catch(() => ({
        source: 'fixed' as const,
      }))
      if (this.isStale(generation, uid)) return
      userData.dataStatus = { masterSource: source, masterError: null }
      this.setSnapshot({ phase: 'readyStale', error: null, userData })
      return
    }

    // 手順7〜8の前にuserDataを公開し、Homeの骨格と既存ローカル
    // データを先行表示する（第4.4節手順8、UI-E4-05）。
    this.setSnapshot({ phase: 'initialSyncing', error: null, userData })
    await this.runMastersAndSync(uid, generation, userData)
  }

  /**
   * 手順7（分類マスタ取得）・手順8（初回同期）・手順9（ready化）。
   * マスタ取得失敗時は既存マスタ／固定マスタで継続し、必須コードが
   * 欠けた応答で既存マスタを上書きしない。同期失敗時も既存データは
   * 消さず readyStale とする。
   */
  private async runMastersAndSync(
    uid: string,
    generation: number,
    userData: UserData,
  ): Promise<void> {
    const { db, repository, syncController } = userData
    let masterSource: MasterSource = 'fixed'
    let masterError: ClassifiedAuthError | null = null
    try {
      const masters = await this.fetchMastersFn()
      if (this.isStale(generation, uid)) return
      if (!validateMasters(masters)) {
        // 必須コード欠落・重複時は既存ローカル値を上書きしない（BOOT-09）。
        throw Object.assign(new Error('master validation failed'), {
          name: 'MasterDataError',
        })
      }
      await putMasters(db, masters)
      if (this.isStale(generation, uid)) return
      masterSource = 'server'
    } catch {
      if (this.isStale(generation, uid)) return
      masterError = classifiedAuthError('MasterDataError')
      const existing = await repository.getMasters().catch(() => null)
      if (this.isStale(generation, uid)) return
      // 既存マスタがあればそれを使い、なければ固定マスタで継続する
      // （BOOT-07／BOOT-08。サーバーマスタ未取得と分かるよう区別する）。
      masterSource = existing?.source ?? 'fixed'
    }
    userData.dataStatus = { masterSource, masterError }
    if (this.snapshot.userData === userData) {
      this.setSnapshot({ userData: { ...userData } })
    }

    const syncState = await syncController.requestSync('initial')
    if (this.isStale(generation, uid)) return
    // 手順9 ready化: 同期成功かつマスタ取得成功でready、それ以外は
    // 既存ローカルデータを保持したままreadyStale（再試行可能）。
    this.setSnapshot({
      phase:
        syncState.status === 'success' && masterError === null
          ? 'ready'
          : 'readyStale',
      error: null,
    })
  }

  /**
   * マスタ取得＋同期の再試行（Homeの同期エラーからの再試行、UI-E4-06）。
   * 多重実行は1回に束ねる。
   */
  async retrySync(): Promise<void> {
    const { uid, userData } = this.snapshot
    if (!uid || !userData?.profileVerified || this.signingOut) return
    if (this.claim || this.hasSuppressionMarker()) return
    if (this.syncRetryInFlight) return this.syncRetryInFlight
    const generation = this.initGeneration
    const promise = (async () => {
      this.setSnapshot({ phase: 'initialSyncing', error: null })
      await this.runMastersAndSync(uid, generation, userData)
    })().finally(() => {
      if (this.syncRetryInFlight === promise) this.syncRetryInFlight = null
    })
    this.syncRetryInFlight = promise
    return promise
  }

  /**
   * 同期のみ実行した後のready／readyStale判定（手順9と同じ基準:
   * 同期成功かつマスタ取得成功でready）。初期化中・切替中は触らない。
   */
  private applySyncOutcome(
    uid: string,
    generation: number,
    status: string,
  ): void {
    if (generation !== this.initGeneration || this.signingOut) return
    if (this.snapshot.uid !== uid || !this.snapshot.userData) return
    if (this.snapshot.phase !== 'ready' && this.snapshot.phase !== 'readyStale') {
      return
    }
    const masterOk = this.snapshot.userData.dataStatus.masterError === null
    this.setSnapshot({
      phase: status === 'success' && masterOk ? 'ready' : 'readyStale',
      error: null,
    })
  }

  /**
   * 手動同期（Settings／同期状態表示のボタン、第7.4節）。
   * マスタ取得に失敗している場合はマスタ再取得＋同期（retrySync）、
   * それ以外は同期のみ実行する。連打はSyncControllerが単一実行＋
   * 終了後1回だけ再実行へ集約する（LIVE-12）。オフライン・認証
   * 確認前・ログアウト中は開始しない（UI-E4-08）。
   */
  async manualSync(): Promise<void> {
    const { uid, userData, phase } = this.snapshot
    if (!uid || !userData?.profileVerified || this.signingOut) return
    if (this.claim || this.hasSuppressionMarker()) return
    if (!this.isOnline()) return
    if (phase !== 'ready' && phase !== 'readyStale') return
    if (userData.dataStatus.masterError !== null) {
      await this.retrySync()
      return
    }
    const generation = this.initGeneration
    const state = await userData.syncController.requestSync('manual')
    this.applySyncOutcome(uid, generation, state.status)
  }

  /**
   * 自動契機（画面復帰・フォーカス）の同期（第7.4節、LIVE-11）。
   * 両契機は共通の最終試行時刻で一本化し、最小間隔内の連続発生と
   * 同期実行中の追加要求は抑止する（自動契機では再実行を予約しない。
   * 同期失敗後の再試行は手動・オンライン復帰・間隔経過後の画面復帰で
   * 行い、自動無限リトライはしない）。
   */
  async handleSyncTrigger(reason: 'visible' | 'focus'): Promise<void> {
    const { uid, userData, phase } = this.snapshot
    if (!uid || !userData?.profileVerified || this.signingOut) return
    if (this.claim || this.hasSuppressionMarker()) return
    if (!this.isOnline()) return
    if (phase !== 'ready' && phase !== 'readyStale') return
    if (userData.syncController.getState().status === 'syncing') return
    if (this.syncRetryInFlight) return
    const now = this.now()
    if (
      this.lastAutoSyncAttemptAt !== null &&
      now - this.lastAutoSyncAttemptAt < AUTO_SYNC_MIN_INTERVAL_MS
    ) {
      return
    }
    this.lastAutoSyncAttemptAt = now
    if (userData.dataStatus.masterError !== null) {
      await this.retrySync()
      return
    }
    const generation = this.initGeneration
    const state = await userData.syncController.requestSync(reason)
    this.applySyncOutcome(uid, generation, state.status)
  }

  /** オフライン遷移（状態表示用。同期・書き込み操作は無効化する）。 */
  handleOffline(): void {
    if (this.snapshot.online) this.setSnapshot({ online: false })
  }

  private async fetchProfileWithRetry(
    uid: string,
    generation: number,
  ): Promise<
    | { status: 'ok'; profile: Profile }
    | { status: 'sessionLost'; error: ClassifiedAuthError }
    | { status: 'error'; error: ClassifiedAuthError }
  > {
    for (let attempt = 0; ; attempt++) {
      let data: { id: string; display_name: string | null } | null = null
      let error: unknown = null
      try {
        const result = await this.client
          .from('profiles')
          .select('id, display_name')
          .eq('id', uid)
          .maybeSingle()
        data = result.data
        error = result.error
      } catch (caught) {
        error = caught
      }
      if (generation !== this.initGeneration) {
        return { status: 'error', error: classifiedAuthError('SessionAbortedError') }
      }
      if (!error && data) {
        if (data.id !== uid) {
          // 自分の行以外が返るのは設定異常。推測で進めない。
          return { status: 'error', error: classifiedAuthError('ProfileBootstrapError') }
        }
        return { status: 'ok', profile: { id: data.id, displayName: data.display_name } }
      }
      const status = errorStatus(error)
      if (status === 401 || status === 403) {
        // 再試行しない。セッション喪失・認証エラーとして扱う（第4.4.1節）。
        return {
          status: 'sessionLost',
          error: classifiedAuthError(
            status === 401 ? 'SessionExpiredError' : 'PermissionError',
          ),
        }
      }
      const retryable =
        !error || // 行0件（トリガー作成直後を含む）
        status === undefined || // ネットワークエラー等
        status >= 500
      if (!retryable) {
        return { status: 'error', error: classifiedAuthError('ProfileBootstrapError') }
      }
      if (attempt >= PROFILE_RETRY_DELAYS_MS.length) {
        return { status: 'error', error: classifiedAuthError('ProfileBootstrapError') }
      }
      await this.sleep(PROFILE_RETRY_DELAYS_MS[attempt])
      if (generation !== this.initGeneration) {
        return { status: 'error', error: classifiedAuthError('SessionAbortedError') }
      }
    }
  }

  /** USER_UPDATED時のプロフィール表示情報だけの再取得（DBは触らない）。 */
  private async refreshProfile(uid: string): Promise<void> {
    const generation = this.initGeneration
    const result = await this.fetchProfileWithRetry(uid, generation)
    if (result.status !== 'ok') return
    if (this.snapshot.uid !== uid || !this.snapshot.userData) return
    this.setSnapshot({
      userData: { ...this.snapshot.userData, profile: result.profile },
    })
  }

  /**
   * 再設定メール送信（第5.1・6.1・7.1節）。ロック取得後に送信し、
   * 成功応答の場合だけ要求フラグを作成・上書きする。ロック取得失敗時は
   * 送信自体を開始せず、既存フラグも変更しない。
   */
  async requestPasswordReset(emailInput: string): Promise<PasswordResetRequestResult> {
    if (!isValidEmailInput(emailInput)) {
      return { status: 'inputError', message: 'メールアドレスを確認してください。' }
    }
    if (this.claim || this.sendingReset || this.signingOut || this.snapshot.phase === 'authenticating') {
      return { status: 'busy', message: RESET_BUSY_MESSAGE }
    }
    if (this.hasSuppressionMarker()) {
      this.setReset({ mode: 'suppressed', message: RESET_SUPPRESSED_MESSAGE, busy: false, canRetrySignOut: false })
      return { status: 'busy', message: RESET_SUPPRESSED_MESSAGE }
    }
    if (!this.resetLock.isAvailable() || !this.client.auth.resetPasswordForEmail) {
      return { status: 'unavailable', message: RESET_LOCK_UNAVAILABLE_MESSAGE }
    }
    const email = emailInput.trim()
    this.sendingReset = true
    this.setReset({ busy: true })
    try {
      const result = await this.resetLock.runExclusive(async (): Promise<PasswordResetRequestResult> => {
        if (this.hasSuppressionMarker()) {
          return { status: 'busy', message: RESET_SUPPRESSED_MESSAGE }
        }
        let existing: SessionLike = null
        try {
          existing = await this.fetchSession()
        } catch {
          // セッション不在を確認できていない。確認不能を不在と同一視せず、
          // 送信もフラグ作成・上書きも行わずに安全中止する。
          return { status: 'error', message: RESET_GENERIC_FAILURE_MESSAGE }
        }
        if (existing) {
          return { status: 'busy', message: RESET_BUSY_MESSAGE }
        }
        let response: { data: unknown; error: unknown }
        try {
          response = await this.client.auth.resetPasswordForEmail!(email, {
            redirectTo: this.resetRedirectTo,
          })
        } catch (error) {
          response = { data: null, error }
        }
        if (response.error) {
          const status = errorStatus(response.error)
          const code =
            typeof response.error === 'object' && response.error !== null && 'code' in response.error
              ? String((response.error as { code?: unknown }).code ?? '')
              : ''
          if (status === 429 || code.includes('rate_limit')) {
            return { status: 'rateLimited', message: RESET_RATE_LIMIT_MESSAGE }
          }
          // 成否・登録有無を区別できない汎用文言。フラグは作成しない。
          return { status: 'error', message: RESET_SENT_MESSAGE }
        }
        this.resetStorage.writeRequest(this.now())
        return { status: 'sent', message: RESET_SENT_MESSAGE }
      })
      if (result.status !== 'acquired') {
        return result.status === 'unavailable'
          ? { status: 'unavailable', message: RESET_LOCK_UNAVAILABLE_MESSAGE }
          : { status: 'busy', message: RESET_BUSY_MESSAGE }
      }
      return result.value
    } finally {
      this.sendingReset = false
      this.setReset({ busy: false })
    }
  }

  /**
   * code交換の開始（第5.5・6節）。戻り値は 'handled'（再設定側で
   * 確定済み。bootstrapしない）か 'continue'（通常起動へ接続）。
   * ロックは再設定モード中も保持し、完了・キャンセル・後始末まで解放しない。
   */
  private beginCodeExchange(code: string): Promise<'handled' | 'continue'> {
    if (this.exchangeInFlight) {
      return this.exchangeInFlight.then(() => 'handled' as const)
    }
    let determined!: (outcome: 'handled' | 'continue') => void
    const determinedPromise = new Promise<'handled' | 'continue'>((resolve) => {
      determined = resolve
    })
    let codeValue: string | null = code
    const flow = (async () => {
      if (!this.resetLock.isAvailable() || !this.client.auth.exchangeCodeForSession) {
        codeValue = null
        this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
        this.setReset({ mode: 'notice', message: RESET_LOCK_UNAVAILABLE_MESSAGE, busy: false, canRetrySignOut: false })
        determined('handled')
        return
      }
      const result = await this.resetLock.runExclusive(async () => {
        const candidate = codeValue
        codeValue = null
        if (candidate === null) {
          determined('handled')
          return
        }
        await this.exchangeUnderLock(candidate, determined)
      })
      if (result.status !== 'acquired') {
        // フラグは消費していない。code候補は破棄する。
        codeValue = null
        this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
        if (this.hasSuppressionMarker()) {
          this.setReset({ mode: 'suppressed', message: RESET_SUPPRESSED_MESSAGE, busy: false, canRetrySignOut: false })
        } else {
          this.setReset({ mode: 'notice', message: RESET_BUSY_MESSAGE, busy: false, canRetrySignOut: false })
        }
        determined('handled')
      }
    })().finally(() => {
      if (this.exchangeInFlight === flow) this.exchangeInFlight = null
    })
    this.exchangeInFlight = flow
    return determinedPromise
  }

  /** ロック保持中の再確認・消費・claim作成・交換・判定（第5.5節手順）。 */
  private async exchangeUnderLock(
    code: string,
    determined: (outcome: 'handled' | 'continue') => void,
  ): Promise<void> {
    // 手順2: 抑止マーカーがある場合は交換を開始しない。フラグは消さない。
    if (this.hasSuppressionMarker()) {
      this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
      this.setReset({ mode: 'suppressed', message: RESET_SUPPRESSED_MESSAGE, busy: false, canRetrySignOut: false })
      determined('handled')
      return
    }
    // 手順3: 既存セッションがある場合は通常起動を継続し、フラグを消去する。
    let existing: SessionLike = null
    try {
      existing = await this.fetchSession()
    } catch {
      // セッション不在を確認できていない。確認不能を不在と同一視せず、
      // 交換もフラグ消費・消去もマーカー作成も行わずに安全中止する。
      this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
      this.setReset({ mode: 'notice', message: RESET_GENERIC_FAILURE_MESSAGE, busy: false, canRetrySignOut: false })
      determined('handled')
      return
    }
    if (existing) {
      this.resetStorage.clearRequest()
      determined('continue')
      return
    }
    // 手順4: 要求フラグの有効性確認。満たさなければ交換しない。
    const request = this.resetStorage.readRequest()
    if (!isPasswordResetRequestValid(request, this.now())) {
      if (request !== null) this.resetStorage.clearRequest()
      this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
      this.setReset({ mode: 'notice', message: RESET_GENERIC_FAILURE_MESSAGE, busy: false, canRetrySignOut: false })
      determined('handled')
      return
    }
    // 手順5: マーカー作成→フラグ消費→claim作成（ロック保持中）。
    const requestedAt = (request as { requestedAt: number }).requestedAt
    this.resetStorage.writeMarker(this.now())
    this.resetStorage.clearRequest()
    let finish!: () => void
    const finished = new Promise<void>((resolve) => {
      finish = resolve
    })
    const claim: PasswordResetClaim = {
      claimId: this.randomId(),
      generation: ++this.claimGeneration,
      requestedAt,
      claimedAt: this.now(),
      state: 'exchanging',
      observedUid: null,
      sessionRef: null,
      identityBroken: false,
      passwordUpdated: false,
      finishIntent: 'completed',
      finish,
    }
    this.claim = claim
    this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
    this.setReset({ mode: 'exchanging', message: null, busy: true, canRetrySignOut: false })

    // 手順6: 交換は1回だけ。判定はclaim照合で行う（第5.3節）。
    let exchangeSession: SessionLike = null
    let exchangeError: unknown = null
    try {
      const response = await this.client.auth.exchangeCodeForSession!(code)
      exchangeSession = response.data.session
      exchangeError = response.error
    } catch (error) {
      exchangeError = error
    }
    await this.drainEvents()
    if (this.claim !== claim) {
      // 世代不一致の旧結果は遷移・操作に使わない。
      determined('handled')
      return
    }

    if (exchangeError || !exchangeSession) {
      await this.handleExchangeFailure(claim)
      determined('handled')
      return
    }
    this.observeClaimSession(claim, exchangeSession)
    if (this.claimIdentity(claim) !== 'matched') {
      // 不一致・確認不能: updateUserも自動サインアウトもしない。
      this.finishClaimToSuppressed(claim)
      determined('handled')
      return
    }
    claim.state = 'recovery'
    this.setReset({ mode: 'recovery', message: null, busy: false, canRetrySignOut: false })
    determined('handled')
    // 再設定モード中もロックを保持する。完了・キャンセル・後始末で解放。
    await finished
  }

  /** 交換失敗時の後始末（第5.5節の同一性確認規則）。 */
  private async handleExchangeFailure(claim: PasswordResetClaim): Promise<void> {
    claim.state = 'failed'
    const identity = this.claimIdentity(claim)
    if (identity === 'matched') {
      // 先行イベントで成立したclaim対象セッションだけを破棄する。
      const signedOut = await this.signOutLocal()
      let remaining: SessionLike = null
      try {
        remaining = await this.fetchSession()
      } catch {
        remaining = null
      }
      if (signedOut && !remaining) {
        this.resetStorage.clearMarker()
        this.setReset({ mode: 'notice', message: RESET_GENERIC_FAILURE_MESSAGE, busy: false, canRetrySignOut: false })
      } else {
        this.setReset({ mode: 'suppressed', message: RESET_SUPPRESSED_MESSAGE, busy: false, canRetrySignOut: false })
      }
      this.finishClaim(claim)
      return
    }
    if (identity === 'mismatched') {
      this.finishClaimToSuppressed(claim)
      return
    }
    // 未観測: セッション自体がなければマーカーを消して再送案内。
    // 残っている場合は別タブの成功セッションの可能性があるため
    // 自動サインアウトせず抑止表示へ。
    let remaining: SessionLike = null
    let fetchFailed = false
    try {
      remaining = await this.fetchSession()
    } catch {
      fetchFailed = true
    }
    if (!fetchFailed && !remaining) {
      this.resetStorage.clearMarker()
      this.setReset({ mode: 'notice', message: RESET_GENERIC_FAILURE_MESSAGE, busy: false, canRetrySignOut: false })
      this.finishClaim(claim)
      return
    }
    this.finishClaimToSuppressed(claim)
  }

  /**
   * 新パスワード確定（第7.2節）。同一性「一致確認済み」の場合だけ
   * updateUserを呼ぶ。成功後は現在の端末のみサインアウトして
   * ログイン画面へ戻す。
   */
  async updatePassword(password: string, confirmation: string): Promise<PasswordUpdateResult> {
    if (password.length < 8 || password !== confirmation) {
      return { status: 'inputError', message: RESET_INPUT_MESSAGE }
    }
    const claim = this.claim
    if (!claim || claim.state !== 'recovery') {
      return { status: 'busy', message: RESET_BUSY_MESSAGE }
    }
    if (!this.client.auth.updateUser) {
      return { status: 'error', message: RESET_UPDATE_FAILURE_MESSAGE }
    }
    await this.drainEvents()
    if (this.claim !== claim) {
      return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
    }
    if (this.claimIdentity(claim) !== 'matched') {
      this.finishClaimToSuppressed(claim)
      return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
    }
    claim.state = 'completing'
    claim.finishIntent = 'completed'
    this.setReset({ mode: 'completing', message: null, busy: true, canRetrySignOut: false })
    let response: { data: unknown; error: unknown }
    try {
      response = await this.client.auth.updateUser({ password })
    } catch (error) {
      response = { data: null, error }
    }
    if (response.error) {
      const status = errorStatus(response.error)
      if (status === 401 || status === 403) {
        // セッション失効: 同一性確認済みのため後始末して再送案内へ。
        const signedOut = await this.signOutLocal()
        let remaining: SessionLike = null
        try {
          remaining = await this.fetchSession()
        } catch {
          remaining = null
        }
        if (signedOut && !remaining) {
          this.resetStorage.clearMarker()
          this.setReset({ mode: 'notice', message: RESET_GENERIC_FAILURE_MESSAGE, busy: false, canRetrySignOut: false })
          this.finishClaim(claim)
          return { status: 'error', message: RESET_GENERIC_FAILURE_MESSAGE }
        }
        this.finishClaimToSuppressed(claim)
        return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
      }
      claim.state = 'recovery'
      this.setReset({ mode: 'recovery', message: RESET_UPDATE_FAILURE_MESSAGE, busy: false, canRetrySignOut: false })
      return { status: 'error', message: RESET_UPDATE_FAILURE_MESSAGE }
    }
    claim.passwordUpdated = true
    return this.completeClaimSignOut(claim)
  }

  /** 再設定キャンセル（同一性確認済みの場合だけサインアウト）。 */
  async cancelPasswordReset(): Promise<PasswordUpdateResult> {
    const claim = this.claim
    if (!claim || claim.state !== 'recovery') {
      return { status: 'busy', message: RESET_BUSY_MESSAGE }
    }
    await this.drainEvents()
    if (this.claim !== claim) {
      return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
    }
    if (this.claimIdentity(claim) !== 'matched') {
      this.finishClaimToSuppressed(claim)
      return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
    }
    claim.state = 'completing'
    claim.finishIntent = 'cancelled'
    this.setReset({ mode: 'completing', message: null, busy: true, canRetrySignOut: false })
    return this.completeClaimSignOut(claim)
  }

  /** 更新成功後のサインアウト再試行（更新は繰り返さない）。 */
  async retryPasswordResetSignOut(): Promise<PasswordUpdateResult> {
    const claim = this.claim
    if (!claim || claim.state !== 'completing' || !this.snapshot.passwordReset.canRetrySignOut) {
      return { status: 'busy', message: RESET_BUSY_MESSAGE }
    }
    this.setReset({ busy: true, canRetrySignOut: false })
    return this.completeClaimSignOut(claim)
  }

  /**
   * claim完了時のサインアウト後始末。再試行直前にも同一性を再確認し、
   * 一致確認済みの場合だけ実行する。セッション不在確認後に
   * マーカーを消去してロック解放へ進む。
   */
  private async completeClaimSignOut(claim: PasswordResetClaim): Promise<PasswordUpdateResult> {
    await this.drainEvents()
    if (this.claim !== claim) {
      return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
    }
    if (this.claimIdentity(claim) !== 'matched') {
      this.finishClaimToSuppressed(claim)
      return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
    }
    const signedOut = await this.signOutLocal()
    let remaining: SessionLike = null
    let fetchFailed = false
    try {
      remaining = await this.fetchSession()
    } catch {
      fetchFailed = true
    }
    if (!fetchFailed && !remaining) {
      this.resetStorage.clearMarker()
      claim.state = 'done'
      const completed = claim.finishIntent === 'completed'
      this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
      this.setReset({
        mode: 'none',
        message: completed ? RESET_COMPLETED_MESSAGE : null,
        busy: false,
        canRetrySignOut: false,
      })
      this.finishClaim(claim)
      return completed
        ? { status: 'completed', message: RESET_COMPLETED_MESSAGE }
        : { status: 'cancelled' }
    }
    if (remaining && remaining.user.id && remaining.user.id !== claim.observedUid) {
      this.finishClaimToSuppressed(claim)
      return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
    }
    // サインアウト失敗等: claimとマーカーを保持し再試行を案内する。
    void signedOut
    this.setReset({
      mode: 'completing',
      message: RESET_GENERIC_FAILURE_MESSAGE,
      busy: false,
      canRetrySignOut: true,
    })
    return { status: 'signOutRetry', message: RESET_GENERIC_FAILURE_MESSAGE }
  }

  /**
   * 抑止表示からの明示的な中断（第5.5節）。ユーザーの明示操作のため
   * 同一性確認は行わないが、ロック取得に成功した場合だけ実行する
   * （手続き中タブを横から壊さない）。ロック非対応環境では明示操作を
   * 根拠にロックなしで実行してよい。
   */
  async interruptPasswordReset(): Promise<PasswordUpdateResult> {
    if (this.claim) return { status: 'busy', message: RESET_BUSY_MESSAGE }
    const doInterrupt = async (): Promise<PasswordUpdateResult> => {
      await this.signOutLocal()
      let remaining: SessionLike = null
      let fetchFailed = false
      try {
        remaining = await this.fetchSession()
      } catch {
        fetchFailed = true
      }
      if (fetchFailed || remaining) {
        this.setReset({ mode: 'suppressed', message: RESET_SUPPRESSED_MESSAGE, busy: false, canRetrySignOut: false })
        return { status: 'suppressed', message: RESET_SUPPRESSED_MESSAGE }
      }
      this.resetStorage.clearMarker()
      this.resetStorage.clearRequest()
      this.initGeneration++
      this.inFlight = null
      this.snapshot.userData?.syncController.stop()
      this.snapshot.userData?.writeCommands.stop()
      await this.sessionManager.logout()
      this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
      this.setReset({ mode: 'none', message: null, busy: false, canRetrySignOut: false })
      return { status: 'cancelled' }
    }
    this.setReset({ busy: true })
    try {
      if (!this.resetLock.isAvailable()) {
        return await doInterrupt()
      }
      const result = await this.resetLock.runExclusive(doInterrupt)
      if (result.status !== 'acquired') {
        this.setReset({ mode: 'suppressed', message: RESET_SUPPRESSED_MESSAGE, busy: false, canRetrySignOut: false })
        return { status: 'busy', message: RESET_BUSY_MESSAGE }
      }
      return result.value
    } finally {
      if (this.snapshot.passwordReset.mode === 'suppressed') {
        this.setReset({ busy: false })
      }
    }
  }

  /** 通知表示（交換失敗・ロック非対応等）からログイン画面へ戻る。 */
  dismissPasswordResetNotice(): void {
    if (this.snapshot.passwordReset.mode !== 'notice') return
    this.setReset({ mode: 'none', message: null, busy: false, canRetrySignOut: false })
  }

  /** ログイン（LoginPage→AuthProvider→ここ。認証APIの集約を維持）。 */
  async signIn(email: string, password: string): Promise<SignInResult> {
    if (this.snapshot.phase === 'authenticating' || this.claim || this.sendingReset) {
      return { status: 'error', error: classifiedAuthError('UnknownError') }
    }
    if (this.hasSuppressionMarker()) {
      this.setReset({ mode: 'suppressed', message: RESET_SUPPRESSED_MESSAGE, busy: false, canRetrySignOut: false })
      return { status: 'error', error: classifiedAuthError('UnknownError') }
    }
    if (!this.isOnline()) {
      // 未認証かつオフラインではログインできない（第4.5節）。
      const error = classifiedAuthError('OfflineError')
      this.setSnapshot({ phase: 'signedOut', error })
      return { status: 'error', error }
    }
    if (!isValidEmailInput(email) || password === '') {
      const error = classifiedAuthError('AuthInputError')
      this.setSnapshot({ phase: 'signedOut', uid: null, userData: null, error })
      return { status: 'error', error }
    }
    this.setSnapshot({ phase: 'authenticating', error: null })
    this.setReset({ message: null })
    // 認証変更ロックへ参加する（第5.4・5.5節）。取得できない場合は
    // ログインを開始しない。ロック非対応環境ではマーカーがない場合に
    // 限り従来どおり実行する。
    const doSignIn = async (): Promise<SignInResult> => {
      if (this.hasSuppressionMarker()) {
        this.setReset({ mode: 'suppressed', message: RESET_SUPPRESSED_MESSAGE, busy: false, canRetrySignOut: false })
        return { status: 'error', error: classifiedAuthError('UnknownError') }
      }
      const result = await performSignIn(this.client, email, password)
      if (result.status === 'success') {
        // ログイン成功で要求フラグを消去する（第6.1節）。
        this.resetStorage.clearRequest()
      }
      return result
    }
    let result: SignInResult
    if (this.resetLock.isAvailable()) {
      const locked = await this.resetLock.runExclusive(doSignIn)
      if (locked.status !== 'acquired') {
        const error = classifiedAuthError('UnknownError')
        this.setSnapshot({ phase: 'signedOut', uid: null, userData: null, error })
        this.setReset({ message: RESET_BUSY_MESSAGE })
        return { status: 'error', error }
      }
      result = locked.value
    } else {
      result = await doSignIn()
    }
    if (result.status === 'error') {
      this.setSnapshot({ phase: 'signedOut', uid: null, userData: null, error: result.error })
      return result
    }
    // SIGNED_INイベントと重複してもbootstrapは一本化される（AUTH-14）。
    await this.bootstrap(result.uid, email.trim(), {})
    return result
  }

  /**
   * bootstrapError / sessionUnverified からの手動再試行。
   * uid確定済みなら手順5からやり直し、uid未確定（getSession自体の
   * 失敗）ならgetSessionを再実行する。
   */
  async retryBootstrap(): Promise<void> {
    if (this.snapshot.phase !== 'bootstrapError' && this.snapshot.phase !== 'sessionUnverified') {
      return
    }
    const uid = this.snapshot.uid
    if (!uid) {
      await this.retryGetSession()
      return
    }
    this.inFlight = null
    await this.bootstrap(uid, this.snapshot.email, {})
  }

  /**
   * オンライン復帰（第4.5節手順7・第7.4節、LIVE-10）。認証確認待ちは
   * profiles確認から再実行し、確認済みなら同期を実行する。最小間隔の
   * 抑止は適用しない（復帰直後の再確認・再同期を優先する）。
   */
  async handleOnline(): Promise<void> {
    if (!this.snapshot.online) this.setSnapshot({ online: true })
    if (this.claim || this.hasSuppressionMarker()) return
    const { uid, userData, phase } = this.snapshot
    if (!uid) {
      // getSession自体の失敗でuid未確定の場合も、復帰で再実行する。
      // sessionUnverified（オフライン）とbootstrapError（オンライン時の
      // 5xx等）の両方が対象。再試行ボタン（retryBootstrap）と同じ条件。
      if (phase === 'sessionUnverified' || phase === 'bootstrapError') {
        await this.retryGetSession()
      }
      return
    }
    if (userData && !userData.profileVerified) {
      await this.bootstrap(uid, this.snapshot.email, { reuseDb: true })
      return
    }
    if (phase === 'sessionUnverified') {
      await this.bootstrap(uid, this.snapshot.email, {})
      return
    }
    if (
      userData?.profileVerified &&
      !this.signingOut &&
      (phase === 'ready' || phase === 'readyStale')
    ) {
      if (userData.dataStatus.masterError !== null) {
        await this.retrySync()
        return
      }
      const generation = this.initGeneration
      const state = await userData.syncController.requestSync('online')
      this.applySyncOutcome(uid, generation, state.status)
    }
  }

  /**
   * ログアウト（第3.8節）。ネットワーク成否に依存せず、ローカル画面と
   * 接続を先に閉じ、最後にこの端末のセッションを削除する。
   * Dexie・下書き・カーソルは削除しない。
   */
  async signOut(): Promise<void> {
    if (this.signingOut || this.claim || this.sendingReset) return
    if (this.snapshot.phase === 'signedOut' && !this.snapshot.uid) return
    // 認証変更ロックへ参加する。再設定手続き中の別タブがある場合は
    // タイムアウトして実行されない（第5.5節）。ロック非対応環境では
    // マーカーがない場合に限り従来どおり実行する。
    if (this.resetLock.isAvailable()) {
      const locked = await this.resetLock.runExclusive(() => this.doSignOut())
      if (locked.status !== 'acquired') return
      return
    }
    if (this.hasSuppressionMarker()) return
    await this.doSignOut()
  }

  private async doSignOut(): Promise<void> {
    this.signingOut = true
    this.initGeneration++
    this.inFlight = null
    this.snapshot.userData?.syncController.stop()
    this.snapshot.userData?.writeCommands.stop()
    this.setSnapshot({ phase: 'signingOut', error: null })
    try {
      if (this.beforeTeardown) {
        try {
          await this.beforeTeardown()
        } catch {
          // 下書き保存失敗でもログアウトは止めない。
        }
      }
      await this.sessionManager.logout()
      this.setSnapshot({ uid: null, email: null, userData: null })
      await this.signOutLocal()
      // ログアウトで要求フラグを消去する（第6.1節）。
      this.resetStorage.clearRequest()
      this.setSnapshot({ phase: 'signedOut', uid: null, email: null, userData: null, error: null })
    } finally {
      this.signingOut = false
    }
  }

  /** セッション喪失・SIGNED_OUT時のローカルteardown（Dexieは残す）。 */
  private async teardownToSignedOut(error: ClassifiedAuthError | null): Promise<void> {
    this.initGeneration++
    this.inFlight = null
    this.snapshot.userData?.syncController.stop()
    this.snapshot.userData?.writeCommands.stop()
    await this.sessionManager.logout()
    this.setSnapshot({
      phase: 'signedOut',
      uid: null,
      email: null,
      userData: null,
      error,
    })
  }
}
