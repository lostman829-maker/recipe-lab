// E4-6 WriteCommands・下書き書き込み意図の検証（モック中心、実環境接続なし）。
// 対象: WRITE-01〜08 のモック部分、冪等性キーと下書き意図、保存後同期、
// 直接更新の許可列・0件、世代不一致時の破棄、Orchestrator配線。
// 実RPC検証（テストユーザー）は実環境確認と合わせてE4-8へ延期済み
// （2026-12-17ユーザー承認A。DB接続・RPC実行は行わない）。
// 使い方: node scripts/e4-write-checks.mjs

import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  WriteCommands,
  classifyWriteError,
  createSupabaseWriteTransport,
  formatCookedAtForHash,
  isValidDirectDeleteMatch,
  type WriteTransport,
} from '../src/data/writeCommands'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  saveDraft,
  loadDraft,
  recipeFormDraftKey,
  type Draft,
  type DraftKind,
  type DraftStore,
} from '../src/data/drafts'
import type { SyncState } from '../src/data/syncController'
import { AuthOrchestrator, type OrchestratorClient } from '../src/auth/authOrchestrator'
import { SessionManager } from '../src/data/session'
import type { RecipeDb } from '../src/data/db'
import { fixedMasters } from '../src/data/repository'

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

const SYNC_OK: SyncState = {
  status: 'success',
  lastSuccessAt: '2026-12-17T00:00:00.000Z',
  appliedChanges: 3,
  upperRevision: 42,
  error: null,
}
const SYNC_FAILED: SyncState = { ...SYNC_OK, status: 'failed' }

class MemoryDraftStore implements DraftStore {
  readonly map = new Map<string, Draft>()
  async getDraft(key: string) {
    return this.map.get(key)
  }
  async putDraft(draft: Draft) {
    this.map.set(draft.key, draft)
  }
  async deleteDraft(key: string) {
    this.map.delete(key)
  }
  async listDrafts(kind: DraftKind) {
    return [...this.map.values()].filter((d) => d.kind === kind)
  }
}

/**
 * サーバー側冪等性のモック。同じキー・同じ内容は前回結果を返し、
 * 同じキー・異なる内容は移行0001と同じ文言で例外にする。
 */
class MockServer implements WriteTransport {
  readonly creations: string[] = []
  readonly rpcCalls: { fn: string; args: Record<string, unknown> }[] = []
  updateRows = 1
  deleteRows = 1
  readonly deleteCalls: { table: string; match: Record<string, unknown> }[] = []
  /** 次のRPCで「サーバー確定後に応答喪失」を再現する。 */
  loseNextResponse = false
  private readonly byKey = new Map<
    string,
    { fn: string; argsJson: string; result: unknown }
  >()
  private seq = 0

  async rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    this.rpcCalls.push({ fn, args })
    if (fn === 'set_current_version') {
      return { recipe_id: args.p_recipe_id, version_id: args.p_version_id }
    }
    const key = String(args.p_key)
    const argsJson = JSON.stringify(args)
    const existing = this.byKey.get(key)
    if (existing) {
      if (existing.fn !== fn || existing.argsJson !== argsJson) {
        throw new Error(
          `idempotency key ${key} was used with a different function or content; use a new key`,
        )
      }
      return existing.result
    }
    this.seq++
    const result =
      fn === 'create_recipe'
        ? { recipe_id: `recipe-${this.seq}`, version_id: `version-${this.seq}` }
        : fn === 'create_recipe_version'
          ? { version_id: `version-${this.seq}`, version_no: this.seq }
          : { record_id: `record-${this.seq}` }
    this.byKey.set(key, { fn, argsJson, result })
    this.creations.push(fn)
    if (this.loseNextResponse) {
      this.loseNextResponse = false
      throw Object.assign(new Error('service unavailable'), { status: 503 })
    }
    return result
  }

  async directUpdate(): Promise<number> {
    return this.updateRows
  }
  async directInsert(
    _table: string,
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return { id: 'inserted-1', ...row }
  }
  async directDelete(
    table: string,
    match: Record<string, unknown>,
  ): Promise<number> {
    this.deleteCalls.push({ table, match })
    return this.deleteRows
  }
}

interface Harness {
  commands: WriteCommands
  server: MockServer
  drafts: MemoryDraftStore
  syncRequests: number
  setOnline(v: boolean): void
  setCurrent(v: boolean): void
  setCanWrite(v: boolean): void
  setSyncState(s: SyncState): void
}

