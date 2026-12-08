// E3 データ層の認証なし検証（SYN / OFF / ACC のうち認証不要な部分）。
// 実行：node scripts/e3-checks.mjs（esbuild でバンドルして node で実行）
// ライブの認証付き同期テストは E3/E4 後に実施するため、ここでは行わない。

import {
  canonicalJson,
  canonicalNumberText,
  newRequestKey,
  requestHash,
} from '../src/data/canonical'
import {
  SyncAbortedError,
  SyncApplyError,
  SyncClient,
  SyncValidationError,
  applyChanges,
  validateSyncArgs,
  type ChangeStore,
  type SyncRpc,
} from '../src/data/sync'
import {
  discardDraft,
  loadDraft,
  saveDraft,
  type Draft,
  type DraftStore,
} from '../src/data/drafts'
import {
  SessionAbortedError,
  SessionManager,
  runGuarded,
  type LocalDbHandle,
} from '../src/data/session'
import type { RowKey, SyncChange, SyncPage, SyncRow, SyncTableName } from '../src/data/schema'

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

async function throwsAsync(name: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn()
    check(name, false, 'no error thrown')
  } catch {
    check(name, true)
  }
}

function throwsSync(name: string, fn: () => unknown): void {
  try {
    fn()
    check(name, false, 'no error thrown')
  } catch {
    check(name, true)
  }
}

// ---------- メモリ実装 ----------

class MemoryChangeStore implements ChangeStore {
  tables = new Map<SyncTableName, Map<string, SyncRow>>()
  deletions: { table: SyncTableName; rowKey: RowKey; syncRevision: number }[] = []
  cursor = 0
  upperRevision: number | null = null

  private keyOf(table: SyncTableName, row: SyncRow): string {
    if (table === 'recipe_tags') {
      const r = row as { recipe_id: string; tag_id: string }
      return `${r.recipe_id}|${r.tag_id}`
    }
    if (table === 'recipe_methods') {
      const r = row as { recipe_id: string; method_code: string }
      return `${r.recipe_id}|${r.method_code}`
    }
    return (row as { id: string }).id
  }

  private table(table: SyncTableName): Map<string, SyncRow> {
    let t = this.tables.get(table)
    if (!t) {
      t = new Map()
      this.tables.set(table, t)
    }
    return t
  }

  async upsert(table: SyncTableName, row: SyncRow): Promise<void> {
    this.table(table).set(this.keyOf(table, row), row)
  }

  async deleteRow(table: SyncTableName, rowKey: RowKey): Promise<void> {
    const t = this.table(table)
    const key =
      table === 'recipe_tags'
        ? `${rowKey.recipe_id}|${rowKey.tag_id}`
        : `${rowKey.recipe_id}|${rowKey.method_code}`
    t.delete(key)
  }

  async logDeletion(
    table: SyncTableName,
    rowKey: RowKey,
    syncRevision: number,
  ): Promise<void> {
    // ChangeStore の契約どおり (table, rowKey, syncRevision) で一意化する
    // （Dexie 実装の一意キー put と同じ意味論）。
    const key = `${table}|${syncRevision}|${JSON.stringify(rowKey)}`
    const dup = this.deletions.some(
      (d) => `${d.table}|${d.syncRevision}|${JSON.stringify(d.rowKey)}` === key,
    )
    if (!dup) this.deletions.push({ table, rowKey, syncRevision })
  }

  async getCursor(): Promise<{ cursor: number; upperRevision: number | null }> {
    return { cursor: this.cursor, upperRevision: this.upperRevision }
  }

  async putCursor(cursor: number, upperRevision: number): Promise<void> {
    this.cursor = cursor
    this.upperRevision = upperRevision
  }

  count(table: SyncTableName): number {
    return this.table(table).size
  }
}

