// E4-7 ライブテスト整備（モックRPC＋実Dexie/fake-indexeddb、実環境接続なし）。
// 対象: LIVE-03〜08、LIVE-13・14 のモック可能部分。
// 実環境ログイン・実RPC・実測（通信量/所要時間）・実機/実ブラウザ確認は
// E4-8へ延期済み（復旧方式A）。ここではサーバー応答をモックで再現し、
// SyncClient のページング・カーソル・世代ガード・ユーザー分離を検証する。
// 使い方: node scripts/e4-live-checks.mjs

import 'fake-indexeddb/auto'
import { DexieChangeStore, RecipeDb } from '../src/data/db'
import { SessionManager } from '../src/data/session'
import { SyncAbortedError, SyncClient, type SyncRpc } from '../src/data/sync'
import type {
  RecipeMethodRow,
  RecipeRow,
  RecipeTagRow,
  SyncChange,
  SyncPage,
  TagRow,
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
  return `44444444-4444-4444-8444-${String(uidCounter).padStart(12, '0')}`
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function recipeRow(id: string, ownerId: string, syncRevision: number): RecipeRow {
  return {
    id,
    owner_id: ownerId,
    title: `title-${id}`,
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
    sync_revision: syncRevision,
  }
}

function upsertRecipe(id: string, ownerId: string, rev: number): SyncChange {
  return { table: 'recipes', op: 'upsert', sync_revision: rev, row: recipeRow(id, ownerId, rev) }
}

interface RpcCall {
  cursor: number
  upper: number | null
  limit: number
}

/**
 * get_sync_changes のモックサーバー。
 * - p_upper が null の新規サイクルでは現在の最大 sync_revision を上限 R とする。
 * - cursor < sync_revision <= R の変更を昇順に limit 件返す。
 * - has_more のとき next_cursor は最後の変更のリビジョン、完了時は R。
 */
function mockServer(initial: SyncChange[]) {
  const changes = [...initial].sort((a, b) => a.sync_revision - b.sync_revision)
  const calls: RpcCall[] = []
  const rpc: SyncRpc = async ({ cursor, upper, limit }) => {
    calls.push({ cursor, upper, limit })
    const upperRevision =
      upper ?? changes.reduce((max, c) => Math.max(max, c.sync_revision), 0)
    const inRange = changes.filter(
      (c) => c.sync_revision > cursor && c.sync_revision <= upperRevision,
    )
    const pageChanges = inRange.slice(0, limit)
    const hasMore = inRange.length > limit
    return {
      changes: pageChanges,
      next_cursor: hasMore
        ? pageChanges[pageChanges.length - 1].sync_revision
        : upperRevision,
      upper_revision: upperRevision,
      has_more: hasMore,
    } as SyncPage
  }
  return {
    rpc,
    calls,
    add(change: SyncChange) {
      changes.push(change)
      changes.sort((a, b) => a.sync_revision - b.sync_revision)
    },
  }
}

async function openDb(uid: string): Promise<RecipeDb> {
  const db = new RecipeDb(uid)
  await db.open()
  return db
}

async function main() {
  // ---- LIVE-03: A/B それぞれの Dexie に自分のデータだけ入る（混入ゼロ） ----
  {
    const uidA = nextUid()
    const uidB = nextUid()
    const dbA = await openDb(uidA)
    const dbB = await openDb(uidB)
    const serverA = mockServer([
      upsertRecipe('a-r1', uidA, 1),
      upsertRecipe('a-r2', uidA, 2),
      {
        table: 'tags',
        op: 'upsert',
        sync_revision: 3,
        row: {
          id: 'a-t1',
          owner_id: uidA,
          name: 'Aのタグ',
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
          revision: 1,
          deleted_at: null,
          sync_revision: 3,
        } as TagRow,
      },
    ])
    const serverB = mockServer([
      upsertRecipe('b-r1', uidB, 1),
      upsertRecipe('b-r2', uidB, 2),
      upsertRecipe('b-r3', uidB, 3),
    ])
    const session = new SessionManager()
    await session.switchUser(uidA)
    await new SyncClient({
      rpc: serverA.rpc,
      store: new DexieChangeStore(dbA),
      session,
      uid: uidA,
    }).syncCycle()
    await session.switchUser(uidB)
    await new SyncClient({
      rpc: serverB.rpc,
      store: new DexieChangeStore(dbB),
      session,
      uid: uidB,
    }).syncCycle()

    const recipesA = await dbA.recipes.toArray()
    const recipesB = await dbB.recipes.toArray()
    const tagsA = await dbA.tags.toArray()
    const tagsB = await dbB.tags.toArray()
    check(
      'LIVE-03 AのDexieにはAのレシピだけが入る',
      recipesA.length === 2 &&
        recipesA.every((r) => r.owner_id === uidA && r.id.startsWith('a-')),
    )
    check(
      'LIVE-03 BのDexieにはBのレシピだけが入る',
      recipesB.length === 3 &&
        recipesB.every((r) => r.owner_id === uidB && r.id.startsWith('b-')),
    )
    check(
      'LIVE-03 他ユーザーのタグが混入しない',
      tagsA.length === 1 && tagsA[0].owner_id === uidA && tagsB.length === 0,
    )
    check(
      'LIVE-03 A/Bのカーソルは各自のDBで独立している',
      (await new DexieChangeStore(dbA).getCursor()).cursor === 3 &&
        (await new DexieChangeStore(dbB).getCursor()).cursor === 3,
    )
    // 同期先DBと同期対象ユーザーの不一致は開始前に弾く（誤書き込み防止）
    let mismatchRejected = false
    try {
      await new SyncClient({
        rpc: serverA.rpc,
        store: new DexieChangeStore(dbB),
        session,
        uid: uidA,
      }).syncCycle()
    } catch {
      mismatchRejected = true
    }
    check('LIVE-03 別ユーザーのDBへの同期は開始前に拒否される', mismatchRejected)
    check(
      'LIVE-03 拒否後もBのDexieにAのデータは入っていない',
      (await dbB.recipes.toArray()).every((r) => r.owner_id === uidB),
    )
    dbA.close()
    dbB.close()
  }

  // ---- LIVE-04: 200件超の複数ページ同期で上限R維持・欠落/重複なし ----
  {
    const uid = nextUid()
    const db = await openDb(uid)
    const total = 250
    const initial: SyncChange[] = []
    for (let rev = 1; rev <= total; rev++) {
      initial.push(upsertRecipe(`r-${rev}`, uid, rev))
    }
    const server = mockServer(initial)
    // 1ページ目取得後にサーバーへ新規変更（rev 251）が入っても、
    // このサイクルの上限R=250は維持され、251は取り込まれない。
    let firstCall = true
    const rpc: SyncRpc = async (args) => {
      const page = await server.rpc(args)
      if (firstCall) {
        firstCall = false
        server.add(upsertRecipe('r-251', uid, 251))
      }
      return page
    }
    const result = await new SyncClient({
      rpc,
      store: new DexieChangeStore(db),
      uid,
    }).syncCycle()
    const recipes = await db.recipes.toArray()
    const ids = new Set(recipes.map((r) => r.id))
    check(
      'LIVE-04 250件が欠落・重複なくDexieへ入る',
      recipes.length === total && ids.size === total,
    )
    check(
      'LIVE-04 既定limit 200で2ページに分かれる',
      server.calls.length === 2 && server.calls.every((c) => c.limit === 200),
    )
    check(
      'LIVE-04 新規サイクルはp_cursor=0・p_upper=NULLで開始する',
      server.calls[0].cursor === 0 && server.calls[0].upper === null,
    )
    check(
      'LIVE-04 2ページ目はnext_cursorと確定済み上限Rを引き継ぐ',
      server.calls[1].cursor === 200 && server.calls[1].upper === total,
    )
    check(
      'LIVE-04 サイクル途中の新規変更（上限R超）は取り込まれない',
      !ids.has('r-251') && result.upperRevision === total && result.cursor === total,
    )
    check(
      'LIVE-04 適用件数とカーソルが上限Rに一致する',
      result.appliedChanges === total &&
        (await new DexieChangeStore(db).getCursor()).cursor === total,
    )
    // 次サイクルでは rev 251 が取り込まれる
    await new SyncClient({ rpc: server.rpc, store: new DexieChangeStore(db), uid }).syncCycle()
    check(
      'LIVE-04 次サイクルで上限R超だった変更が取り込まれる',
      (await db.recipes.count()) === 251,
    )
    db.close()
  }

  // ---- LIVE-05: 調理方法/タグ付け替え削除イベント同期 ----
  {
    const uid = nextUid()
    const db = await openDb(uid)
    const methods: RecipeMethodRow[] = [
      { recipe_id: 'r1', method_code: 'grill', created_at: '2026-12-01T00:00:00Z', sync_revision: 1 },
      { recipe_id: 'r1', method_code: 'oven', created_at: '2026-12-01T00:00:00Z', sync_revision: 2 },
      { recipe_id: 'r2', method_code: 'grill', created_at: '2026-12-01T00:00:00Z', sync_revision: 3 },
    ]
    const recipeTags: RecipeTagRow[] = [
      { recipe_id: 'r1', tag_id: 't1', created_at: '2026-12-01T00:00:00Z', sync_revision: 4 },
      { recipe_id: 'r1', tag_id: 't2', created_at: '2026-12-01T00:00:00Z', sync_revision: 5 },
      { recipe_id: 'r2', tag_id: 't1', created_at: '2026-12-01T00:00:00Z', sync_revision: 6 },
    ]
    const changes: SyncChange[] = [
      ...methods.map(
        (row): SyncChange => ({
          table: 'recipe_methods',
          op: 'upsert',
          sync_revision: row.sync_revision,
          row,
        }),
      ),
      ...recipeTags.map(
        (row): SyncChange => ({
          table: 'recipe_tags',
          op: 'upsert',
          sync_revision: row.sync_revision,
          row,
        }),
      ),
      // 付け替え削除: r1 の grill と r1-t1 だけを外す
      {
        table: 'recipe_methods',
        op: 'delete',
        sync_revision: 10,
        row_key: { recipe_id: 'r1', method_code: 'grill' },
      },
      {
        table: 'recipe_tags',
        op: 'delete',
        sync_revision: 11,
        row_key: { recipe_id: 'r1', tag_id: 't1' },
      },
    ]
    const server = mockServer(changes)
    await new SyncClient({ rpc: server.rpc, store: new DexieChangeStore(db), uid }).syncCycle()
    const remainingMethods = await db.recipe_methods.toArray()
    const remainingTags = await db.recipe_tags.toArray()
    check(
      'LIVE-05 削除対象の調理方法だけが消え、他は残る',
      remainingMethods.length === 2 &&
        remainingMethods.some((m) => m.recipe_id === 'r1' && m.method_code === 'oven') &&
        remainingMethods.some((m) => m.recipe_id === 'r2' && m.method_code === 'grill') &&
        !remainingMethods.some((m) => m.recipe_id === 'r1' && m.method_code === 'grill'),
    )
    check(
      'LIVE-05 削除対象のタグ付けだけが消え、他は残る',
      remainingTags.length === 2 &&
        remainingTags.some((t) => t.recipe_id === 'r1' && t.tag_id === 't2') &&
        remainingTags.some((t) => t.recipe_id === 'r2' && t.tag_id === 't1') &&
        !remainingTags.some((t) => t.recipe_id === 'r1' && t.tag_id === 't1'),
    )
    const logAfterFirst = await db.sync_deletion_log.toArray()
    check(
      'LIVE-05 削除監査ログが削除イベントごとに1件ずつ記録される',
      logAfterFirst.length === 2 &&
        logAfterFirst.some((l) => l.table === 'recipe_methods' && l.syncRevision === 10) &&
        logAfterFirst.some((l) => l.table === 'recipe_tags' && l.syncRevision === 11),
    )
    // 同じ変更列を再適用（新規サイクルで全件再取得）しても結果は同じで、
    // 監査ログも重複しない（冪等）。
    await new SyncClient({ rpc: server.rpc, store: new DexieChangeStore(db), uid }).syncCycle()
    check(
      'LIVE-05 再適用しても行数と監査ログが重複しない',
      (await db.recipe_methods.count()) === 2 &&
        (await db.recipe_tags.count()) === 2 &&
        (await db.sync_deletion_log.count()) === 2,
    )
    db.close()
  }

  // ---- LIVE-06: 同期途中切断で適用済みページまでだけカーソル進行、再試行で完了 ----
  {
    const uid = nextUid()
    const db = await openDb(uid)
    const initial: SyncChange[] = []
    for (let rev = 1; rev <= 30; rev++) initial.push(upsertRecipe(`r-${rev}`, uid, rev))
    const server = mockServer(initial)
    let callCount = 0
    const flakyRpc: SyncRpc = async (args) => {
      callCount++
      if (callCount === 2) throw new Error('network disconnected (mock)')
      return server.rpc(args)
    }
    let failedOnce = false
    try {
      await new SyncClient({
        rpc: flakyRpc,
        store: new DexieChangeStore(db),
        uid,
        limit: 10,
      }).syncCycle()
    } catch {
      failedOnce = true
    }
    const savedAfterFailure = await new DexieChangeStore(db).getCursor()
    check('LIVE-06 途中切断でサイクルは失敗として伝播する', failedOnce)
    check(
      'LIVE-06 カーソルは適用済み1ページ目（rev 10）までだけ進む',
      savedAfterFailure.cursor === 10 && savedAfterFailure.upperRevision === 30,
    )
    check(
      'LIVE-06 未適用ページのデータはDexieへ入っていない',
      (await db.recipes.count()) === 10,
    )
    const retry = await new SyncClient({
      rpc: server.rpc,
      store: new DexieChangeStore(db),
      uid,
      limit: 10,
    }).syncCycle()
    check(
      'LIVE-06 再試行で残りページが適用され完了する',
      retry.cursor === 30 && (await db.recipes.count()) === 30,
    )
    check(
      'LIVE-06 再試行は保存済みカーソルから再開する',
      server.calls.some((c) => c.cursor === 10 && c.upper === 30),
    )
    db.close()
  }

  // ---- LIVE-07: 同期中ログアウトで応答が適用されずカーソルが不当に進まない ----
  {
    const uid = nextUid()
    const db = await openDb(uid)
    const session = new SessionManager()
    await session.switchUser(uid)
    const gate = deferred<SyncPage>()
    const rpc: SyncRpc = () => gate.promise
    const syncPromise = new SyncClient({
      rpc,
      store: new DexieChangeStore(db),
      session,
      uid,
    }).syncCycle()
    // RPC応答待ちの間にログアウトする
    await session.logout()
    gate.resolve({
      changes: [upsertRecipe('stale-r1', uid, 5)],
      next_cursor: 5,
      upper_revision: 5,
      has_more: false,
    })
    let aborted = false
    try {
      await syncPromise
    } catch (error) {
      aborted = error instanceof SyncAbortedError
    }
    const saved = await new DexieChangeStore(db).getCursor()
    check('LIVE-07 ログアウト後の応答はSyncAbortedErrorで破棄される', aborted)
    check('LIVE-07 破棄された応答はDexieへ適用されない', (await db.recipes.count()) === 0)
    check(
      'LIVE-07 カーソルが不当に進まない',
      saved.cursor === 0 && saved.upperRevision === null,
    )
    db.close()
  }
  {
    // 2ページ目待ちの間にログアウトした場合、適用済み1ページ目までで止まる
    const uid = nextUid()
    const db = await openDb(uid)
    const session = new SessionManager()
    await session.switchUser(uid)
    const initial: SyncChange[] = []
    for (let rev = 1; rev <= 20; rev++) initial.push(upsertRecipe(`r-${rev}`, uid, rev))
    const server = mockServer(initial)
    const gate = deferred<void>()
    let callCount = 0
    const rpc: SyncRpc = async (args) => {
      callCount++
      if (callCount === 2) await gate.promise
      return server.rpc(args)
    }
    const syncPromise = new SyncClient({
      rpc,
      store: new DexieChangeStore(db),
      session,
      uid,
      limit: 10,
    }).syncCycle()
    for (let i = 0; i < 200 && callCount < 2; i++) {
      await new Promise((r) => setTimeout(r, 5))
    }
    await session.logout()
    gate.resolve()
    let aborted = false
    try {
      await syncPromise
    } catch (error) {
      aborted = error instanceof SyncAbortedError
    }
    const saved = await new DexieChangeStore(db).getCursor()
    check('LIVE-07 途中ログアウトで残りページは破棄される', aborted)
    check(
      'LIVE-07 適用済みページ分だけが残り、カーソルもそこまで',
      (await db.recipes.count()) === 10 &&
        saved.cursor === 10 &&
        saved.upperRevision === 20,
    )
    db.close()
  }

  // ---- LIVE-08: 同期中A→B切替でAの同期破棄、BのDBへ書かれない ----
  {
    const uidA = nextUid()
    const uidB = nextUid()
    const dbA = await openDb(uidA)
    const dbB = await openDb(uidB)
    const session = new SessionManager()
    await session.switchUser(uidA)
    const gate = deferred<SyncPage>()
    const syncPromise = new SyncClient({
      rpc: () => gate.promise,
      store: new DexieChangeStore(dbA),
      session,
      uid: uidA,
    }).syncCycle()
    await session.switchUser(uidB)
    gate.resolve({
      changes: [upsertRecipe('a-stale', uidA, 5)],
      next_cursor: 5,
      upper_revision: 5,
      has_more: false,
    })
    let aborted = false
    try {
      await syncPromise
    } catch (error) {
      aborted = error instanceof SyncAbortedError
    }
    check('LIVE-08 A→B切替でAの同期は破棄される', aborted)
    check(
      'LIVE-08 Aの遅延応答はAのDexieにも適用されない',
      (await dbA.recipes.count()) === 0 &&
        (await new DexieChangeStore(dbA).getCursor()).cursor === 0,
    )
    check('LIVE-08 BのDBへAのデータが書かれない', (await dbB.recipes.count()) === 0)
    // 切替後、B自身の同期は正常に完了し、Bのデータだけが入る
    const serverB = mockServer([upsertRecipe('b-r1', uidB, 1)])
    await new SyncClient({
      rpc: serverB.rpc,
      store: new DexieChangeStore(dbB),
      session,
      uid: uidB,
    }).syncCycle()
    const recipesB = await dbB.recipes.toArray()
    check(
      'LIVE-08 切替後のBの同期はBのデータだけで完了する',
      recipesB.length === 1 && recipesB[0].owner_id === uidB,
    )
    dbA.close()
    dbB.close()
  }

  // ---- LIVE-13: 変更なしで新規サイクル再実行してもDexie内容同一 ----
  {
    const uid = nextUid()
    const db = await openDb(uid)
    const initial: SyncChange[] = []
    for (let rev = 1; rev <= 25; rev++) initial.push(upsertRecipe(`r-${rev}`, uid, rev))
    initial.push({
      table: 'recipe_methods',
      op: 'upsert',
      sync_revision: 26,
      row: {
        recipe_id: 'r-1',
        method_code: 'grill',
        created_at: '2026-12-01T00:00:00Z',
        sync_revision: 26,
      } as RecipeMethodRow,
    })
    const server = mockServer(initial)
    const snapshot = async () =>
      JSON.stringify({
        recipes: (await db.recipes.toArray()).sort((a, b) => (a.id < b.id ? -1 : 1)),
        methods: await db.recipe_methods.toArray(),
        cursor: await new DexieChangeStore(db).getCursor(),
      })
    const first = await new SyncClient({
      rpc: server.rpc,
      store: new DexieChangeStore(db),
      uid,
      limit: 10,
    }).syncCycle()
    const before = await snapshot()
    const callsBefore = server.calls.length
    const second = await new SyncClient({
      rpc: server.rpc,
      store: new DexieChangeStore(db),
      uid,
      limit: 10,
    }).syncCycle()
    const after = await snapshot()
    const secondCycleCalls = server.calls.slice(callsBefore)
    // モックではページ数/件数を記録する。通信量・所要時間の実測は
    // 実環境部分としてE4-8に残す（docs/e4-test-results.md）。
    console.log(
      `LIVE-13 mock metrics: pages=${secondCycleCalls.length} ` +
        `appliedChanges=${second.appliedChanges} upperRevision=${second.upperRevision}`,
    )
    check('LIVE-13 変更なし再実行でもDexie内容が同一', before === after)
    check(
      'LIVE-13 欠落・重複がなく件数が維持される',
      (await db.recipes.count()) === 25 && (await db.recipe_methods.count()) === 1,
    )
    check(
      'LIVE-13 再実行は新規サイクル（p_cursor=0・p_upper=NULL）から始まる',
      secondCycleCalls[0].cursor === 0 && secondCycleCalls[0].upper === null,
    )
    check(
      'LIVE-13 上限Rとカーソルが前回と一致する',
      first.upperRevision === second.upperRevision && second.cursor === first.cursor,
    )
    db.close()
  }

  // ---- LIVE-14: 途中失敗後、保存済み(cursor,R)から再開しRを取り直さない ----
  {
    const uid = nextUid()
    const db = await openDb(uid)
    const initial: SyncChange[] = []
    for (let rev = 1; rev <= 30; rev++) initial.push(upsertRecipe(`r-${rev}`, uid, rev))
    const server = mockServer(initial)
    let callCount = 0
    const failingRpc: SyncRpc = async (args) => {
      callCount++
      if (callCount === 3) throw new Error('connection lost (mock)')
      return server.rpc(args)
    }
    let failedOnce = false
    try {
      await new SyncClient({
        rpc: failingRpc,
        store: new DexieChangeStore(db),
        uid,
        limit: 10,
      }).syncCycle()
    } catch {
      failedOnce = true
    }
    const saved = await new DexieChangeStore(db).getCursor()
    check(
      'LIVE-14 失敗時点で保存済み(cursor,R)が残る',
      failedOnce && saved.cursor === 20 && saved.upperRevision === 30,
    )
    // 失敗後にサーバー側で新規変更（rev 99）が入っても、再開時は
    // 保存済みR=30を引き継ぎ、Rを取り直さない。
    server.add(upsertRecipe('r-99', uid, 99))
    const callsBeforeResume = server.calls.length
    const resumed = await new SyncClient({
      rpc: server.rpc,
      store: new DexieChangeStore(db),
      uid,
      limit: 10,
    }).syncCycle()
    const resumeCalls = server.calls.slice(callsBeforeResume)
    check(
      'LIVE-14 再開は保存済み(cursor,R)から始まりp_upper=NULLで取り直さない',
      resumeCalls.length >= 1 &&
        resumeCalls[0].cursor === 20 &&
        resumeCalls[0].upper === 30 &&
        resumeCalls.every((c) => c.upper === 30),
    )
    check(
      'LIVE-14 再開サイクルは元の上限R=30で完了し、rev 99は含まない',
      resumed.upperRevision === 30 &&
        resumed.cursor === 30 &&
        (await db.recipes.count()) === 30 &&
        (await db.recipes.get('r-99')) === undefined,
    )
    // 次の新規サイクルで rev 99 が取り込まれる
    await new SyncClient({ rpc: server.rpc, store: new DexieChangeStore(db), uid }).syncCycle()
    check(
      'LIVE-14 次サイクルで新規変更が取り込まれる',
      (await db.recipes.get('r-99')) !== undefined,
    )
    db.close()
  }

  console.log(`e4-live-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
