// E4-4 マスタ・初回同期・実データHomeの検証（モック中心、実環境接続なし）。
// 対象: BOOT-07〜11、LIVE-01・02 のモック部分、UI-E4-05〜07 の状態部分。
// 実環境ログイン・実機確認はE4-8へ延期済み（2026-12-17ユーザー承認A）。
// 表示名NULLは画面上「未設定」のみ（同日承認A）。
// 使い方: node scripts/e4-home-checks.mjs

import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  AuthOrchestrator,
  type OrchestratorClient,
} from '../src/auth/authOrchestrator'
import { SessionManager } from '../src/data/session'
import { DexieChangeStore, RecipeDb } from '../src/data/db'
import {
  buildHomeData,
  fixedMasters,
  isDexieQueryIdentityCurrent,
  ReadRepository,
  selectDexieQueryValue,
  validateMasters,
  type Masters,
} from '../src/data/repository'
import { SyncController } from '../src/data/syncController'
import { SyncAbortedError, SyncClient, type SyncCycleResult } from '../src/data/sync'
import type {
  CookingRecordRow,
  RecipeMethodRow,
  RecipeRow,
  SyncPage,
} from '../src/data/schema'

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
  return `33333333-3333-4333-8333-${String(uidCounter).padStart(12, '0')}`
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

