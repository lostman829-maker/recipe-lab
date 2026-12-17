// E4-5 同期契機・Settings接続の検証（モック中心、実環境接続なし）。
// 対象: LIVE-09〜12、UI-E4-08 の状態・配線部分、AUTH-11 のSettings経路。
// 実環境ログイン・実機確認はE4-8へ延期済み（2026-12-17ユーザー承認A）。
// 使い方: node scripts/e4-settings-checks.mjs

import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  AUTO_SYNC_MIN_INTERVAL_MS,
  AuthOrchestrator,
  type OrchestratorClient,
} from '../src/auth/authOrchestrator'
import { SessionManager } from '../src/data/session'
import type { RecipeDb } from '../src/data/db'
import { fixedMasters, type Masters } from '../src/data/repository'
import type { SyncCycleResult } from '../src/data/sync'

let passed = 0
let failed = 0
function check(name: string, cond: boolean) {
  if (cond) {
    passed++
  } else {
    failed++
    console.error(`FAIL: ${name}`)
  }
}

let uidCounter = 0
function nextUid(): string {
  uidCounter++
  return `44444444-4444-4444-8444-${String(uidCounter).padStart(12, '0')}`
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

function mockClient(sessionUid: string | null): OrchestratorClient {
  return {
    auth: {
      async getSession() {
        return {
          data: {
            session: sessionUid
              ? { user: { id: sessionUid, email: 'a@example.com' } }
              : null,
          },
          error: null,
        }
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe: () => {} } } }
      },
      async signInWithPassword() {
        return {
          data: { user: null, session: null },
          error: { code: 'invalid_credentials' },
        }
      },
      async signOut() {
        return { error: null }
      },
    },
    from() {
      return {
        select() {
          return {
            eq(_column: 'id', uid: string) {
              return {
                async maybeSingle() {
                  return { data: { id: uid, display_name: null }, error: null }
                },
              }
            },
          }
        },
      }
    },
  }
}

interface Options {
  online?: () => boolean
  now?: () => number
  fetchMastersFn?: () => Promise<Masters>
  syncRunner?: (db: RecipeDb, uid: string) => Promise<SyncCycleResult>
}

function makeOrchestrator(uid: string, options: Options = {}) {
  const orchestrator = new AuthOrchestrator({
    client: mockClient(uid),
    sessionManager: new SessionManager(),
    isOnline: options.online ?? (() => true),
    now: options.now,
    sleep: async () => {},
    fetchMastersFn: options.fetchMastersFn ?? (async () => fixedMasters()),
    syncRunner:
      options.syncRunner ??
      (async () => ({ upperRevision: 0, appliedChanges: 0, cursor: 0 })),
  })
  return orchestrator
}

const okResult: SyncCycleResult = { upperRevision: 1, appliedChanges: 2, cursor: 1 }