class MemoryDraftStore implements DraftStore {
  drafts = new Map<string, Draft>()
  async getDraft(key: string): Promise<Draft | undefined> {
    return this.drafts.get(key)
  }
  async putDraft(draft: Draft): Promise<void> {
    this.drafts.set(draft.key, draft)
  }
  async deleteDraft(key: string): Promise<void> {
    this.drafts.delete(key)
  }
  async listDrafts(kind: Draft['kind']): Promise<Draft[]> {
    return [...this.drafts.values()].filter((d) => d.kind === kind)
  }
}

// ---------- 1. 正規化 JSON / ハッシュ（IDM-09/10） ----------

async function testCanonical(): Promise<void> {
  console.log('== canonical / requestHash ==')
  // jsonb のキー順は「バイト長→バイト順」：fn(2文字) は args(4文字) より前。
  check(
    'jsonb key order: length then bytes',
    canonicalJson({ b: 1, aa: 2, a: 3 }) === '{"a":3,"b":1,"aa":2}',
    canonicalJson({ b: 1, aa: 2, a: 3 }),
  )
  check(
    'fn before args in request payload',
    canonicalJson({ fn: 'create_recipe', args: { title: 'x' } }) ===
      '{"fn":"create_recipe","args":{"title":"x"}}',
  )
  check('1 vs 1.0 same canonical', canonicalJson({ v: 1.0 }) === canonicalJson({ v: 1 }))
  check(
    '100.50 vs 100.5 same canonical',
    canonicalJson({ v: 100.5 }) === canonicalJson({ v: 100.5 }),
  )
  check('-0 vs 0 same canonical', canonicalJson({ v: -0 }) === canonicalJson({ v: 0 }))
  check('100 vs 200 differ', canonicalJson({ v: 100 }) !== canonicalJson({ v: 200 }))
  check('array order preserved', canonicalJson([2, 1]) === '[2,1]')
  check('nested key order', canonicalJson({ ab: { z: 1, a: 2 } }) === '{"ab":{"a":2,"z":1}}')
  check('1e-7 expands', canonicalNumberText(1e-7) === '0.0000001')
  check('integer stays integer', canonicalNumberText(100.0) === '100')

  const argsA = { recipe: { title: 'カレー' }, ingredients: [{ name: '玉ねぎ', amount: 1 }] }
  const argsB = { recipe: { title: 'カレー' }, ingredients: [{ name: '玉ねぎ', amount: 1.0 }] }
  const argsC = { recipe: { title: 'カレー' }, ingredients: [{ name: '玉ねぎ', amount: 200 }] }
  const hA = await requestHash('create_recipe', argsA)
  const hB = await requestHash('create_recipe', argsB)
  const hC = await requestHash('create_recipe', argsC)
  const hOtherFn = await requestHash('create_recipe_version', argsA)
  check('IDM-09: 1 vs 1.0 same hash', hA === hB, `${hA} vs ${hB}`)
  check('IDM-10: 100 vs 200 different hash', hA !== hC)
  check('IDM-06: different function different hash', hA !== hOtherFn)
  check('hash is sha256 hex', /^[0-9a-f]{64}$/.test(hA))
  check('request key is uuid', /^[0-9a-f-]{36}$/.test(newRequestKey()))
}

// ---------- 2. 入力値検証（SYN-15/16/17/18） ----------

function testValidation(): void {
  console.log('== validateSyncArgs ==')
  throwsSync('SYN-17: p_limit 0 rejected', () =>
    validateSyncArgs({ cursor: 0, upper: null, limit: 0 }),
  )
  throwsSync('SYN-17: p_limit 1001 rejected', () =>
    validateSyncArgs({ cursor: 0, upper: null, limit: 1001 }),
  )
  throwsSync('SYN-16: p_cursor -1 rejected', () =>
    validateSyncArgs({ cursor: -1, upper: null, limit: 200 }),
  )
  throwsSync('SYN-18: p_upper null + p_cursor != 0 rejected', () =>
    validateSyncArgs({ cursor: 5, upper: null, limit: 200 }),
  )
  throwsSync('SYN-16: p_cursor > p_upper rejected', () =>
    validateSyncArgs({ cursor: 10, upper: 5, limit: 200 }),
  )
  check('valid first call passes', (() => {
    validateSyncArgs({ cursor: 0, upper: null, limit: 200 })
    return true
  })())
  check('valid continuation passes', (() => {
    validateSyncArgs({ cursor: 3, upper: 10, limit: 2 })
    return true
  })())
}

