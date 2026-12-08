// レシピ研究所 P0-1 データ層：アカウント分離（セッション世代管理）
// 正は詳細設計 v2.3 第④章 4.6：ローカル DB はユーザー ID 単位で分離、
// ログアウト／切り替え時はメモリ上の状態とクエリキャッシュを破棄し、
// 画面ツリーを uid キーで再マウントする。非同期取得にはセッション世代を
// 紐付け、世代が異なる応答は破棄する。ローカル DB 削除時は接続を閉じて
// から削除する。ログアウトしてもローカル DB は残し、再ログインで再開できる。
//
// E3 レビュー対応（接続管理）：
// - DB 接続は登録時に uid と紐付けて保持する。ログアウト時とユーザー
//   切替時は、旧ユーザーの接続を閉じてから参照を破棄する（閉じ忘れて
//   接続が残ったまま DB 削除や別ユーザーの操作に干渉しないように）。
// - deleteLocalData(uid) は、登録済み接続の uid が削除対象と一致する
//   場合にだけその接続を閉じる。一致しない接続には一切触れず、別
//   ユーザーの DB を誤って閉じたり削除したりしない。
// - registerDbConnection は、現在のセッションユーザーと一致しない
//   uid の接続を登録しない（E3 最終レビュー対応）。DB オープン待機中に
//   ユーザーが切り替わると、遅れて完了した旧ユーザーの接続が登録され、
//   新ユーザーの接続を閉じてしまう競合があるため。openUserDb 側でも
//   登録前に uid を照合する（二重の防御）。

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
 * セッションのユーザーが想定と変わっていたため、処理を中断したことを
 * 示す。例えば DB のオープン待機中にユーザーが切り替わり、遅れて完了
 * した旧ユーザーの DB を接続登録せずに破棄するケース。同期側の
 * SyncAbortedError と対になる、セッション／接続側の中断シグナルで、
 * 呼び出し側は「破棄された処理」として扱い、結果を画面や状態へ
 * 反映しない。
 */
export class SessionAbortedError extends Error {}

/** 登録済みの DB 接続。uid と必ずセットで保持する。 */
interface DbConnection {
  uid: string
  close: () => Promise<void>
}

/**
 * セッション世代と DB 接続の管理。E4 のログイン UI がこのクラスを使い、
 * App 側は uid をキーに画面ツリーを再マウントする。
 *
 * - switchUser(uid)：別ユーザーへ切り替える。状態（uid・世代）は即座に
 *   更新し、旧ユーザーの DB 接続が登録されていれば閉じてから返す。
 *   同じ uid への切り替えでは接続は閉じない（同じ DB を開き直す必要は
 *   ないため）。
 * - logout()：uid を null にし世代を進め、開いている DB 接続を閉じる。
 *   ローカル DB 自体は残す（再ログインで再開）。
 * - registerDbConnection(uid, closer)：開いた DB の close 関数を uid と
 *   紐付けて登録する。既に別の接続が登録されていれば先に閉じる。
 *   ただし、現在のセッションユーザーと一致しない uid の接続は登録
 *   しない。渡された接続はそのまま閉じ、SessionAbortedError を投げる
 *   （オープン待機中のユーザー切替で遅れてきた旧ユーザーの接続が、
 *   新ユーザーの接続を差し替えて閉じてしまう競合への防御）。
 * - deleteLocalData(uid)：削除対象ユーザーの接続だけを閉じてからローカル
 *   DB を削除する（ACC-06）。削除後は初回全件取得で復旧する。
 * - isCurrent(generation)：非同期応答の受け取り時に呼び、世代が
 *   異なれば応答を破棄する（ACC-05）。
 *
 * switchUser / logout は状態更新を同期的に行うため、await しなくても
 * 直後の uid / generation の読み取りは新しい状態を返す。返り値の
 * Promise は「旧接続の close 完了」まで待つためのものである。
 */
export class SessionManager {
  private state: SessionState = { uid: null, generation: 0 }
  private connection: DbConnection | null = null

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