async function main() {
  // ---- LIVE-11 画面復帰・フォーカスの集約（最小間隔で一本化） ----
  {
    let nowMs = 1_000_000
    let syncCount = 0
    const orchestrator = makeOrchestrator(nextUid(), {
      now: () => nowMs,
      syncRunner: async () => {
        syncCount++
        return okResult
      },
    })
    await orchestrator.start()
    check('LIVE-11 初回同期後ready', orchestrator.getSnapshot().phase === 'ready')
    check('LIVE-11 初回同期は1回', syncCount === 1)

    await orchestrator.handleSyncTrigger('visible')
    check('LIVE-11 画面復帰で同期が実行される', syncCount === 2)

    await orchestrator.handleSyncTrigger('focus')
    await orchestrator.handleSyncTrigger('visible')
    check('LIVE-11 最小間隔内のフォーカス・画面復帰は抑止される', syncCount === 2)

    nowMs += AUTO_SYNC_MIN_INTERVAL_MS - 1
    await orchestrator.handleSyncTrigger('focus')
    check('LIVE-11 最小間隔未満では実行されない', syncCount === 2)

    nowMs += 1
    await orchestrator.handleSyncTrigger('focus')
    check('LIVE-11 最小間隔経過後はフォーカスで実行される', syncCount === 3)
    check('自動契機の最小間隔は30秒', AUTO_SYNC_MIN_INTERVAL_MS === 30_000)
  }

  // ---- LIVE-11 同期実行中の自動契機は再実行を予約しない ----
  {
    let syncCount = 0
    let gate: ReturnType<typeof deferred<SyncCycleResult>> | null = null
    const orchestrator = makeOrchestrator(nextUid(), {
      syncRunner: () => {
        syncCount++
        if (syncCount === 1) return Promise.resolve(okResult)
        gate = deferred<SyncCycleResult>()
        return gate.promise
      },
    })
    await orchestrator.start()
    const running = orchestrator.handleSyncTrigger('visible')
    await tick()
    check('LIVE-11 自動同期が実行中', syncCount === 2)
    await orchestrator.handleSyncTrigger('focus')
    await orchestrator.handleSyncTrigger('visible')
    gate?.resolve(okResult)
    await running
    await tick()
    check('LIVE-11 実行中の自動契機で再実行が予約されない', syncCount === 2)
    check(
      'LIVE-11 自動同期成功後もready',
      orchestrator.getSnapshot().phase === 'ready',
    )
  }

  // ---- 初期化中（initialSyncing）の自動契機・手動同期は開始しない ----
  {
    let syncCount = 0
    const gate = deferred<SyncCycleResult>()
    const orchestrator = makeOrchestrator(nextUid(), {
      syncRunner: () => {
        syncCount++
        return gate.promise
      },
    })
    const starting = orchestrator.start()
    for (
      let i = 0;
      i < 2000 &&
      (orchestrator.getSnapshot().phase !== 'initialSyncing' || syncCount !== 1);
      i++
    ) {
      await tick()
    }
    check(
      '初期同期中はinitialSyncing',
      orchestrator.getSnapshot().phase === 'initialSyncing',
    )
    await orchestrator.handleSyncTrigger('visible')
    await orchestrator.manualSync()
    check('初期化中の契機・手動同期は二重実行しない', syncCount === 1)
    gate.resolve(okResult)
    await starting
    check('初期同期完了でready', orchestrator.getSnapshot().phase === 'ready')
  }

  // ---- LIVE-12 手動同期連打（単一実行＋終了後1回だけ再実行） ----
  {
    let syncCount = 0
    let gate: ReturnType<typeof deferred<SyncCycleResult>> | null = null
    const orchestrator = makeOrchestrator(nextUid(), {
      syncRunner: () => {
        syncCount++
        if (syncCount === 1) return Promise.resolve(okResult)
        gate = deferred<SyncCycleResult>()
        return gate.promise
      },
    })
    await orchestrator.start()
    const first = orchestrator.manualSync()
    await tick()
    const second = orchestrator.manualSync()
    const third = orchestrator.manualSync()
    check('LIVE-12 連打しても並行実行されない', syncCount === 2)
    gate?.resolve(okResult)
    await tick()
    check('LIVE-12 終了後に1回だけ再実行される', syncCount === 3)
    gate?.resolve(okResult)
    await Promise.all([first, second, third])
    await tick()
    check('LIVE-12 再実行は1回で止まる', syncCount === 3)
    check('LIVE-12 手動同期後ready', orchestrator.getSnapshot().phase === 'ready')
    const state = orchestrator.getSnapshot().userData?.syncController.getState()
    check(
      '手動同期の成功時刻・適用件数が状態に残る（第7.5節）',
      state?.status === 'success' &&
        state.lastSuccessAt !== null &&
        state.appliedChanges === 2,
    )
  }

  // ---- 手動同期の失敗→readyStale、再試行成功→ready ----
  {
    let shouldFail = false
    const orchestrator = makeOrchestrator(nextUid(), {
      syncRunner: async () => {
        if (shouldFail) throw new Error('rpc failed')
        return okResult
      },
    })
    await orchestrator.start()
    shouldFail = true
    await orchestrator.manualSync()
    const failedSnap = orchestrator.getSnapshot()
    check(
      '手動同期失敗でreadyStale（既存データ保持）',
      failedSnap.phase === 'readyStale' && failedSnap.userData !== null,
    )
    check(
      '手動同期失敗はfailed状態・分類済みエラー',
      failedSnap.userData?.syncController.getState().status === 'failed' &&
        failedSnap.userData?.syncController.getState().error?.kind ===
          'SyncRpcError',
    )
    shouldFail = false
    await orchestrator.manualSync()
    check(
      '手動同期の再試行成功でreadyへ戻る',
      orchestrator.getSnapshot().phase === 'ready',
    )
  }

  // ---- マスタ取得失敗時の手動同期はマスタ再取得＋同期 ----
  {
    let masterAttempts = 0
    const orchestrator = makeOrchestrator(nextUid(), {
      fetchMastersFn: async () => {
        masterAttempts++
        if (masterAttempts === 1) throw new Error('masters failed')
        return fixedMasters()
      },
    })
    await orchestrator.start()
    const before = orchestrator.getSnapshot()
    check(
      'マスタ取得失敗時はreadyStale',
      before.phase === 'readyStale' &&
        before.userData?.dataStatus.masterError !== null,
    )
    await orchestrator.manualSync()
    const after = orchestrator.getSnapshot()
    check(
      '手動同期でマスタを再取得しreadyになる',
      masterAttempts === 2 &&
        after.phase === 'ready' &&
        after.userData?.dataStatus.masterSource === 'server' &&
        after.userData?.dataStatus.masterError === null,
    )
  }

  // ---- LIVE-09/10・UI-E4-08 オフライン抑止とオンライン復帰 ----
  {
    let online = true
    let syncCount = 0
    const orchestrator = makeOrchestrator(nextUid(), {
      online: () => online,
      syncRunner: async () => {
        syncCount++
        return okResult
      },
    })
    await orchestrator.start()
    check('オンライン状態がsnapshotに反映される（初期true）',
      orchestrator.getSnapshot().online === true)

    online = false
    orchestrator.handleOffline()
    check('オフライン遷移がsnapshotに反映される',
      orchestrator.getSnapshot().online === false)
    await orchestrator.manualSync()
    await orchestrator.handleSyncTrigger('visible')
    await orchestrator.handleSyncTrigger('focus')
    check('UI-E4-08 オフライン中は手動・自動とも同期しない', syncCount === 1)
    check(
      'UI-E4-08 オフライン中も既存データ表示は維持される',
      orchestrator.getSnapshot().userData !== null &&
        orchestrator.getSnapshot().phase === 'ready',
    )

    online = true
    await orchestrator.handleOnline()
    check('LIVE-10 オンライン復帰で同期が実行される', syncCount === 2)
    check('オンライン復帰がsnapshotに反映される',
      orchestrator.getSnapshot().online === true)
  }

  // ---- LIVE-09 オフライン暫定表示→オンライン復帰で認証確認＋同期 ----
  {
    let online = false
    let syncCount = 0
    const orchestrator = makeOrchestrator(nextUid(), {
      online: () => online,
      syncRunner: async () => {
        syncCount++
        return okResult
      },
    })
    await orchestrator.start()
    const provisional = orchestrator.getSnapshot()
    check(
      'LIVE-09 オフライン起動は読み取り専用・認証確認待ち',
      provisional.phase === 'readyStale' &&
        provisional.userData?.readOnly === true &&
        provisional.userData?.profileVerified === false,
    )
    await orchestrator.manualSync()
    await orchestrator.handleSyncTrigger('visible')
    check('LIVE-09 認証確認前は同期しない', syncCount === 0)

    online = true
    await orchestrator.handleOnline()
    const restored = orchestrator.getSnapshot()
    check(
      'LIVE-10 復帰後はprofiles確認を経てready・同期実行',
      restored.phase === 'ready' &&
        restored.userData?.profileVerified === true &&
        restored.userData?.readOnly === false &&
        syncCount === 1,
    )
  }

  // ---- 同期失敗後の画面復帰再試行（間隔経過後、第7.4節） ----
  {
    let nowMs = 5_000_000
    let shouldFail = false
    let syncCount = 0
    const orchestrator = makeOrchestrator(nextUid(), {
      now: () => nowMs,
      syncRunner: async () => {
        syncCount++
        if (shouldFail) throw new Error('rpc failed')
        return okResult
      },
    })
    await orchestrator.start()
    shouldFail = true
    await orchestrator.handleSyncTrigger('visible')
    check(
      '自動同期失敗でreadyStale（自動無限リトライなし）',
      orchestrator.getSnapshot().phase === 'readyStale' && syncCount === 2,
    )
    await orchestrator.handleSyncTrigger('visible')
    check('失敗直後の連続画面復帰では再試行しない', syncCount === 2)
    shouldFail = false
    nowMs += AUTO_SYNC_MIN_INTERVAL_MS
    await orchestrator.handleSyncTrigger('visible')
    check(
      '間隔経過後の画面復帰で再試行しreadyへ戻る',
      syncCount === 3 && orchestrator.getSnapshot().phase === 'ready',
    )
  }

  // ---- AUTH-11 Settings経路のログアウト ----
  {
    let syncCount = 0
    const orchestrator = makeOrchestrator(nextUid(), {
      syncRunner: async () => {
        syncCount++
        return okResult
      },
    })
    await orchestrator.start()
    const controller = orchestrator.getSnapshot().userData?.syncController
    await orchestrator.signOut()
    const after = orchestrator.getSnapshot()
    check(
      'AUTH-11 ログアウトでsignedOut・userData破棄',
      after.phase === 'signedOut' && after.userData === null && after.uid === null,
    )
    check('AUTH-11 ログアウトでSyncControllerが停止する',
      controller?.isStopped === true)
    await orchestrator.manualSync()
    await orchestrator.handleSyncTrigger('visible')
    await orchestrator.handleOnline()
    check('ログアウト後は契機・手動・復帰でも同期しない', syncCount === 1)
  }

  // ---- ソース確認（配線・E9項目の混入なし） ----
  {
    const root = path.resolve(process.cwd())
    const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8')
    const provider = read('src/auth/AuthProvider.tsx')
    check(
      '配線 visibilitychange/focus/online/offlineを登録・解除する',
      provider.includes("addEventListener('visibilitychange'") &&
        provider.includes("addEventListener('focus'") &&
        provider.includes("addEventListener('offline'") &&
        provider.includes("removeEventListener('visibilitychange'") &&
        provider.includes("removeEventListener('focus'") &&
        provider.includes("removeEventListener('offline'"),
    )
    check(
      '配線 画面復帰はvisibleのときだけ契機にする',
      provider.includes("document.visibilityState === 'visible'"),
    )
    const settings = read('src/pages/Settings.tsx')
    check(
      'Settings 手動同期・ログアウト・表示名未設定表示が実接続',
      settings.includes('manualSync') &&
        settings.includes('signOut') &&
        settings.includes("'未設定'"),
    )
    check(
      'Settings オフライン時は手動同期を無効化する',
      settings.includes('disabled={!canManualSync}'),
    )
    check(
      'Settings E9項目・モック・ダミー文言が混入していない',
      !settings.includes('useStore') &&
        !settings.includes('restoreRecipe') &&
        !settings.includes('resetAll') &&
        !settings.includes('setDisplayName'),
    )
    check(
      'Settings 同期状態の区別（第7.5節）が揃っている',
      settings.includes('同期中') &&
        settings.includes('同期済み') &&
        settings.includes('未同期') &&
        settings.includes('同期失敗') &&
        settings.includes('オフライン') &&
        settings.includes('認証確認待ち'),
    )
    const app = read('src/App.tsx')
    check(
      'App 4タブシェルとSettings接続・プレースホルダ',
      app.includes('<Settings />') &&
        app.includes('PlaceholderPage') &&
        app.includes("'settings'"),
    )
    const home = read('src/pages/Home.tsx')
    check(
      'Home オフライン表示と再試行抑止',
      home.includes('オフラインです') && home.includes('online && !readOnly'),
    )
  }

  console.log(`e4-settings-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

await main()