// ---------- 3. 同期サイクル：R 引き継ぎ・ページング（SYN-19/08） ----------

function makeChanges(revisions: number[]): SyncChange[] {
  return revisions.map((rev) => ({
    table: 'recipes' as const,
    op: 'upsert' as const,
    sync_revision: rev,
    row: {
      id: `recipe-${rev}`,
      owner_id: 'user-1',
      title: `レシピ ${rev}`,
      kind: 'single' as const,
      genre_code: null,
      dish_type_code: null,
      research_status: 'researching' as const,
      current_version_id: null,
      is_favorite: false,
      memo: null,
      created_at: '2026-12-08T00:00:00Z',
      updated_at: '2026-12-08T00:00:00Z',
      revision: 1,
      deleted_at: null,
      sync_revision: rev,
    },
  }))
}

async function testSyncCycle(): Promise<void> {
  console.log('== syncCycle: R carry, paging ==')
  const store = new MemoryChangeStore()
  const calls: { cursor: number; upper: number | null; limit: number }[] = []
  // サーバー側 current_revision がサイクル途中で 10 → 99 に増えても、
  // 返る upper_revision は初回確定の 10 のまま（SYN-19）。
  const rpc: SyncRpc = async ({ cursor, upper, limit }) => {
    calls.push({ cursor, upper, limit })
    const all = makeChanges([1, 2, 3, 4, 5])
    const page = all.filter((c) => c.sync_revision > cursor && c.sync_revision <= 10)
    const slice = page.slice(0, limit)
    const last = slice[slice.length - 1]
    const pageResult: SyncPage = {
      changes: slice,
      next_cursor: last ? last.sync_revision : cursor,
      upper_revision: 10,
      has_more: page.length > limit,
    }
    return pageResult
  }
  const client = new SyncClient({ rpc, store, limit: 2 })
  const result = await client.syncCycle()
  check('cycle upper is R=10', result.upperRevision === 10)
  check('cycle applied 5 changes', result.appliedChanges === 5)
  check('final cursor is R', result.cursor === 10 && store.cursor === 10)
  check('3 pages fetched', calls.length === 3, `got ${calls.length}`)
  check(
    'R carried to pages 2 and 3',
    calls[1].upper === 10 && calls[2].upper === 10,
    JSON.stringify(calls),
  )
  check(
    'cursor advanced page by page',
    calls[0].cursor === 0 && calls[1].cursor === 2 && calls[2].cursor === 4,
    JSON.stringify(calls),
  )
  check('all 5 rows stored', store.count('recipes') === 5)
  check('limit passed through', calls.every((c) => c.limit === 2))

  // 再実行（完了済みサイクル→新規サイクル）は冪等で同じ結果になる。
  const result2 = await client.syncCycle()
  check('re-run is idempotent', result2.appliedChanges === 5 && store.count('recipes') === 5)
}

// ---------- 4. 途中失敗と再開（SYN-10） ----------

async function testMidCycleFailure(): Promise<void> {
  console.log('== syncCycle: mid-cycle failure and resume (SYN-10) ==')
  const store = new MemoryChangeStore()
  let failOnPage = 2
  const rpc: SyncRpc = async ({ cursor, upper, limit }) => {
    const all = makeChanges([1, 2, 3, 4, 5])
    const page = all.filter((c) => c.sync_revision > cursor && c.sync_revision <= 10)
    const slice = page.slice(0, limit)
    if (failOnPage === 2 && cursor === 2) throw new Error('simulated network failure')
    const last = slice[slice.length - 1]
    return {
      changes: slice,
      next_cursor: last ? last.sync_revision : cursor,
      upper_revision: 10,
      has_more: page.length > limit,
    } satisfies SyncPage
  }
  const client = new SyncClient({ rpc, store, limit: 2 })
  await throwsAsync('cycle fails on page 2', () => client.syncCycle())
  check('cursor did not advance past applied page', store.cursor === 2, `cursor=${store.cursor}`)
  check('only page 1 rows applied', store.count('recipes') === 2)

  // 再実行：保存済み (cursor=2, R=10) から再開し、欠け・重複なく完了する。
  failOnPage = 0
  const resumed = await client.syncCycle()
  check('resume completes', resumed.appliedChanges === 3 && resumed.cursor === 10)
  check('no duplicates after resume', store.count('recipes') === 5)
}