  /** 現在のセッション状態のスナップショット（同期開始時の記録用）。 */
  snapshot(): SessionState {
    return { ...this.state }
  }

  /** 現在開いている DB 接続の uid。未登録なら null。 */
  get connectedUid(): string | null {
    return this.connection?.uid ?? null
  }

  /**
   * 開いた Dexie 接続の close 関数を uid と紐付けて登録する。
   * 既存の接続があれば（別ユーザーのものも含め）先に閉じてから差し替える。
   *
   * ただし uid が現在のセッションユーザーと一致しない場合は登録しない。
   * DB オープン待機中にユーザーが切り替わると、遅れて完了した旧
   * ユーザーの接続がここへ届き、新ユーザーの接続を差し替えて閉じて
   * しまう可能性があるためである。その場合、渡された接続は誰の管理
   * にも入らないので、そのまま閉じてリークを防ぎ、
   * SessionAbortedError を投げる。登録済みの接続には一切触れない。
   */
  async registerDbConnection(uid: string, closer: () => Promise<void>): Promise<void> {
    if (uid !== this.state.uid) {
      try {
        await closer()
      } catch {
        // close の失敗より「登録を拒否した」ことを優先して伝える。
      }
      throw new SessionAbortedError(
        `registerDbConnection: uid "${uid}" does not match the current session user`,
      )
    }
    const prev = this.connection
    this.connection = { uid, close: closer }
    if (prev && prev.close !== closer) {
      await prev.close()
    }
  }

  /**
   * 後方互換用の別名。E3 初版の registerDbCloser(closer) とは引数が
   * 異なり、uid を必須とする（接続とユーザーの対応を曖昧にしないため）。
   */
  async registerDbCloser(uid: string, closer: () => Promise<void>): Promise<void> {
    return this.registerDbConnection(uid, closer)
  }

  /** ログイン／ユーザー切り替え。世代を進め、旧ユーザーの接続を閉じる。 */
  async switchUser(uid: string): Promise<SessionState> {
    const stale =
      this.connection && this.connection.uid !== uid ? this.connection : null
    if (stale) this.connection = null
    this.state = { uid, generation: this.state.generation + 1 }
    if (stale) await stale.close()
    return { ...this.state }
  }

  /** ログアウト。DB 接続を閉じてから参照を破棄する。ローカル DB は残す。
   * メモリ上の状態破棄は呼び出し側（React の state 破棄＋uid キーでの
   * 再マウント）で行う。 */
  async logout(): Promise<SessionState> {
    const conn = this.connection
    this.connection = null
    this.state = { uid: null, generation: this.state.generation + 1 }
    if (conn) await conn.close()
    return { ...this.state }
  }

  /** 応答が現在の世代のものかを判定する。異なれば破棄する（ACC-05）。 */
  isCurrent(generation: number): boolean {
    return generation === this.state.generation
  }

  /**
   * ローカル DB を削除する。削除対象と接続ユーザーが一致する場合にだけ
   * その接続を先に閉じてから削除する（ACC-06）。別ユーザーの接続が
   * 開いている場合は、その接続には触れずに対象 DB だけを削除する
   * （別ユーザーの DB を誤って閉じたり削除したりしない）。
   */
  async deleteLocalData(uid: string): Promise<void> {
    if (this.connection && this.connection.uid === uid) {
      const conn = this.connection
      this.connection = null
      await conn.close()
    }
    await this.dbHandle.deleteDatabase(uid)
  }
}

/**
 * 非同期処理を世代ガードつきで実行する。処理開始時の世代を記録し、
 * 完了時に世代が変わっていたら結果を破棄して undefined を返す。
 * 呼び出し側は undefined を「破棄された応答」として扱う。
 * 注意：これは完了時点の判定であり、処理中の副作用は防げない。
 * 副作用を持つ処理（同期の Dexie 適用など）は SyncClient の世代
 * ガード（適用直前の確認）を使うこと。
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
