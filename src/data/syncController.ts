// レシピ研究所 E4-4: SyncController（同期の単一実行・状態管理）
// 正は承認済み詳細設計 v1.5.1 第7.4節（起動タイミング・抑止条件）、
// 第7.5節（SyncController責務・状態表示）、第7.6節（同期サイクル）、
// 実装準備計画 v1.7 E4-4。
//
// E4-4の範囲: 初回同期を一本化し、単一実行・実行中要求の集約
// （終了後に1回だけ再実行）・状態通知を行う。画面復帰・フォーカス・
// オンライン復帰・手動同期などの契機配線は E4-5 で接続する
// （requestSync の reason はそのための入口）。
// 同期プロトコル自体（SyncClient.syncCycle）は変更しない。

import {
  classifiedAuthError,
  classifyAuthError,
  type ClassifiedAuthError,
} from '../auth/authState'
import { SyncAbortedError, SyncApplyError, type SyncCycleResult } from './sync'

export type SyncStatus = 'idle' | 'syncing' | 'success' | 'failed' | 'aborted'

export type SyncReason = 'initial' | 'manual' | 'online' | 'visible' | 'focus' | 'write'

export interface SyncState {
  status: SyncStatus
  /** この起動で成功した時刻（ISO）。過去の成功日時は推測表示しない。 */
  lastSuccessAt: string | null
  /** 直近の成功サイクルで適用した変更件数。 */
  appliedChanges: number | null
  /** 直近の成功サイクルで到達した上限R。 */
  upperRevision: number | null
  /** 失敗時の分類済みエラー（生応答は含めない）。 */
  error: ClassifiedAuthError | null
}

export interface SyncControllerDeps {
  uid: string
  /** SessionManager世代。uidごとに作り直し、別ユーザーの参照を再利用しない。 */
  generation: number
  /** 1サイクル実行口（既定はSyncClient.syncCycle。テストで差し替え可能）。 */
  runCycle: () => Promise<SyncCycleResult>
  /**
   * 同期抑止条件（第7.4節）の判定口。未認証・プロフィール確認前・
   * オフライン等では false を返し、同期を開始しない。
   */
  canSync?: () => boolean
  now?: () => Date
}

const INITIAL_STATE: SyncState = {
  status: 'idle',
  lastSuccessAt: null,
  appliedChanges: null,
  upperRevision: null,
  error: null,
}

export class SyncController {
  readonly uid: string
  readonly generation: number
  private readonly runCycle: () => Promise<SyncCycleResult>
  private readonly canSync: () => boolean
  private readonly now: () => Date

  private state: SyncState = INITIAL_STATE
  private readonly listeners = new Set<() => void>()
  private inFlight: Promise<SyncState> | null = null
  /** 実行中に来た追加要求。終了後に1回だけ再実行する（第7.5節）。 */
  private queuedRerun = false
  private stopped = false

  constructor(deps: SyncControllerDeps) {
    this.uid = deps.uid
    this.generation = deps.generation
    this.runCycle = deps.runCycle
    this.canSync = deps.canSync ?? (() => true)
    this.now = deps.now ?? (() => new Date())
  }

  getState = (): SyncState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private setState(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  /**
   * 同期を要求する。実行中は並行実行せず、終了後に1回だけ再実行する
   * 要求として集約する。抑止条件に当たる場合は開始せず現在の状態を返す。
   * SyncAbortedError（世代変更による破棄）は失敗として表示しない。
   */
  requestSync(_reason: SyncReason): Promise<SyncState> {
    if (this.stopped || !this.canSync()) {
      return Promise.resolve(this.state)
    }
    if (this.inFlight) {
      this.queuedRerun = true
      return this.inFlight
    }
    const promise = this.runLoop().finally(() => {
      if (this.inFlight === promise) this.inFlight = null
    })
    this.inFlight = promise
    return promise
  }

  private async runLoop(): Promise<SyncState> {
    for (;;) {
      this.queuedRerun = false
      this.setState({ status: 'syncing', error: null })
      try {
        const result = await this.runCycle()
        if (this.stopped) {
          this.setState({ status: 'aborted', error: null })
          return this.state
        }
        this.setState({
          status: 'success',
          lastSuccessAt: this.now().toISOString(),
          appliedChanges: result.appliedChanges,
          upperRevision: result.upperRevision,
          error: null,
        })
      } catch (error) {
        if (error instanceof SyncAbortedError || this.stopped) {
          // 世代変更・ログアウトによる破棄。失敗として表示しない。
          this.setState({ status: 'aborted', error: null })
          return this.state
        }
        // 失敗時は既存データとカーソルを保持し、再試行可能な状態にする。
        this.setState({ status: 'failed', error: classifySyncError(error) })
      }
      if (!this.queuedRerun || this.stopped || !this.canSync()) {
        return this.state
      }
      // 集約した追加要求を1回だけ再実行する。
    }
  }

  /**
   * ログアウト・ユーザー切替時の停止。以後の新規要求を受け付けず、
   * 集約済みの再実行も破棄する。実行中サイクル自体はSyncClientの
   * 世代ガードが破棄する。
   */
  stop(): void {
    this.stopped = true
    this.queuedRerun = false
  }

  get isStopped(): boolean {
    return this.stopped
  }
}

/** 同期失敗の分類（第9.1節）。適用失敗とRPC失敗を区別する。 */
export function classifySyncError(error: unknown): ClassifiedAuthError {
  if (error instanceof SyncApplyError) {
    return classifiedAuthError('SyncApplyError')
  }
  const classified = classifyAuthError(error)
  if (
    classified.kind === 'OfflineError' ||
    classified.kind === 'PermissionError' ||
    classified.kind === 'StorageError'
  ) {
    return classified
  }
  return classifiedAuthError('SyncRpcError')
}