// ---------- 5. 削除イベント（SYN-09）と sync_deletions の扱い ----------

async function testDeletions(): Promise<void> {
  console.log('== applyChanges: deletion events ==')
  const store = new MemoryChangeStore()
  const seed: SyncChange[] = [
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
    {
      table: 'recipe_tags',
      op: 'upsert',
      sync_revision: 3,
      row: {
        recipe_id: 'r1',
        tag_id: 't1',
        created_at: '2026-12-08T00:00:00Z',
        sync_revision: 3,
      },
    },
  ]
  await applyChanges(store, seed)
  check('seeded 2 methods + 1 tag', store.count('recipe_methods') === 2 && store.count('recipe_tags') === 1)

  // 付け替え：grill の削除イベント＋ oven の upsert が同じ順序で届く。
  const swap: SyncChange[] = [
    {
      table: 'recipe_methods',
      op: 'delete',
      sync_revision: 4,
      row_key: { recipe_id: 'r1', method_code: 'grill' },
    },
    {
      table: 'recipe_methods',
      op: 'upsert',
      sync_revision: 5,
      row: {
        recipe_id: 'r1',
        method_code: 'oven',
        created_at: '2026-12-08T00:00:00Z',
        sync_revision: 5,
      },
    },
    {
      table: 'recipe_tags',
      op: 'delete',
      sync_revision: 6,
      row_key: { recipe_id: 'r1', tag_id: 't1' },
    },
  ]
  await applyChanges(store, swap)
  check(
    'SYN-09: method swap applied (grill gone, simmer+oven remain)',
    store.count('recipe_methods') === 2 &&
      !store.tables.get('recipe_methods')?.has('r1|grill') &&
      store.tables.get('recipe_methods')?.has('r1|oven') === true,
  )
  check('tag link removed', store.count('recipe_tags') === 0)
  check('deletion events logged', store.deletions.length === 2)

  // sync_deletions 行が upsert として返ることはサーバー仕様上ない。
  // 万一来たら例外にする（防御）。
  const bogus = [
    {
      table: 'sync_deletions',
      op: 'upsert',
      sync_revision: 7,
      row: { id: 'x' },
    },
  ] as unknown as SyncChange[]
  let threw = false
  try {
    await applyChanges(store, bogus)
  } catch (e) {
    threw = e instanceof SyncApplyError
  }
  check('sync_deletions as upsert is rejected', threw)

  // 順序が逆で届いても sync_revision 順に並べ替えて適用する。
  const store2 = new MemoryChangeStore()
  await applyChanges(store2, [...swap].reverse())
  check(
    'out-of-order changes applied in revision order',
    store2.count('recipe_methods') === 1 &&
      store2.tables.get('recipe_methods')?.has('r1|oven') === true,
  )
}

// ---------- 6. 下書き（OFF） ----------

async function testDrafts(): Promise<void> {
  console.log('== drafts ==')
  const store = new MemoryDraftStore()
  const payload = { title: 'カレー', ingredients: [{ name: '玉ねぎ', amount: 1 }] }
  const saved = await saveDraft(store, 'recipe-form:new', 'recipe-form', payload)
  check('draft saved with key', saved.key === 'recipe-form:new')
  const loaded = await loadDraft(store, 'recipe-form:new')
  check(
    'draft round-trip',
    loaded !== undefined && JSON.stringify(loaded.payload) === JSON.stringify(payload),
  )
  check('missing draft is undefined', (await loadDraft(store, 'recipe-form:other')) === undefined)
  await discardDraft(store, 'recipe-form:new')
  check('draft discarded', (await loadDraft(store, 'recipe-form:new')) === undefined)
}