function makeHarness(): Harness {
  const server = new MockServer()
  const drafts = new MemoryDraftStore()
  let online = true
  let current = true
  let canWrite = true
  let syncState = SYNC_OK
  let syncRequests = 0
  let keySeq = 0
  const commands = new WriteCommands({
    uid: 'user-a',
    generation: 1,
    transport: server,
    canWrite: () => canWrite,
    isOnline: () => online,
    isCurrent: () => current,
    requestSync: async () => {
      syncRequests++
      return syncState
    },
    draftStore: drafts,
    newKey: () => `key-${++keySeq}`,
  })
  return {
    commands,
    server,
    drafts,
    get syncRequests() {
      return syncRequests
    },
    setOnline: (v) => (online = v),
    setCurrent: (v) => (current = v),
    setCanWrite: (v) => (canWrite = v),
    setSyncState: (s) => (syncState = s),
  }
}

const recipeInput = {
  recipe: { title: 'カレー', genre_code: 'washoku', dish_type_code: 'main' },
  ingredients: [{ name: '玉ねぎ', amount: 1, unit: '個', sort_order: 1 }],
  steps: [{ body: '炒める', sort_order: 1 }],
  methods: ['stir_fry'],
  tagIds: [] as string[],
}

async function main() {
  // WRITE-01: 作成RPC成功→保存後同期1回→下書き破棄。意図は送信前に保持。
  {
    const h = makeHarness()
    const draftKey = recipeFormDraftKey(null)
    await saveDraft(h.drafts, draftKey, 'recipe-form', { title: 'カレー' })
    let intentDuringRpc: unknown = null
    const origRpc = h.server.rpc.bind(h.server)
    h.server.rpc = async (fn, args) => {
      intentDuringRpc = (await loadDraft(h.drafts, draftKey))?.writeIntent
      return origRpc(fn, args)
    }
    const outcome = await h.commands.createRecipe(recipeInput, { key: draftKey })
    check('WRITE-01 saved', outcome.status === 'saved')
    check(
      'WRITE-01 result passthrough',
      outcome.status === 'saved' && outcome.result.recipe_id === 'recipe-1',
    )
    check('WRITE-01 post-write sync once', h.syncRequests === 1)
    check(
      'WRITE-01 sync success distinguished',
      outcome.status === 'saved' && outcome.sync === 'success',
    )
    check(
      'WRITE-01 intent persisted before rpc',
      !!intentDuringRpc &&
        (intentDuringRpc as { idempotencyKey: string }).idempotencyKey === 'key-1' &&
        (intentDuringRpc as { attemptCount: number }).attemptCount === 1,
    )
    check('WRITE-01 draft discarded after success', !(await loadDraft(h.drafts, draftKey)))
    // WRITE-02: クライアントはrevisionを仮定・生成しない（結果に無い）。
    check(
      'WRITE-02 no client revision assumed',
      outcome.status === 'saved' && !('revision' in outcome.result),
    )
  }

  // WRITE-03: 保存成功後に同期失敗→保存成功と同期未完了を区別。
  {
    const h = makeHarness()
    h.setSyncState(SYNC_FAILED)
    const draftKey = recipeFormDraftKey(null)
    await saveDraft(h.drafts, draftKey, 'recipe-form', { title: 'カレー' })
    const outcome = await h.commands.createRecipe(recipeInput, { key: draftKey })
    check(
      'WRITE-03 saved despite sync failure',
      outcome.status === 'saved' && outcome.sync === 'failed',
    )
    check('WRITE-03 draft discarded (server saved)', !(await loadDraft(h.drafts, draftKey)))
    check('WRITE-03 created once', h.server.creations.length === 1)
  }

  // WRITE-04: 結果不明（確定後応答喪失）→同じキー・同じ内容で再送、
  // 前回結果が返り二重作成されない。
  {
    const h = makeHarness()
    const draftKey = recipeFormDraftKey(null)
    await saveDraft(h.drafts, draftKey, 'recipe-form', { title: 'カレー' })
    h.server.loseNextResponse = true
    const first = await h.commands.createRecipe(recipeInput, { key: draftKey })
    check(
      'WRITE-04 uncertain failure',
      first.status === 'failed' && first.uncertain === true,
    )
    const draftAfter = await loadDraft(h.drafts, draftKey)
    check(
      'WRITE-04 intent retained with attempt/error',
      draftAfter?.writeIntent?.attemptCount === 1 &&
        draftAfter?.writeIntent?.lastErrorKind !== null,
    )
    const second = await h.commands.createRecipe(recipeInput, { key: draftKey })
    check('WRITE-04 resend saved', second.status === 'saved')
    check(
      'WRITE-04 same key resent',
      first.status === 'failed' &&
        second.status === 'saved' &&
        first.idempotencyKey === second.idempotencyKey,
    )
    check('WRITE-04 no duplicate creation', h.server.creations.length === 1)
    check(
      'WRITE-04 previous result returned',
      second.status === 'saved' && second.result.recipe_id === 'recipe-1',
    )
  }

  // WRITE-05: 同じキー・異なる内容は競合。自動で新キーを発行しない。
  {
    const h = makeHarness()
    const draftKey = recipeFormDraftKey(null)
    await saveDraft(h.drafts, draftKey, 'recipe-form', { title: 'カレー' })
    h.server.loseNextResponse = true
    await h.commands.createRecipe(recipeInput, { key: draftKey })
    const callsBefore = h.server.rpcCalls.length
    const changed = { ...recipeInput, recipe: { ...recipeInput.recipe, title: 'シチュー' } }
    const outcome = await h.commands.createRecipe(changed, { key: draftKey })
    check('WRITE-05 conflict on different content', outcome.status === 'conflict')
    check('WRITE-05 rpc not sent', h.server.rpcCalls.length === callsBefore)
    check(
      'WRITE-05 key unchanged',
      outcome.status === 'conflict' && outcome.idempotencyKey === 'key-1',
    )
    check(
      'WRITE-05 draft retained',
      !!(await loadDraft(h.drafts, draftKey))?.writeIntent,
    )
    // サーバー側競合文言の分類。
    const classified = classifyWriteError(
      new Error('idempotency key k was used with a different function or content; use a new key'),
    )
    check(
      'WRITE-05 server conflict classified',
      classified.error.kind === 'IdempotencyConflictError' && !classified.uncertain,
    )
  }

  // WRITE-06: オフラインではRPCを送らず下書き保持。復帰後は同じキーで送信。
  {
    const h = makeHarness()
    const draftKey = recipeFormDraftKey(null)
    await saveDraft(h.drafts, draftKey, 'recipe-form', { title: 'カレー' })
    h.setOnline(false)
    const outcome = await h.commands.createRecipe(recipeInput, { key: draftKey })
    check('WRITE-06 offline outcome', outcome.status === 'offline')
    check('WRITE-06 rpc not sent', h.server.rpcCalls.length === 0)
    const draft = await loadDraft(h.drafts, draftKey)
    check(
      'WRITE-06 intent kept, attempt not counted',
      draft?.writeIntent?.idempotencyKey === 'key-1' &&
        draft?.writeIntent?.attemptCount === 0,
    )
    h.setOnline(true)
    const retry = await h.commands.createRecipe(recipeInput, { key: draftKey })
    check(
      'WRITE-06 same key after online',
      retry.status === 'saved' && retry.idempotencyKey === 'key-1',
    )
  }

  // WRITE-07: 他ユーザー操作の拒否が成功扱いにならない。
  {
    const h = makeHarness()
    const insert = await h.commands.directInsert('tags', {
      name: 'x',
      owner_id: 'user-b',
    })
    check(
      'WRITE-07 other-owner insert refused locally',
      insert.status === 'failed' && insert.error.kind === 'PermissionError',
    )
    const classified = classifyWriteError(
      new Error('recipe version v is not owned by the caller'),
    )
    check(
      'WRITE-07 ownership error classified as permission',
      classified.error.kind === 'PermissionError' && !classified.uncertain,
    )
    h.server.rpc = async () => {
      throw new Error('recipe r does not exist or is not owned by the caller')
    }
    const outcome = await h.commands.setCurrentVersion('r', 'v')
    check(
      'WRITE-07 set_current_version refusal not saved',
      outcome.status === 'failed' && outcome.error.kind === 'PermissionError',
    )
  }

  // WRITE-08: 直接UPDATE 0件は成功扱いしない。許可列以外は送信前拒否。
  {
    const h = makeHarness()
    h.server.updateRows = 0
    const zero = await h.commands.directUpdate('recipes', 'r1', { is_favorite: true })
    check(
      'WRITE-08 zero rows not saved',
      zero.status === 'failed' && zero.error.kind === 'PermissionError',
    )
    check('WRITE-08 no sync on zero rows', h.syncRequests === 0)
    h.server.updateRows = 1
    const ok = await h.commands.directUpdate('recipes', 'r1', { is_favorite: true })
    check('WRITE-08 one row saved with sync', ok.status === 'saved' && h.syncRequests === 1)
    const forbidden = await h.commands.directUpdate('recipes', 'r1', {
      current_version_id: 'v2',
    })
    check(
      'WRITE-08 immutable column refused',
      forbidden.status === 'failed' && forbidden.error.kind === 'AuthInputError',
    )
    const ownerPatch = await h.commands.directUpdate('recipes', 'r1', {
      owner_id: 'user-b',
    })
    check('WRITE-08 owner_id refused', ownerPatch.status === 'failed')
  }

  // 直接DELETEの削除条件制限（E4-6レビューR1 新規-1）:
  // 主キー2列（recipe_tags: recipe_id+tag_id /
  // recipe_methods: recipe_id+method_code）をちょうど指定した場合
  // だけ送信し、空・欠落・空値・余分な列・不正値は通信前に拒否する。
  {
    const h = makeHarness()
    const recipeId = '11111111-1111-4111-8111-000000000001'
    const tagId = '22222222-2222-4222-8222-000000000002'
    const invalidMatches: [string, Record<string, unknown>][] = [
      ['empty match', {}],
      ['missing tag_id', { recipe_id: recipeId }],
      ['missing recipe_id', { tag_id: tagId }],
      ['empty recipe_id', { recipe_id: '', tag_id: tagId }],
      ['empty tag_id', { recipe_id: recipeId, tag_id: '' }],
      ['non-uuid recipe_id', { recipe_id: 'recipe-1', tag_id: tagId }],
      ['non-string tag_id', { recipe_id: recipeId, tag_id: 42 }],
      ['extra column', { recipe_id: recipeId, tag_id: tagId, created_at: 'x' }],
      ['wrong key for table', { recipe_id: recipeId, method_code: 'grill' }],
    ]
    for (const [name, match] of invalidMatches) {
      const outcome = await h.commands.directDelete('recipe_tags', match)
      check(
        `directDelete rejects ${name}`,
        outcome.status === 'failed' && outcome.error.kind === 'AuthInputError',
      )
    }
    const invalidMethodMatches: [string, Record<string, unknown>][] = [
      ['empty match', {}],
      ['missing method_code', { recipe_id: recipeId }],
      ['empty method_code', { recipe_id: recipeId, method_code: '' }],
      ['blank method_code', { recipe_id: recipeId, method_code: '  ' }],
      ['extra column', { recipe_id: recipeId, method_code: 'grill', tag_id: tagId }],
    ]
    for (const [name, match] of invalidMethodMatches) {
      const outcome = await h.commands.directDelete('recipe_methods', match)
      check(
        `directDelete recipe_methods rejects ${name}`,
        outcome.status === 'failed' && outcome.error.kind === 'AuthInputError',
      )
    }
    check('directDelete invalid matches never reach transport', h.server.deleteCalls.length === 0)
    check('directDelete invalid matches do not sync', h.syncRequests === 0)

    // 正規の単一解除は主キー2列で送信され、保存後同期が走る。
    const okTags = await h.commands.directDelete('recipe_tags', {
      recipe_id: recipeId,
      tag_id: tagId,
    })
    check(
      'directDelete valid recipe_tags saved',
      okTags.status === 'saved' && okTags.result.deletedRows === 1,
    )
    const okMethods = await h.commands.directDelete('recipe_methods', {
      recipe_id: recipeId,
      method_code: 'grill',
    })
    check('directDelete valid recipe_methods saved', okMethods.status === 'saved')
    check(
      'directDelete transport received exact primary keys',
      h.server.deleteCalls.length === 2 &&
        h.server.deleteCalls[0].table === 'recipe_tags' &&
        h.server.deleteCalls[1].table === 'recipe_methods',
    )
    check('directDelete valid syncs', h.syncRequests === 2)

    // 0件は成功扱いしない（既存WRITE-08方針のDELETE側）。
    h.server.deleteRows = 0
    const zero = await h.commands.directDelete('recipe_tags', {
      recipe_id: recipeId,
      tag_id: tagId,
    })
    check(
      'directDelete zero rows not saved',
      zero.status === 'failed' && zero.error.kind === 'PermissionError',
    )

    // 検証関数の直接確認と、transport側の再検証（多重防御）。
    check(
      'isValidDirectDeleteMatch accepts primary key',
      isValidDirectDeleteMatch('recipe_tags', { recipe_id: recipeId, tag_id: tagId }),
    )
    check(
      'isValidDirectDeleteMatch rejects empty',
      !isValidDirectDeleteMatch('recipe_methods', {}),
    )
    let fromCalls = 0
    const fakeClient = {
      from() {
        fromCalls++
        throw new Error('must not be called for invalid match')
      },
    } as unknown as SupabaseClient
    const transport = createSupabaseWriteTransport(fakeClient)
    let transportThrew = false
    try {
      await transport.directDelete('recipe_tags', {})
    } catch {
      transportThrew = true
    }
    check('supabase transport re-validates match before query', transportThrew && fromCalls === 0)
  }

  // set_current_version 成功・オフライン。
  {
    const h = makeHarness()
    const ok = await h.commands.setCurrentVersion('r1', 'v2')
    check(
      'set_current_version saved + sync',
      ok.status === 'saved' && ok.result.version_id === 'v2' && h.syncRequests === 1,
    )
    h.setOnline(false)
    const off = await h.commands.setCurrentVersion('r1', 'v2')
    check('set_current_version offline not sent', off.status === 'offline')
  }

  // 世代不一致・停止・受付不可では反映しない（第8.1節）。
  {
    const h = makeHarness()
    const draftKey = recipeFormDraftKey(null)
    await saveDraft(h.drafts, draftKey, 'recipe-form', { title: 'カレー' })
    const origRpc = h.server.rpc.bind(h.server)
    h.server.rpc = async (fn, args) => {
      const result = await origRpc(fn, args)
      h.setCurrent(false) // 応答前にログアウト／切替
      return result
    }
    const outcome = await h.commands.createRecipe(recipeInput, { key: draftKey })
    check('aborted on generation change', outcome.status === 'aborted')
    check('aborted keeps draft', !!(await loadDraft(h.drafts, draftKey)))
    check('aborted no post-write sync', h.syncRequests === 0)

    const h2 = makeHarness()
    h2.setCanWrite(false)
    const refused = await h2.commands.createRecipe(recipeInput)
    check(
      'canWrite false refused without rpc',
      refused.status === 'aborted' && h2.server.rpcCalls.length === 0,
    )
    const h3 = makeHarness()
    h3.commands.stop()
    const stopped = await h3.commands.directUpdate('recipes', 'r1', { memo: 'x' })
    check('stopped refuses new writes', stopped.status === 'aborted')
  }

  // cooked_at ハッシュ正規化（同じ瞬間・異なる表記で一致）。
  {
    check(
      'cooked_at hash normalization tz-equivalent',
      formatCookedAtForHash('2026-12-17T12:00:00+09:00') ===
        formatCookedAtForHash('2026-12-17T03:00:00Z'),
    )
    check(
      'cooked_at hash format microseconds',
      formatCookedAtForHash('2026-12-17T03:00:00Z') === '2026-12-17T03:00:00.000000Z',
    )
    // E4-6レビューR1 新規-2: マイクロ秒精度を保持する。
    check(
      'cooked_at keeps microseconds',
      formatCookedAtForHash('2026-12-17T03:00:00.123456Z') ===
        '2026-12-17T03:00:00.123456Z',
    )
    check(
      'cooked_at microsecond difference distinguished',
      formatCookedAtForHash('2026-12-17T03:00:00.123456Z') !==
        formatCookedAtForHash('2026-12-17T03:00:00.123457Z'),
    )
    check(
      'cooked_at sub-millisecond difference distinguished',
      formatCookedAtForHash('2026-12-17T03:00:00.123001Z') !==
        formatCookedAtForHash('2026-12-17T03:00:00.123002Z'),
    )
    check(
      'cooked_at tz-equivalent with microseconds',
      formatCookedAtForHash('2026-12-17T12:00:00.123456+09:00') ===
        '2026-12-17T03:00:00.123456Z',
    )
    check(
      'cooked_at negative offset with microseconds',
      formatCookedAtForHash('2026-12-16T22:00:00.123456-05:00') ===
        '2026-12-17T03:00:00.123456Z',
    )
    check(
      'cooked_at short fraction padded to microseconds',
      formatCookedAtForHash('2026-12-17T03:00:00.12Z') ===
        '2026-12-17T03:00:00.120000Z',
    )
    check(
      'cooked_at millisecond fraction padded',
      formatCookedAtForHash('2026-12-17T03:00:00.123Z') ===
        '2026-12-17T03:00:00.123000Z',
    )
    check(
      'cooked_at offset crossing date boundary',
      formatCookedAtForHash('2026-12-17T00:30:00.000001+09:00') ===
        '2026-12-16T15:30:00.000001Z',
    )
    check(
      'cooked_at invalid input passthrough',
      formatCookedAtForHash('not-a-date') === 'not-a-date',
    )
  }

  // saveDraft の意図保持・明示破棄。
  {
    const store = new MemoryDraftStore()
    const key = recipeFormDraftKey(null)
    const intent = {
      functionName: 'create_recipe' as const,
      idempotencyKey: 'k1',
      requestHash: 'h1',
      createdAt: '2026-12-17T00:00:00.000Z',
      attemptCount: 1,
      lastErrorKind: null,
    }
    await saveDraft(store, key, 'recipe-form', { title: 'a' }, { writeIntent: intent })
    await saveDraft(store, key, 'recipe-form', { title: 'b' })
    check(
      'saveDraft preserves intent by default',
      (await loadDraft(store, key))?.writeIntent?.idempotencyKey === 'k1',
    )
    await saveDraft(store, key, 'recipe-form', { title: 'c' }, { writeIntent: null })
    check(
      'saveDraft explicit null clears intent',
      (await loadDraft(store, key))?.writeIntent === null,
    )
  }

  // Orchestrator配線: userData.writeCommands 経由の書き込みで
  // 保存後同期が走り、ログアウト後は受付停止する。
  {
    const uid = '55555555-5555-4555-8555-000000000001'
    const server = new MockServer()
    let syncRuns = 0
    const client: OrchestratorClient = {
      auth: {
        async getSession() {
          return { data: { session: { user: { id: uid, email: 'a@example.com' } } }, error: null }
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
              eq(_column: 'id', value: string) {
                return {
                  async maybeSingle() {
                    return { data: { id: value, display_name: null }, error: null }
                  },
                }
              },
            }
          },
        }
      },
    }
    const orchestrator = new AuthOrchestrator({
      client,
      sessionManager: new SessionManager(),
      isOnline: () => true,
      sleep: async () => {},
      fetchMastersFn: async () => fixedMasters(),
      syncRunner: async () => {
        syncRuns++
        return { upperRevision: 1, appliedChanges: 0, cursor: 1 }
      },
      writeTransport: server,
    })
    await orchestrator.start()
    const snapshot = orchestrator.getSnapshot()
    check('orchestrator ready', snapshot.phase === 'ready')
    check('orchestrator exposes writeCommands', !!snapshot.userData?.writeCommands)
    const runsBefore = syncRuns
    const outcome = await snapshot.userData!.writeCommands.createRecipe(recipeInput)
    check(
      'orchestrator write saved',
      outcome.status === 'saved' && outcome.sync === 'success',
    )
    check('orchestrator post-write sync ran', syncRuns === runsBefore + 1)
    const commands = snapshot.userData!.writeCommands
    await orchestrator.signOut()
    const afterLogout = await commands.createRecipe(recipeInput)
    check('write refused after logout', afterLogout.status === 'aborted')
    check('no rpc after logout', server.rpcCalls.length === 1)
    void (null as unknown as RecipeDb)
  }

  // ソース確認: バージョン・材料・工程への直接更新経路を作らない。
  {
    const src = readFileSync(
      path.join(process.cwd(), 'src/data/writeCommands.ts'),
      'utf8',
    )
    check(
      'source: no direct update for versions/ingredients/steps',
      !/recipe_versions:|recipe_version_ingredients:|recipe_version_steps:/.test(src),
    )
    check(
      'source: hash not sent to server',
      !/p_hash|request_hash:/.test(src),
    )
  }

  console.log(`e4-write-checks: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
