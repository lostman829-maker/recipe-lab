// E3 データ層の実 Dexie（IndexedDB）検証。
// fake-indexeddb を IndexedDB 実装として使い、実際の RecipeDb に
// 対する保存・削除・再適用・接続の開閉・DB 削除を検証する。
// 実行：node scripts/e3-dexie-checks.mjs
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import {
  DexieChangeStore,
  DexieDraftStore,
  RecipeDb,
  dbNameForUser,
  deletionLogKey,
  openUserDb,
} from '../src/data/db'
import { applyChanges } from '../src/data/sync'
import { SessionAbortedError, SessionManager } from '../src/data/session'
import { discardDraft, loadDraft, saveDraft } from '../src/data/drafts'
import type { SyncChange } from '../src/data/schema'

let passed = 0
let failed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++
    console.log(`  ok: ${name}`)
  } else {
    failed++
    failures.push(name)
    console.log(`  FAIL: ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const methodSeed: SyncChange[] = [
  {
    table: 'recipe_methods',
    op: 'upsert',
    sync_revision: 1,
    row: {
      recipe_id: 'r1',
      method_code: 'grill',
      created_at: '2026-12-08T00:00:00Z',
      sync_revision: 1,
    },
  },
  {
    table: 'recipe_methods',
    op: 'upsert',
    sync_revision: 2,
    row: {
      recipe_id: 'r1',
      method_code: 'simmer',
      created_at: '2026-12-08T00:00:00Z',
      sync_revision: 2,
    },
  },
]

const methodDeletePage: SyncChange[] = [
  {
    table: 'recipe_methods',
    op: 'delete',
    sync_revision: 3,
    row_key: { recipe_id: 'r1', method_code: 'grill' },
  },
  {
    table: 'recipe_tags',
    op: 'delete',
    sync_revision: 4,
    row_key: { recipe_id: 'r1', tag_id: 't1' },
  },
]

async function testDexieStore(): Promise<void> {
  console.log('== Dexie store: save / delete / reapply ==')
  const uid = 'test-user-a'
  await Dexie.delete(dbNameForUser(uid))
  const db = new RecipeDb(uid)
  await db.open()
  const store = new DexieChangeStore(db)
  check('store uid matches db uid', store.uid === uid)

  // 保存：upsert が実 DB に入る。
  await applyChanges(store, methodSeed)
  check('methods saved', (await db.recipe_methods.count()) === 2)

  // カーソルの往復。
  await store.putCursor(7, 10)
  const cursor = await store.getCursor()
  check('cursor round-trip', cursor.cursor === 7 && cursor.upperRevision === 10)

  // 下書きの保存・読込・破棄（実 Dexie 経由）。
  const draftStore = new DexieDraftStore(db)
  await saveDraft(draftStore, 'recipe-form:new', 'recipe-form', { title: 'カレー' })
  const loaded = await loadDraft(draftStore, 'recipe-form:new')
  check('draft round-trip on Dexie', loaded?.payload.title === 'カレー')
  await discardDraft(draftStore, 'recipe-form:new')
  check('draft discarded on Dexie', (await loadDraft(draftStore, 'recipe-form:new')) === undefined)

  // 削除ページの適用→同じページの再適用で、監査ログは重複しない。
  await applyChanges(store, methodDeletePage)
  check('row deleted', (await db.recipe_methods.count()) === 1)
  check('deletion log has 2 unique events', (await db.sync_deletion_log.count()) === 2)
  await applyChanges(store, methodDeletePage)
  check(
    'reapply does not duplicate deletion log',
    (await db.sync_deletion_log.count()) === 2,
    `count=${await db.sync_deletion_log.count()}`,
  )
  const logKeys = (await db.sync_deletion_log.toArray()).map((r) => r.key).sort()
  const expectedKeys = [
    deletionLogKey('recipe_methods', { recipe_id: 'r1', method_code: 'grill' }, 3),
    deletionLogKey('recipe_tags', { recipe_id: 'r1', tag_id: 't1' }, 4),
  ].sort()
  check(
    'deletion log keys are the (table,rowKey,revision) identities',
    JSON.stringify(logKeys) === JSON.stringify(expectedKeys),
    logKeys.join(','),
  )
  check(
    'deletionLogKey is key-order independent',
    deletionLogKey('recipe_tags', { tag_id: 't1', recipe_id: 'r1' }, 4) ===
      deletionLogKey('recipe_tags', { recipe_id: 'r1', tag_id: 't1' }, 4),
  )

  // 閉じて開き直してもデータが残る（再試行・再開の前提）。
  db.close()
  check('db closed', !db.isOpen())
  const reopened = new RecipeDb(uid)
  await reopened.open()
  check(
    'data survives close/reopen',
    (await reopened.recipe_methods.count()) === 1 &&
      (await reopened.sync_deletion_log.count()) === 2,
  )
  reopened.close()
  await Dexie.delete(dbNameForUser(uid))
}

async function testSessionWithRealDb(): Promise<void> {
  console.log('== session + real Dexie: close on logout/switch, delete targeting ==')
  const session = new SessionManager()

  // ユーザー B の DB を開いて登録する。
  await Dexie.delete(dbNameForUser('test-user-b'))
  await session.switchUser('test-user-b')
  const dbB = await openUserDb(session, 'test-user-b')
  check('db B open and registered', dbB.isOpen() && session.connectedUid === 'test-user-b')

  // ログアウトで B の接続が閉じられる（DB 自体は残る）。
  await session.logout()
  check('logout closes db B connection', !dbB.isOpen())
  check('db B still exists after logout', await Dexie.exists(dbNameForUser('test-user-b')))

  // ユーザー C で開き直し、別ユーザー B のデータ削除では C の接続に触れない。
  await session.switchUser('test-user-c')
  await Dexie.delete(dbNameForUser('test-user-c'))
  const dbC = await openUserDb(session, 'test-user-c')
  await session.deleteLocalData('test-user-b')
  check('db B deleted', !(await Dexie.exists(dbNameForUser('test-user-b'))))
  check('db C connection untouched by deleting B', dbC.isOpen() && session.connectedUid === 'test-user-c')

  // 自分（C）のデータ削除では、接続を閉じてから DB が消える。
  await session.deleteLocalData('test-user-c')
  check('db C closed before delete', !dbC.isOpen())
  check('db C deleted', !(await Dexie.exists(dbNameForUser('test-user-c'))))
  check('connection registry cleared', session.connectedUid === null)

  // ユーザー切替でも旧ユーザーの接続が閉じられる。
  await session.switchUser('test-user-d')
  await Dexie.delete(dbNameForUser('test-user-d'))
  const dbD = await openUserDb(session, 'test-user-d')
  await session.switchUser('test-user-e')
  check('switchUser closes previous user db', !dbD.isOpen())
  await Dexie.delete(dbNameForUser('test-user-d'))
  await Dexie.delete(dbNameForUser('test-user-e'))
}

async function testOpenUserDbRace(): Promise<void> {
  console.log('== openUserDb race: user switch while A is still opening ==')
  const session = new SessionManager()
  const uidA = 'race-user-a'
  const uidB = 'race-user-b'
  await Dexie.delete(dbNameForUser(uidA))
  await Dexie.delete(dbNameForUser(uidB))

  // A の DB オープンだけをゲートで止め、完了タイミングを制御する。
  // openUserDb は new RecipeDb(uid) の後に db.open() を呼ぶため、
  // プロトタイプの open を差し替えれば順序を再現できる。
  const originalOpen = RecipeDb.prototype.open
  const holderA: { db: RecipeDb | null } = { db: null }
  let markOpenAStarted: () => void = () => undefined
  let releaseOpenA: () => void = () => undefined
  const openAStarted = new Promise<void>((resolve) => {
    markOpenAStarted = resolve
  })
  const gateA = new Promise<void>((resolve) => {
    releaseOpenA = resolve
  })
  RecipeDb.prototype.open = (async function (this: RecipeDb) {
    if (this.uid === uidA) {
      holderA.db = this
      markOpenAStarted()
      await gateA
    }
    return originalOpen.call(this)
  }) as typeof originalOpen

  try {
    await session.switchUser(uidA)
    // A のオープンを開始する。open() の完了はゲートで止まっている。
    let resolvedA = false
    let errorA: unknown = null
    const settledA = openUserDb(session, uidA).then(
      () => {
        resolvedA = true
      },
      (e: unknown) => {
        errorA = e
      },
    )
    await openAStarted

    // オープン待機中に B へ切り替え、B の接続登録まで完了させる。
    await session.switchUser(uidB)
    const dbB = await openUserDb(session, uidB)
    check(
      'race: B registered while A still opening',
      session.connectedUid === uidB && dbB.isOpen(),
    )

    // A のオープンを完了させる。セッションは既に B なので、A は登録
    // されずに閉じられ、SessionAbortedError で中断するはず。
    releaseOpenA()
    await settledA
    check(
      'race: stale A open aborted',
      !resolvedA && errorA instanceof SessionAbortedError,
      String(errorA),
    )
    check('race: A db closed', holderA.db !== null && !holderA.db.isOpen())
    check(
      'race: B connection survives A open completion',
      session.connectedUid === uidB && dbB.isOpen(),
    )

    await session.logout()
    check('race: logout closes B connection', !dbB.isOpen())
  } finally {
    RecipeDb.prototype.open = originalOpen
    await Dexie.delete(dbNameForUser(uidA))
    await Dexie.delete(dbNameForUser(uidB))
  }
}

async function testUpgradeFromV1(): Promise<void> {
  console.log('== Dexie schema upgrade: v1 DB opened by current code ==')
  // E3 初版（v1）のスキーマだけを持つ DB を先に作る。
  const name = dbNameForUser('upgradecheck')
  await Dexie.delete(name)
  const v1 = new Dexie(name)
  v1.version(1).stores({
    recipes: 'id, owner_id, updated_at, sync_revision',
    sync_deletions_log: '++id, table, syncRevision',
  })
  await v1.open()
  await v1.table('sync_deletions_log').add({
    table: 'recipe_tags',
    rowKey: { recipe_id: 'r', tag_id: 't' },
    syncRevision: 9,
    appliedAt: 'x',
  })
  v1.close()

  // 現行コードで開き直しても UpgradeError にならず、新テーブルが使える。
  const db = new RecipeDb('upgradecheck')
  await db.open()
  check('v1 db upgrades and opens', db.isOpen() && db.verno === 2)
  await db.sync_deletion_log.put({
    key: deletionLogKey('recipe_tags', { recipe_id: 'r', tag_id: 't' }, 9),
    table: 'recipe_tags',
    rowKey: { recipe_id: 'r', tag_id: 't' },
    syncRevision: 9,
    appliedAt: new Date().toISOString(),
  })
  check('new deletion log table usable after upgrade', (await db.sync_deletion_log.count()) === 1)
  db.close()
  await Dexie.delete(name)
}

async function main(): Promise<void> {
  await testDexieStore()
  await testSessionWithRealDb()
  await testOpenUserDbRace()
  await testUpgradeFromV1()
  console.log(`\nE3 Dexie checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    console.log(`failures: ${failures.join(', ')}`)
    process.exitCode = 1
  }
}

await main()