// ---------- 7. アカウント分離・世代ガード（ACC-04/05/06） ----------

async function testSession(): Promise<void> {
  console.log('== session / generation guard ==')
  const order: string[] = []
  const handle: LocalDbHandle = {
    async close(): Promise<void> {
      order.push('close')
    },
    async deleteDatabase(): Promise<void> {
      order.push('delete')
    },
  }
  const session = new SessionManager(handle)
  session.switchUser('user-1')
  const gen1 = session.generation
  check('switchUser sets uid', session.uid === 'user-1')

  // ACC-05：取得完了前にログアウト（世代が進む）と応答は破棄される。
  const pending = runGuarded(session, async () => {
    await new Promise((r) => setTimeout(r, 10))
    return 'stale-result'
  })
  session.logout()
  check('logout clears uid', session.uid === null)
  check('logout advances generation', session.generation === gen1 + 1)
  const stale = await pending
  check('ACC-05: stale response discarded', stale === undefined)

  // 現在の世代の応答は通る。
  session.switchUser('user-2')
  const fresh = await runGuarded(session, async () => 'fresh-result')
  check('current-generation response kept', fresh === 'fresh-result')

  // ACC-06：削除は close → delete の順（接続は uid と紐付けて登録する）。
  await session.registerDbCloser('user-2', async () => {
    order.push('close')
  })
  await session.deleteLocalData('user-2')
  check(
    'ACC-06: close before delete',
    order.length === 2 && order[0] === 'close' && order[1] === 'delete',
    order.join(','),
  )
}

// ---------- 8. 削除ログの重複排除と補助化（E3 レビュー対応） ----------

async function testDeletionLogSemantics(): Promise<void> {
  console.log('== deletion log: dedupe on reapply, failure is auxiliary ==')
  const deletePage: SyncChange[] = [
    {
      table: 'recipe_tags',
      op: 'upsert',
      sync_revision: 1,
      row: {
        recipe_id: 'r1',
        tag_id: 't1',
        created_at: '2026-12-08T00:00:00Z',
        sync_revision: 1,
      },
    },
    {
      table: 'recipe_tags',
      op: 'delete',
      sync_revision: 2,
      row_key: { recipe_id: 'r1', tag_id: 't1' },
    },
  ]

  // 同じページを再適用しても監査ログは重複しない。
  const store = new MemoryChangeStore()
  await applyChanges(store, deletePage)
  await applyChanges(store, deletePage)
  check('reapplying same page does not duplicate deletion log', store.deletions.length === 1)
  check('row stays deleted after reapply', store.count('recipe_tags') === 0)

  // ログ記録が失敗しても同期本体（削除の適用）は止まらない。
  class FailingLogStore extends MemoryChangeStore {
    override async logDeletion(): Promise<void> {
      throw new Error('simulated log write failure')
    }
  }
  const store2 = new FailingLogStore()
  let threw = false
  try {
    await applyChanges(store2, deletePage)
  } catch {
    threw = true
  }
  check('log failure does not stop sync apply', !threw)
  check('row deleted despite log failure', store2.count('recipe_tags') === 0)
}

// ---------- 9. 接続管理：ログアウト／切替／削除の対象一致（E3 レビュー対応） ----------

