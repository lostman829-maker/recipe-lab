// レシピ研究所 P0-1 データ層：アカウント分離（セッション世代管理）
// 正は詳細設計 v2.3 第④章 4.6：ローカル DB はユーザー ID 単位で分離、
// ログアウト／切り替え時はメモリ上の状態とクエリキャッシュを破棄し、
// 画面ツリーを uid キーで再マウントする。非同期取得にはセッション世代を
// 紐付け、世代が異なる応答は破棄する。ローカル DB 削除時は接続を閉じて
// から削除する。ログアウトしてもローカル DB は残し、再ログインで再開できる。

import Dexie from 'dexie'
import { dbNameForUser } from './db'

/** ローカル DB に対する操作口。テストはスタブを使う。 */
export interface LocalDbHandle {
  close(): Promise<void>
  deleteDatabase(uid: string): Promise<void>
}

export const dexieLocalDbHandle: LocalDbHandle = {
  async close(): Promise<void> {
    // 接続の close は SessionManager に登録された closer（現在開いて
    // いる RecipeDb インスタンスの close）が行う。ここは closer 未登録
    // 時のフォールバックで、開いている接続が無ければ何もしない。
  },
  async deleteDatabase(uid: string): Promise<void> {
    await Dexie.delete(dbNameForUser(uid))
  },
}

export interface SessionState {
  uid: string | null
  /** 世代カウンタ。ログイン／ログアウトのたびに +1 する。 */
  generation: number
}

/**
 * セッション世代の管理。E4 のログイン UI がこのクラスを使い、
 * App 側は uid をキーに画面ツリーを再マウントする。
 *
 * - switchUser(uid)：別ユーザーへ切り替える。メモリ上のキャッシュ破棄
 *   を呼び出し側へ通知するため generation を進め、新しい uid を返す。
 * - logout()：uid を null にし generation を進める。ローカル DB は
 *   残す（再ログインで再開）。
 * - deleteLocalData(uid)：接続を閉じてからローカル DB を削除する
 *   （ACC-06）。削除後は初回全件取得で復旧する。
 * - isCurrent(generation)：非同期応答の受け取り時に呼び、世代が
 *   異なれば応答を破棄する（ACC-05）。
 */
export class SessionManager {
  private state: SessionState = { uid: null, generation: 0 }
  private closeDb: (() => Promise<void>) | null = null

  private readonly dbHandle: LocalDbHandle

  constructor(dbHandle: LocalDbHandle = dexieLocalDbHandle) {
    this.dbHandle = dbHandle
  }

  get uid(): string | null {
    return this.state.uid
  }

  get generation(): number {
    return this.state.generation
  }

  /** 現在開いている Dexie 接続の close 関数を登録する。 */
  registerDbCloser(closer: () => Promise<void>): void {
    this.closeDb = closer
  }

  /** ログイン／ユーザー切り替え。世代を進め、uid を返す。 */
  switchUser(uid: string): SessionState {
    this.state = { uid, generation: this.state.generation + 1 }
    return { ...this.state }
  }

  /** ログアウト。メモリ上の状態破棄は呼び出し側（React の state 破棄＋
   *  uid キーでの再マウント）で行い、ここでは世代だけを進める。
   * ローカル DB は残す。 */
  logout(): SessionState {
    this.state = { uid: null, generation: this.state.generation + 1 }
    this.closeDb = null
    return { ...this.state }
  }

  /** 応答が現在の世代のものかを判定する。異なれば破棄する（ACC-05）。 */
  isCurrent(generation: number): boolean {
    return generation === this.state.generation
  }

  /**
   * ローカル DB を削除する。先に接続を閉じてから削除する（ACC-06）。
   * closer が未登録の場合は dbHandle.close() を呼ぶ。
   */
  async deleteLocalData(uid: string): Promise<void> {
    if (this.closeDb) {
      await this.closeDb()
      this.closeDb = null
    } else {
      await this.dbHandle.close()
    }
    await this.dbHandle.deleteDatabase(uid)
  }
}

/**
 * 非同期処理を世代ガードつきで実行する。処理開始時の世代を記録し、
 * 完了時に世代が変わっていたら結果を破棄して undefined を返す。
 * 呼び出し側は undefined を「破棄された応答」として扱う。
 */
export async function runGuarded<T>(
  session: SessionManager,
  task: () => Promise<T>,
): Promise<T | undefined> {
  const generation = session.generation
  const result = await task()
  if (!session.isCurrent(generation)) return undefined
  return result
}
