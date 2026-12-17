// レシピ研究所 P0-1 データ層：下書き保存
// 正は詳細設計 v2.3 第④章 4.4／4.7：オフライン時は下書き保持、確定保存の
// 後日同期は P0-3。したがって下書きは確認済みデータとは別領域に置き、
// 復元はフォームの再開時のみ行う。サーバー関数には送らない。

import type { AuthErrorKind } from '../auth/authState'

export type DraftKind = 'recipe-form' | 'record-form'

/** 作成系RPCの対象関数（冪等性キー必須の3関数）。 */
export type WriteFunctionName =
  | 'create_recipe'
  | 'create_recipe_version'
  | 'create_cooking_record'

/**
 * 下書きの書き込み意図メタ情報（詳細設計v1.5.1第7.7節、E4-6）。
 * 冪等性キーは「1回の作成意図」に対して1つ発行し、結果不明時の
 * 再送は同じキー・同じ内容で行う。requestHashはサーバーへ送信せず、
 * ローカルで内容一致を確認するためにだけ使う。
 */
export interface WriteIntent {
  functionName: WriteFunctionName
  idempotencyKey: string
  /** 正規化済み送信内容のハッシュ（canonical.ts requestHash）。 */
  requestHash: string
  /** 意図を初めて確定した時刻（ISO）。 */
  createdAt: string
  /** 送信試行回数（オフラインで送らなかった場合は数えない）。 */
  attemptCount: number
  /** 最後に得たエラーの分類。成功・未試行では null。 */
  lastErrorKind: AuthErrorKind | null
}

export interface Draft {
  /** 下書きのキー。レシピフォームは recipeId または 'new'、記録フォームは recordId または `new:<recipeId>`。 */
  key: string
  kind: DraftKind
  /** フォーム入力の JSON（型は各フォームが決める）。 */
  payload: Record<string, unknown>
  updatedAt: string
  /**
   * 書き込み意図メタ情報（E4-6）。旧下書きには無いため任意。
   * 既存の下書きキー形式と保存先（ユーザー別Dexie）は変更しない。
   */
  writeIntent?: WriteIntent | null
}

/** 下書きの読み書き口。Dexie 実装は db.ts、テストはメモリ実装を使う。 */
export interface DraftStore {
  getDraft(key: string): Promise<Draft | undefined>
  putDraft(draft: Draft): Promise<void>
  deleteDraft(key: string): Promise<void>
  listDrafts(kind: DraftKind): Promise<Draft[]>
}

export function recipeFormDraftKey(recipeId: string | null): string {
  return `recipe-form:${recipeId ?? 'new'}`
}

export function recordFormDraftKey(recordId: string | null, recipeId: string): string {
  return recordId ? `record-form:${recordId}` : `record-form:new:${recipeId}`
}

/** 下書きを保存する。updatedAt は保存時刻で上書きする。 */
export async function saveDraft(
  store: DraftStore,
  key: string,
  kind: DraftKind,
  payload: Record<string, unknown>,
  options?: { writeIntent?: WriteIntent | null },
): Promise<Draft> {
  // writeIntent未指定時は既存の意図を保持する。入力編集中の自動保存で
  // 発行済みの冪等性キーを落とすと、結果不明時の再送で二重作成に
  // なり得るため。明示的に null を渡した場合だけ意図を破棄する
  // （ユーザーが下書きを破棄して作り直す場合など）。
  let writeIntent = options?.writeIntent
  if (writeIntent === undefined) {
    const existing = await store.getDraft(key).catch(() => undefined)
    writeIntent = existing?.writeIntent ?? null
  }
  const draft: Draft = {
    key,
    kind,
    payload,
    updatedAt: new Date().toISOString(),
    writeIntent,
  }
  await store.putDraft(draft)
  return draft
}

/** 下書きを読み込む。無ければ undefined（フォームは初期値で開く）。 */
export function loadDraft(store: DraftStore, key: string): Promise<Draft | undefined> {
  return store.getDraft(key)
}

/** 下書きを破棄する（確定保存が成功した時などに呼ぶ）。 */
export function discardDraft(store: DraftStore, key: string): Promise<void> {
  return store.deleteDraft(key)
}