async function testSessionConnections(): Promise<void> {
  console.log('== session: connection lifecycle and delete target matching ==')
  const events: string[] = []
  const handle: LocalDbHandle = {
    async close(): Promise<void> {
      events.push('handle-close')
    },
    async deleteDatabase(uid: string): Promise<void> {
      events.push(`delete:${uid}`)
    },
  }

  // ログアウトで接続が閉じられる。
  const s1 = new SessionManager(handle)
  await s1.switchUser('user-a')
  await s1.registerDbConnection('user-a', async () => {
    events.push('close:user-a')
  })
  check('connectedUid tracks registration', s1.connectedUid === 'user-a')
  await s1.logout()
  check(
    'logout closes the open connection',
    events.includes('close:user-a') && s1.connectedUid === null,
    events.join(','),
  )

  // ユーザー切替で旧ユーザーの接続が閉じられる。
  events.length = 0
  const s2 = new SessionManager(handle)
  await s2.switchUser('user-a')
  await s2.registerDbConnection('user-a', async () => {
    events.push('close:user-a')
  })
  await s2.switchUser('user-b')
  check(
    'switchUser closes previous user connection',
    events.includes('close:user-a') && s2.connectedUid === null,
    events.join(','),
  )

  // 同じユーザーへの再切り替えでは接続を閉じない。
  events.length = 0
  await s2.registerDbConnection('user-b', async () => {
    events.push('close:user-b')
  })
  await s2.switchUser('user-b')
  check('switchUser to same user keeps connection', !events.includes('close:user-b'))

  // 別ユーザーのデータ削除では、開いている接続に触れない。
  events.length = 0
  await s2.deleteLocalData('user-a')
  check(
    'deleteLocalData(other user) leaves open connection untouched',
    !events.includes('close:user-b') && events.includes('delete:user-a'),
    events.join(','),
  )
  check('connection still registered for user-b', s2.connectedUid === 'user-b')

  // 自分のデータ削除では、接続を閉じてから削除する。
  events.length = 0
  await s2.deleteLocalData('user-b')
  check(
    'deleteLocalData(own) closes then deletes',
    events.length === 2 && events[0] === 'close:user-b' && events[1] === 'delete:user-b',
    events.join(','),
  )

  // 接続の差し替え時は前の接続が閉じられる。
  events.length = 0
  const s3 = new SessionManager(handle)
  await s3.switchUser('user-a')
  await s3.registerDbConnection('user-a', async () => {
    events.push('close:first')
  })
  await s3.registerDbConnection('user-a', async () => {
    events.push('close:second')
  })
  check('re-registering closes the previous connection', events.includes('close:first'))
}

// ---------- 9b. 接続登録の防御：セッションユーザーと不一致の uid は登録しない（E3 最終レビュー対応） ----------

async function throwsSessionAbort(name: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn()
    check(name, false, 'no error thrown')
  } catch (e) {
    check(name, e instanceof SessionAbortedError, String(e))
  }
}

async function testRegisterDbConnectionDefense(): Promise<void> {
  console.log('== session: registerDbConnection rejects uid mismatch ==')
  const events: string[] = []
  const handle: LocalDbHandle = {
    async close(): Promise<void> {},
    async deleteDatabase(): Promise<void> {},
  }
  const session = new SessionManager(handle)
  await session.switchUser('user-a')
  await session.registerDbConnection('user-a', async () => {
    events.push('close:user-a')
  })

  // セッションユーザーと違う uid の接続は登録されない。渡された接続は
  // そのまま閉じられ、登録済み（user-a）の接続には触れない。
  await throwsSessionAbort('registering another uid is rejected', () =>
    session.registerDbConnection('user-b', async () => {
      events.push('close:user-b-orphan')
    }),
  )
  check(
    'rejected connection is closed, registered one untouched',
    events.join(',') === 'close:user-b-orphan',
    events.join(','),
  )
  check('registered connection still belongs to user-a', session.connectedUid === 'user-a')

  // ログアウト後（セッションユーザーなし）の登録も拒否される。
  events.length = 0
  await session.logout()
  check('logout closed user-a connection', events.join(',') === 'close:user-a', events.join(','))
  events.length = 0
  await throwsSessionAbort('registering while logged out is rejected', () =>
    session.registerDbConnection('user-a', async () => {
      events.push('close:orphan-after-logout')
    }),
  )
  check(
    'orphan connection closed after rejection',
    events.join(',') === 'close:orphan-after-logout',
    events.join(','),
  )
  check('no connection registered after rejection', session.connectedUid === null)
}

// ---------- 10. 同期の世代ガード（E3 レビュー対応） ----------