function mockClient(sessionUid: string | null) {
  const client: OrchestratorClient = {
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
        return { data: { user: null, session: null }, error: { code: 'invalid_credentials' } }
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
  return client
}

interface OrchestratorOptions {
  online?: boolean
  fetchMastersFn?: () => Promise<Masters>
  syncRunner?: (db: RecipeDb, uid: string) => Promise<SyncCycleResult>
  openDb?: (session: SessionManager, uid: string) => Promise<RecipeDb>
}

function makeOrchestrator(uid: string, options: OrchestratorOptions = {}) {
  const sessionManager = new SessionManager()
  const orchestrator = new AuthOrchestrator({
    client: mockClient(uid),
    sessionManager,
    isOnline: () => options.online ?? true,
    sleep: async () => {},
    fetchMastersFn: options.fetchMastersFn ?? (async () => fixedMasters()),
    syncRunner:
      options.syncRunner ??
      (async () => ({ upperRevision: 0, appliedChanges: 0, cursor: 0 })),
    openDb: options.openDb,
  })
  return { orchestrator, sessionManager }
}

function recipeRow(partial: Partial<RecipeRow> & { id: string }): RecipeRow {
  return {
    owner_id: 'owner',
    title: partial.id,
    kind: 'single',
    genre_code: 'washoku',
    dish_type_code: 'main',
    research_status: 'researching',
    current_version_id: null,
    is_favorite: false,
    memo: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    revision: 1,
    deleted_at: null,
    sync_revision: 1,
    ...partial,
  }
}

function recordRow(partial: Partial<CookingRecordRow> & { id: string }): CookingRecordRow {
  return {
    owner_id: 'owner',
    recipe_id: 'r1',
    recipe_version_id: 'v1',
    snapshot: { recipe: { title: `snapshot-${partial.id}`, version_no: 2 } },
    cooked_at: '2026-12-01T00:00:00Z',
    rating_taste: null,
    rating_texture: null,
    rating_aroma: null,
    rating_look: null,
    rating_ease: null,
    rating_overall_auto: '4.50',
    rating_overall_manual: null,
    memo: null,
    actuals: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    revision: 1,
    deleted_at: null,
    sync_revision: 1,
    ...partial,
  }
}

async function main() {
  // ---- Repository純粋関数（第7.3節） ----
  {
    const masters = fixedMasters()
    const recipes = [
      recipeRow({ id: 'r1', title: '古い', updated_at: '2026-12-01T00:00:00Z', is_favorite: true }),
      recipeRow({ id: 'r2', title: '新しい', updated_at: '2026-12-03T00:00:00Z' }),
      recipeRow({ id: 'r3', title: '中間', updated_at: '2026-12-02T00:00:00Z', is_favorite: true, genre_code: 'unknown_genre' }),
      recipeRow({ id: 'r4', title: '削除済み', updated_at: '2026-12-04T00:00:00Z', deleted_at: '2026-12-04T00:00:00Z', is_favorite: true }),
      recipeRow({ id: 'r5', title: '4件目', updated_at: '2026-11-30T00:00:00Z' }),
    ]
    const methods: RecipeMethodRow[] = [
      { recipe_id: 'r2', method_code: 'grill', created_at: '2026-12-01T00:00:00Z', sync_revision: 1 },
      { recipe_id: 'r2', method_code: 'oven', created_at: '2026-12-01T00:00:00Z', sync_revision: 1 },
    ]
    const records = [
      recordRow({ id: 'c1', recipe_id: 'r1', cooked_at: '2026-12-02T00:00:00Z' }),
      recordRow({ id: 'c2', recipe_id: 'r1', cooked_at: '2026-12-03T00:00:00Z', deleted_at: '2026-12-03T00:00:00Z' }),
      recordRow({ id: 'c3', recipe_id: 'r2', cooked_at: '2026-12-01T00:00:00Z' }),
    ]
    const home = buildHomeData(recipes, methods, records, masters)
    check('Home 最近更新は削除済み除外・updated_at降順・上位3件',
      home.recent.map((r) => r.id).join(',') === 'r2,r3,r1')
    check('Home お気に入りは削除済み除外・降順',
      home.favorites.map((r) => r.id).join(',') === 'r3,r1')
    check('Home 調理記録はsnapshotのタイトル・バージョンを使う',
      home.recentRecords[0]?.title === 'snapshot-c1' && home.recentRecords[0]?.versionNo === 2)
    check('Home 調理記録は削除済み除外・cooked_at降順',
      home.recentRecords.map((r) => r.id).join(',') === 'c1,c3')
    check('Home 分類はコードでなくラベル表示（調理法複数）',
      home.recent[0]?.genreLabel === '和食' &&
        home.recent[0]?.methodLabels.join('・') === '焼く・オーブン調理')
    check('Home 未知コードはコードのまま表示（拒否しない）',
      home.recent[1]?.genreLabel === 'unknown_genre')
    check('Home 調理回数は論理削除済み記録を除外',
      home.favorites.find((r) => r.id === 'r1')?.cookingCount === 1)
    check('Home rating_overall_auto文字列を数値へ正規化',
      home.recentRecords[0]?.ratingOverallAuto === 4.5)
    check('Home hasLocalData', home.hasLocalData === true)
    const empty = buildHomeData([], [], [], masters)
    check('Home 空データは空表示・hasLocalData=false',
      empty.recent.length === 0 && empty.hasLocalData === false)
  }

  // ---- マスタ検証（第4.4節手順7） ----
  {
    check('マスタ検証 固定マスタ（8/9/11）は妥当', validateMasters(fixedMasters()))
    const missing = fixedMasters()
    missing.genres = missing.genres.filter((g) => g.code !== 'washoku')
    check('マスタ検証 必須コード欠落は不正', !validateMasters(missing))
    const dup = fixedMasters()
    dup.dish_types = [...dup.dish_types, dup.dish_types[0]]
    check('マスタ検証 コード重複は不正', !validateMasters(dup))
    const unknown = fixedMasters()
    unknown.genres = [...unknown.genres, { code: 'new_genre', label: '新ジャンル', sort_order: 99 }]
    check('マスタ検証 未知コードは保持して妥当', validateMasters(unknown))
  }

  // ---- useDexieQueryの世代照合（第7.3節、R1新規-1） ----
  {
    const captured = { uid: 'u1', generation: 1 }
    check('世代照合 同一uid・同一世代は現在として受け付ける',
      isDexieQueryIdentityCurrent(captured, { uid: 'u1', generation: 1 }))
    check('世代照合 同一uidでも世代が進んだら遅延通知を破棄する',
      !isDexieQueryIdentityCurrent(captured, { uid: 'u1', generation: 2 }))
    check('世代照合 uid切替後の遅延通知を破棄する',
      !isDexieQueryIdentityCurrent(captured, { uid: 'u2', generation: 1 }))
    // 購読解除前後に旧世代の通知が届いて保持されても、現在の世代では返さない
    const stale = { identity: captured, value: '旧世代の値' }
    check('世代照合 旧世代の保持値は現在の世代で返さない',
      selectDexieQueryValue(stale, { uid: 'u1', generation: 2 }) === undefined)
    check('世代照合 現在の世代の保持値は返す',
      selectDexieQueryValue(stale, { uid: 'u1', generation: 1 }) === '旧世代の値')
    check('世代照合 未取得（undefined）はそのままundefined',
      selectDexieQueryValue(undefined, { uid: 'u1', generation: 1 }) === undefined)
    const repositorySource = readFileSync(
      path.join(process.cwd(), 'src/data/repository.ts'), 'utf8')
    check('世代照合 Hookは最新identity refと照合してから反映する',
      repositorySource.includes('latestIdentityRef') &&
        repositorySource.includes(
          'isDexieQueryIdentityCurrent(captured, latestIdentityRef.current)'))
    check('世代照合 Hookはuid／世代付きで保持し古い値を返さない',
      repositorySource.includes('selectDexieQueryValue(tagged, { uid, generation })'))
  }

  // ---- getMastersの空／部分欠損／完全（第7.2節、R1新規-2） ----
  {
    const emptyDb = new RecipeDb(nextUid())
    await emptyDb.open()
    const emptyResult = await new ReadRepository(emptyDb).getMasters()
    check('マスタ Dexieが完全に空の場合だけ固定マスタを使う',
      emptyResult.source === 'fixed' &&
        emptyResult.masters.genres.length === 8 &&
        emptyResult.masters.dish_types.length === 9 &&
        emptyResult.masters.cooking_methods.length === 11)
    emptyDb.close()

    const partialDb = new RecipeDb(nextUid())
    await partialDb.open()
    // genresだけ存在し、未知コードを含む。残り2種は0件（部分欠損）
    await partialDb.genres.bulkAdd([
      { code: 'washoku', label: 'サーバーの和食', sort_order: 1, kind: 'genres' as const },
      { code: 'server_only_genre', label: 'サーバー限定ジャンル', sort_order: 99, kind: 'genres' as const },
    ])
    const partialResult = await new ReadRepository(partialDb).getMasters()
    check('マスタ 部分欠損では固定マスタへ全置換しない',
      partialResult.source === 'local' &&
        partialResult.masters.genres.length === 2 &&
        partialResult.masters.dish_types.length === 0 &&
        partialResult.masters.cooking_methods.length === 0)
    check('マスタ 部分欠損でも未知コードとサーバーラベルを保持する',
      partialResult.masters.genres.some(
        (g) => g.code === 'server_only_genre' && g.label === 'サーバー限定ジャンル') &&
        partialResult.masters.genres.some(
          (g) => g.code === 'washoku' && g.label === 'サーバーの和食'))
    partialDb.close()

    const fullDb = new RecipeDb(nextUid())
    await fullDb.open()
    const full = fixedMasters()
    await fullDb.genres.bulkAdd(full.genres.map((r) => ({ ...r, kind: 'genres' as const })))
    await fullDb.dish_types.bulkAdd(full.dish_types.map((r) => ({ ...r, kind: 'dish_types' as const })))
    await fullDb.cooking_methods.bulkAdd(
      full.cooking_methods.map((r) => ({ ...r, kind: 'cooking_methods' as const })))
    const fullResult = await new ReadRepository(fullDb).getMasters()
    check('マスタ 完全なローカルマスタはlocalとしてそのまま返す',
      fullResult.source === 'local' &&
        fullResult.masters.genres.length === 8 &&
        fullResult.masters.dish_types.length === 9 &&
        fullResult.masters.cooking_methods.length === 11)
    fullDb.close()
  }

  // ---- SyncController（第7.5節） ----
  {
    let runs = 0
    const gate = deferred<SyncCycleResult>()
    const controller = new SyncController({
      uid: 'u1',
      generation: 1,
      runCycle: async () => {
        runs++
        if (runs === 1) return gate.promise
        return { upperRevision: 5, appliedChanges: 2, cursor: 5 }
      },
      now: () => new Date('2026-12-17T00:00:00Z'),
    })
    const first = controller.requestSync('initial')
    const second = controller.requestSync('manual')
    const third = controller.requestSync('visible')
    check('SyncController 実行中はsyncing・並行実行しない',
      controller.getState().status === 'syncing' && runs === 1)
    gate.resolve({ upperRevision: 3, appliedChanges: 1, cursor: 3 })
    const final = await first
    await Promise.all([second, third])
    check('SyncController 実行中要求は終了後に1回だけ再実行',
      runs === 2 && final.status === 'success' && final.upperRevision === 5 &&
        final.appliedChanges === 2 && final.lastSuccessAt === '2026-12-17T00:00:00.000Z')
  }
  {
    const controller = new SyncController({
      uid: 'u1',
      generation: 1,
      runCycle: async () => {
        throw new Error('rpc down')
      },
    })
    const state = await controller.requestSync('initial')
    check('SyncController 失敗はfailed・SyncRpcError・再試行可能',
      state.status === 'failed' && state.error?.kind === 'SyncRpcError' &&
        state.error?.retryable === true)
    const aborted = new SyncController({
      uid: 'u1',
      generation: 1,
      runCycle: async () => {
        throw new SyncAbortedError('stale')
      },
    })
    const abortedState = await aborted.requestSync('initial')
    check('SyncController SyncAbortedErrorは失敗として表示しない',
      abortedState.status === 'aborted' && abortedState.error === null)
    let runs = 0
    const blocked = new SyncController({
      uid: 'u1',
      generation: 1,
      canSync: () => false,
      runCycle: async () => {
        runs++
        return { upperRevision: 0, appliedChanges: 0, cursor: 0 }
      },
    })
    await blocked.requestSync('initial')
    check('SyncController 抑止条件では開始しない', runs === 0 && blocked.getState().status === 'idle')
    blocked.stop()
    await blocked.requestSync('manual')
    check('SyncController stop後は新規要求を受け付けない', runs === 0)
  }

  // ---- LIVE-01モック: 空ユーザーの初回同期 ----
  {
    const uid = nextUid()
    const rpcCalls: { cursor: number; upper: number | null }[] = []
    const { orchestrator } = makeOrchestrator(uid, {
      syncRunner: (db, syncUid) =>
        new SyncClient({
          rpc: async ({ cursor, upper }) => {
            rpcCalls.push({ cursor, upper })
            return { changes: [], next_cursor: 0, upper_revision: 0, has_more: false } as SyncPage
          },
          store: new DexieChangeStore(db),
          uid: syncUid,
        }).syncCycle(),
    })
    await orchestrator.start()
    const snap = orchestrator.getSnapshot()
    check('LIVE-01 空ユーザーはready・マスタ入り・Home空表示',
      snap.phase === 'ready' && snap.userData?.dataStatus.masterSource === 'server')
    const home = await snap.userData!.repository.getHomeData()
    check('LIVE-01 Homeは空', home.recent.length === 0 && home.hasLocalData === false)
    const masters = await snap.userData!.repository.getMasters()
    check('LIVE-01 マスタがDexieへ入る（8/9/11）',
      masters.source === 'local' && masters.masters.genres.length === 8 &&
        masters.masters.dish_types.length === 9 && masters.masters.cooking_methods.length === 11)
    check('LIVE-01 新規サイクルはp_cursor=0・p_upper=NULLで開始',
      rpcCalls.length === 1 && rpcCalls[0].cursor === 0 && rpcCalls[0].upper === null)
    check('表示名NULLは生値のまま保持（自動補完しない）',
      snap.userData?.profile?.displayName === null)
    await orchestrator.signOut()
  }

  // ---- LIVE-02モック＋UI-E4-05: 既存データの初回同期と先行表示 ----
  {
    const uid = nextUid()
    const syncGate = deferred<SyncCycleResult>()
    const serverRecipe = recipeRow({ id: 'srv1', title: 'サーバーのレシピ', owner_id: uid, updated_at: '2026-12-05T00:00:00Z', sync_revision: 7 })
    const { orchestrator } = makeOrchestrator(uid, {
      syncRunner: async (db, syncUid) => {
        // ローカル既存データを先に置き、同期完了前に読めることを確認する
        await db.recipes.put(recipeRow({ id: 'local1', title: 'ローカルのレシピ', owner_id: uid }))
        const result = await syncGate.promise
        const client = new SyncClient({
          rpc: async () => ({
            changes: [{ table: 'recipes', op: 'upsert', sync_revision: 7, row: serverRecipe }],
            next_cursor: 7,
            upper_revision: 7,
            has_more: false,
          }) as SyncPage,
          store: new DexieChangeStore(db),
          uid: syncUid,
        })
        await client.syncCycle()
        return result
      },
    })
    const startPromise = orchestrator.start()
    for (let i = 0; i < 200 && orchestrator.getSnapshot().phase !== 'initialSyncing'; i++) {
      await new Promise((r) => setTimeout(r, 5))
    }
    const during = orchestrator.getSnapshot()
    check('UI-E4-05 同期中もinitialSyncingでuserData公開済み（先行表示可能）',
      during.phase === 'initialSyncing' && during.userData !== null)
    let duringHome = await during.userData!.repository.getHomeData()
    for (let i = 0; i < 200 && duringHome.recent.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 5))
      duringHome = await during.userData!.repository.getHomeData()
    }
    check('UI-E4-05 同期完了前に既存ローカルデータが読める',
      duringHome.recent.some((r) => r.title === 'ローカルのレシピ'))
    check('UI-E4-07 同期中状態がsyncing',
      during.userData!.syncController.getState().status === 'syncing')
    syncGate.resolve({ upperRevision: 7, appliedChanges: 1, cursor: 7 })
    await startPromise
    const snap = orchestrator.getSnapshot()
    const home = await snap.userData!.repository.getHomeData()
    check('LIVE-02 同期後にDexieとHomeへサーバーデータが表示される',
      snap.phase === 'ready' && home.recent.some((r) => r.title === 'サーバーのレシピ'))
    const cursor = await new DexieChangeStore(snap.userData!.db).getCursor()
    check('LIVE-02 カーソルがRまで進む', cursor.cursor === 7 && cursor.upperRevision === 7)
    check('UI-E4-07 成功状態がsuccess・上限R保持',
      snap.userData!.syncController.getState().status === 'success' &&
        snap.userData!.syncController.getState().upperRevision === 7)
    await orchestrator.signOut()
  }

  // ---- BOOT-07: マスタ取得失敗・既存マスタあり ----
  {
    const uid = nextUid()
    // 先に既存マスタを入れた状態を作る（1回目の起動でサーバーマスタ取得成功）
    const first = makeOrchestrator(uid)
    await first.orchestrator.start()
    await first.orchestrator.signOut()
    const second = makeOrchestrator(uid, {
      fetchMastersFn: async () => {
        throw new Error('network down')
      },
    })
    await second.orchestrator.start()
    const snap = second.orchestrator.getSnapshot()
    check('BOOT-07 マスタ取得失敗でも既存マスタで継続・readyStale',
      snap.phase === 'readyStale' && snap.userData?.dataStatus.masterSource === 'local' &&
        snap.userData?.dataStatus.masterError?.kind === 'MasterDataError')
    const masters = await snap.userData!.repository.getMasters()
    check('BOOT-07 既存マスタが消えていない', masters.masters.genres.length === 8)
    await second.orchestrator.signOut()
  }

  // ---- BOOT-08: マスタ取得失敗・Dexieも空 ----
  {
    const uid = nextUid()
    const { orchestrator } = makeOrchestrator(uid, {
      fetchMastersFn: async () => {
        throw new Error('network down')
      },
    })
    await orchestrator.start()
    const snap = orchestrator.getSnapshot()
    check('BOOT-08 Dexie空なら固定マスタで継続・サーバー未取得と区別',
      snap.phase === 'readyStale' && snap.userData?.dataStatus.masterSource === 'fixed' &&
        snap.userData?.dataStatus.masterError !== null)
    const masters = await snap.userData!.repository.getMasters()
    check('BOOT-08 固定マスタでラベル表示できる',
      masters.source === 'fixed' && masters.masters.genres[0]?.label === '和食')
    await orchestrator.signOut()
  }

  // ---- BOOT-09: 必須コード欠落応答で既存マスタを上書きしない ----
  {
    const uid = nextUid()
    const first = makeOrchestrator(uid)
    await first.orchestrator.start()
    await first.orchestrator.signOut()
    const broken = fixedMasters()
    broken.genres = broken.genres.filter((g) => g.code !== 'washoku')
    broken.genres[0] = { ...broken.genres[0], label: '書き換えられたラベル' }
    const second = makeOrchestrator(uid, { fetchMastersFn: async () => broken })
    await second.orchestrator.start()
    const snap = second.orchestrator.getSnapshot()
    const masters = await snap.userData!.repository.getMasters()
    check('BOOT-09 必須コード欠落時は既存マスタを上書きしない',
      snap.userData?.dataStatus.masterSource === 'local' &&
        masters.masters.genres.some((g) => g.code === 'washoku') &&
        !masters.masters.genres.some((g) => g.label === '書き換えられたラベル'))
    await second.orchestrator.signOut()
  }

  // ---- UI-E4-06: ローカルデータなしで同期失敗→再試行 ----
  {
    const uid = nextUid()
    let attempts = 0
    const { orchestrator } = makeOrchestrator(uid, {
      syncRunner: async () => {
        attempts++
        if (attempts === 1) throw new Error('rpc down')
        return { upperRevision: 0, appliedChanges: 0, cursor: 0 }
      },
    })
    await orchestrator.start()
    let snap = orchestrator.getSnapshot()
    const home = await snap.userData!.repository.getHomeData()
    check('UI-E4-06 同期失敗でも空表示＋readyStale（無限ローディングにしない）',
      snap.phase === 'readyStale' && home.hasLocalData === false &&
        snap.userData!.syncController.getState().status === 'failed')
    await orchestrator.retrySync()
    snap = orchestrator.getSnapshot()
    check('UI-E4-06 再試行で同期成功しreadyへ',
      snap.phase === 'ready' && attempts === 2 &&
        snap.userData!.syncController.getState().status === 'success')
    await orchestrator.signOut()
  }

  // ---- BOOT-10: Dexie削除状態（空DB）から同期で復旧 ----
  {
    const uid = nextUid()
    const serverRecipe = recipeRow({ id: 'srv10', title: '復旧レシピ', owner_id: uid, sync_revision: 3 })
    const { orchestrator } = makeOrchestrator(uid, {
      syncRunner: (db, syncUid) =>
        new SyncClient({
          rpc: async () => ({
            changes: [{ table: 'recipes', op: 'upsert', sync_revision: 3, row: serverRecipe }],
            next_cursor: 3,
            upper_revision: 3,
            has_more: false,
          }) as SyncPage,
          store: new DexieChangeStore(db),
          uid: syncUid,
        }).syncCycle(),
    })
    await orchestrator.start()
    const snap = orchestrator.getSnapshot()
    const home = await snap.userData!.repository.getHomeData()
    const drafts = await snap.userData!.db.drafts.toArray()
    check('BOOT-10 空DBから同期しサーバーデータを復旧する',
      snap.phase === 'ready' && home.recent.some((r) => r.title === '復旧レシピ'))
    check('BOOT-10 下書きは復旧対象に含めない（空のまま）', drafts.length === 0)
    await orchestrator.signOut()
  }

  // ---- BOOT-11: VersionErrorは自動削除せずfatalDataError ----
  {
    const uid = nextUid()
    const { orchestrator } = makeOrchestrator(uid, {
      openDb: async () => {
        throw Object.assign(new Error('version'), { name: 'VersionError' })
      },
    })
    await orchestrator.start()
    const snap = orchestrator.getSnapshot()
    check('BOOT-11 VersionErrorはfatalDataError・StorageError・userDataなし',
      snap.phase === 'fatalDataError' && snap.error?.kind === 'StorageError' &&
        snap.userData === null)
  }

  // ---- オフライン暫定表示ではマスタ取得・同期を行わない ----
  {
    const uid = nextUid()
    let masterCalls = 0
    let syncCalls = 0
    const { orchestrator } = makeOrchestrator(uid, {
      online: false,
      fetchMastersFn: async () => {
        masterCalls++
        return fixedMasters()
      },
      syncRunner: async () => {
        syncCalls++
        return { upperRevision: 0, appliedChanges: 0, cursor: 0 }
      },
    })
    await orchestrator.start()
    const snap = orchestrator.getSnapshot()
    check('オフライン暫定表示はマスタ取得・同期を行わない（第4.5節）',
      snap.phase === 'readyStale' && snap.userData?.readOnly === true &&
        masterCalls === 0 && syncCalls === 0)
    check('UI-E4-07 オフライン時は同期状態idle・読み取り専用',
      snap.userData!.syncController.getState().status === 'idle')
    await orchestrator.signOut()
  }

  // ---- ソース確認 ----
  {
    const homeSource = readFileSync(path.join(process.cwd(), 'src/pages/Home.tsx'), 'utf8')
    check('Homeはモックストアを参照しない', !homeSource.includes("from '../store'"))
    check('Homeカードは読み取り専用（clickable・遷移なし）',
      !homeSource.includes('clickable') && !homeSource.includes('navigate'))
    check('表示名NULLは画面上「未設定」表示のみ', homeSource.includes("'未設定'"))
    const appSource = readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8')
    check('AppはinitialSyncingでもHomeを先行表示する',
      appSource.includes("case 'initialSyncing':") && appSource.includes('<Home />'))
  }

  console.log(`e4-home-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
