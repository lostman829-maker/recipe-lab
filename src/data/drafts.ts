// レシピ研究所 P0-1 データ層：下書き保存
// 正は詳細設計 v2.3 第④章 4.4／4.7：オフライン時は下書き保持、確定保存の
// 後日同期は P0-3。したがって下書きは確認済みデータとは別領域に置き、
// 復元はフォームの再開時のみ行う。サーバー関数には送らない。

export type DraftKind = 'recipe-form' | 'record-form'

export interface Draft {
  /** 下書きのキー。レシピフォームは recipeId または 'new'、記録フォームは recordId または `new:<recipeId>`。 */
  key: string
  kind: DraftKind
  /** フォーム入力の JSON（型は各フォームが決める）。 */
  payload: Record<string, unknown>
  updatedAt: string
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
): Promise<Draft> {
  const draft: Draft = { key, kind, payload, updatedAt: new Date().toISOString() }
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