function pagingRpc(
  onCall?: (cursor: number) => Promise<void>,
): { rpc: SyncRpc; calls: { cursor: number }[] } {
  const calls: { cursor: number }[] = []
  const rpc: SyncRpc = async ({ cursor, upper, limit }) => {
    calls.push({ cursor })
    if (onCall) await onCall(cursor)
    const all = makeChanges([1, 2, 3, 4, 5])
    const page = all.filter(
      (c) => c.sync_revision > cursor && c.sync_revision <= (upper ?? 10),
    )
    const slice = page.slice(0, limit)
    const last = slice[slice.length - 1]
    return {
      changes: slice,
      next_cursor: last ? last.sync_revision : cursor,
      upper_revision: 10,
      has_more: page.length > limit,
    } satisfies SyncPage
  }
  return { rpc, calls }
}

async function throwsAbort(name: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn()
    check(name, false, 'no error thrown')
  } catch (e) {
    check(name, e instanceof SyncAbortedError, String(e))
  }
}

async function testSyncGenerationGuard(): Promise<void> {
  console.log('== sync: session generation guard ==')
  const stubHandle: LocalDbHandle = {
    async close(): Promise<void> {},
    async deleteDatabase(): Promise<void> {},
  }

  // 正常系：セッションが変わらなければガード付きでも完了する。
  {
    const session = new SessionManager(stubHandle)
    await session.switchUser('user-a')
    const store = new MemoryChangeStore()
    const { rpc } = pagingRpc()
    const client = new SyncClient({ rpc, store, limit: 2, session })
    const result = await client.syncCycle()
    check('guarded sync completes', result.appliedChanges === 5 && store.count('recipes') === 5)
  }

  // RPC 応答前にログアウト：応答は Dexie へ適用されず、カーソルも進まない。
  {
    const session = new SessionManager(stubHandle)
    await session.switchUser('user-a')
    const store = new MemoryChangeStore()
    const { rpc } = pagingRpc(async () => {
      await session.logout()
    })
    const client = new SyncClient({ rpc, store, limit: 2, session })
    await throwsAbort('logout during RPC aborts the cycle', () => client.syncCycle())
    check('stale response not applied after logout', store.count('recipes') === 0)
    check('cursor not advanced after abort', store.cursor === 0)
  }

  // 2ページ目の応答前にユーザー切替：1ページ目までで止まり、続きは適用しない。
  {
    const session = new SessionManager(stubHandle)
    await session.switchUser('user-a')
    const store = new MemoryChangeStore()
    const { rpc } = pagingRpc(async (cursor) => {
      if (cursor === 2) await session.switchUser('user-b')
    })
    const client = new SyncClient({ rpc, store, limit: 2, session })
    await throwsAbort('user switch mid-cycle aborts the cycle', () => client.syncCycle())
    check('only pages before the switch were applied', store.count('recipes') === 2)
    check('cursor stays at last applied page', store.cursor === 2)
  }

  // ストアの uid がセッションと食い違う場合は、RPC を出す前に止める。
  {
    const session = new SessionManager(stubHandle)
    await session.switchUser('user-a')
    const store = new MemoryChangeStore()
    ;(store as { uid?: string }).uid = 'user-x'
    const { rpc, calls } = pagingRpc()
    const client = new SyncClient({ rpc, store, limit: 2, session })
    let caught: unknown = null
    try {
      await client.syncCycle()
    } catch (e) {
      caught = e
    }
    check(
      'store/session uid mismatch rejected before fetching',
      caught instanceof SyncApplyError && calls.length === 0,
      String(caught),
    )
  }
}

// ---------- 実行 ----------

async function main(): Promise<void> {
  await testCanonical()
  testValidation()
  await testSyncCycle()
  await testMidCycleFailure()
  await testDeletions()
  await testDrafts()
  await testSession()
  await testDeletionLogSemantics()
  await testSessionConnections()
  await testRegisterDbConnectionDefense()
  await testSyncGenerationGuard()
  console.log(`\nE3 checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    console.log(`failures: ${failures.join(', ')}`)
    process.exitCode = 1
  }
}

await main()
