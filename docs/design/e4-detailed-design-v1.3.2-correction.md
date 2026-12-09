# レシピ研究所 P0-1 E4 詳細設計書 v1.3.2（初期化順序・URL処理の明確化差分）

- 版：v1.3.2
- 作成：2026-12-09
- 作成担当：ChatGPT（設計・レビュー担当）
- 対象：`docs/design/e4-detailed-design-v1.3-amendment.md` および `docs/design/e4-detailed-design-v1.3.1-correction.md`
- 適用元コミット：`66aadb5`
- 状態：レビュー中（ユーザー承認前）
- 対象工程：E4「認証と画面骨格」

## 0. 本書の位置づけ

本書は、v1.3およびv1.3.1の認証初期化仕様について、v1.2の既存記述との適用関係とURL処理範囲を明確にする追加修正差分である。

本書で明示的に置換する箇所以外は変更しない。E4の実装開始を許可するものではない。

## 1. v1.2第4.4節「各段階の詳細」の起動時処理を明示的に置換

v1.2第4.4節「1〜2. セッション確定、受付停止と世代の無効化」にある、次の記述：

> 起動時に `getSession()` を呼び、並行して `onAuthStateChange` を購読する。

は、次の仕様に置き換える。

### 起動時の順序

**A. Magic Link callbackがある場合**

1. Supabaseクライアントを生成する。
2. URLから`token_hash`と`type`を確認する。
3. 該当パラメータをURLから除去する。
4. `verifyOtp({ token_hash, type: 'email' })`の完了を待つ。
5. AuthOrchestratorが`onAuthStateChange`の購読を開始する。
6. 購読開始後に`getSession()`を実行する。
7. `getSession()`で確定したセッション・uidを使い、v1.2第4.4節の正規初期化シーケンスへ進む。

**B. Magic Link callbackがない通常起動の場合**

1. Supabaseクライアントを生成する。
2. AuthOrchestratorが`onAuthStateChange`の購読を開始する。
3. 購読開始後に`getSession()`を実行する。
4. `getSession()`で確定したセッション・uidを使い、v1.2第4.4節の正規初期化シーケンスへ進む。

### 共通規則

- `onAuthStateChange`の購読開始と`getSession()`を並行開始しない。必ず購読開始を先に完了させ、その後に`getSession()`を呼ぶ。
- 購読開始後、`INITIAL_SESSION`イベントと`getSession()`の結果が競合・重複することは許容する。uid／初期化世代単位のin-flight管理により、bootstrapは一度だけ実行する。
- Authイベントのコールバック内から別のSupabase呼び出しを直接開始しない。イベント情報をAuthOrchestratorのキュー等へ渡して処理する。
- callbackがある場合は、`verifyOtp`完了前にAuthイベント購読、`getSession()`、bootstrapを開始しない。
- v1.2第4.4節の手順2以降（受付停止・世代無効化、`switchUser`、旧状態破棄、profiles取得、Dexie接続、マスタ取得、初回同期、ready化）は変更しない。
- v1.2第4.6節のAuthイベント別処理と、同節の「`getSession()`／現在uid／世代で最終状態を確定する」方針は維持する。

本節は、v1.2第4.4節の起動時順序に関する記述を明示的に置換する。v1.3第3.1節およびv1.3.1第3節と合わせて適用する。

## 2. v1.3第2.3節のURL除去範囲を明確化

本設計のMagic Link callbackで認証に使用するURLクエリパラメータは、`token_hash`と`type`の2つとする。

- `token_hash`と`type`は、値をメモリへ退避した直後、`verifyOtp`を呼ぶ前にURLから除去する。
- それ以外のアプリ用クエリパラメータは保持する。
- `pathname`、GitHub Pagesの`/recipe-lab/` base path、および`hash`も保持する。
- `token_hash`または`type`が欠落・重複している場合も、存在する認証パラメータをURLから除去してから不正callbackとして扱う。
- 本設計ではImplicit Flowの`access_token`／`refresh_token`やOAuthの`code`を受け付けない。将来OAuthを導入する場合は、別途callback仕様を設計する。

したがって、v1.3第2.3節の「認証関連クエリを除去」という表現は、「`token_hash`および`type`を除去し、その他のクエリは保持する」と読み替える。

## 3. テスト項目の追加

次のテストをv1.3第4章へ追加する。

| ID | ケース | 期待結果 |
|---|---|---|
| UI-E4-16 | 通常起動時の購読・セッション取得順序 | `onAuthStateChange`購読開始後に`getSession()`が呼ばれ、並行開始されない。`INITIAL_SESSION`との競合時もbootstrapは一度だけ |
| UI-E4-17 | callback URLにアプリ用クエリとhashが含まれる | `token_hash`と`type`のみ除去し、その他のクエリ、pathname、base path、hashを保持 |
| UI-E4-18 | callback時の初期化順序 | `verifyOtp`完了前にAuthイベント購読、`getSession()`、bootstrapが開始されない |

## 4. 変更しない方針

- Magic Link＋TokenHash＋`verifyOtp({ token_hash, type: 'email' })`を維持する。
- `flowType: 'pkce'`、`detectSessionInUrl: false`を維持する。
- `shouldCreateUser: false`およびSupabase新規登録無効を維持する。
- callback成功後の通常セッション初期化とbootstrapの唯一の責任者はAuthOrchestratorとする。
- v1.2第4.4節の正規初期化シーケンスのうち、起動時の購読・`getSession()`順序以外は変更しない。
- iPhone Safari／ホーム画面アプリでの実機確認を完了条件として維持する。

---

**以上。本書はv1.3／v1.3.1の追加修正差分であり、レビュー中。ユーザー承認および別途の実装開始承認があるまで実装を開始しない。**
