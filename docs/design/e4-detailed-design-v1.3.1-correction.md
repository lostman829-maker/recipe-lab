# レシピ研究所 P0-1 E4 詳細設計書 v1.3.1（認証初期化順序の修正差分）

- 版：v1.3.1
- 作成：2026-12-09
- 作成担当：ChatGPT（設計・レビュー担当）
- 対象：`docs/design/e4-detailed-design-v1.3-amendment.md`
- 適用元コミット：`2fa1028`
- 状態：レビュー中（ユーザー承認前）
- 対象工程：E4「認証と画面骨格」

## 0. 本書の位置づけ

本書は、E4詳細設計書v1.3改訂差分に対する修正差分である。v1.2およびv1.3のうち、本書で明示的に置換する箇所以外は変更しない。

本書は設計レビュー中の文書であり、E4の実装開始を許可するものではない。v1.3の内容と本書を合わせてレビュー対象とする。

## 1. 修正理由

v1.3第2.3節には、次の2つの記述が併存していた。

- callback処理を通常の`getSession()`、Authイベント購読、ユーザー別Dexie接続より先に実行する。
- Authイベント購読をcallback処理より先に開始する。

この2つは初期化順序として矛盾する。また、callback中のページ再読み込みについて、旧TokenHashの再使用と二重検証を避ける期待動作が十分に定義されていなかった。

## 2. v1.3第2.3節の末尾を次の文章へ置換

> callback処理が完了するまでは、通常のAuthイベント購読、`getSession()`による通常セッション復元、AuthOrchestratorのbootstrapを開始しない。callback完了後、AuthOrchestratorがAuthイベント購読を開始し、その後に`getSession()`で現在のセッションを確認する。`verifyOtp`が発火させたAuthイベントを購読前に取り逃しても、Supabase Authが永続化したセッションを`getSession()`で取得できるため、Authイベントの受信をセッション確立の唯一の根拠にしない。

> callback処理中にAuthイベント購読を先行開始する実装は禁止する。callback処理と通常初期化の双方からbootstrapを開始してはならず、bootstrapの唯一の責任者はAuthOrchestratorとする。

## 3. v1.3第3.1節「認証callback先行処理」を次の内容へ置換

起動順序は次のとおり。

1. Supabaseクライアントを生成する。
2. URLに`token_hash`または`type`が含まれるか確認する。
3. 認証関連パラメータがある場合、第2.3節のcallback処理を実行する。TokenHashをメモリへ退避した直後にURLから除去し、`verifyOtp`の完了を待つ。
4. callback処理が完了した後、AuthOrchestratorがAuthイベント購読を開始する。
5. Authイベント購読の開始後に`getSession()`を実行し、現在のセッションを確認する。
6. 以降はv1.2第4.4節の正規初期化シーケンスへ合流する。
7. profiles確認、SessionManager切替、Dexie接続、マスタ取得、初回同期を行う。

TokenHashがある場合、`verifyOtp`完了前に`getSession()`の結果だけで未認証画面へ確定してはならない。`verifyOtp`成功後にAuthイベントが既に発火済みであっても、`getSession()`で永続化済みセッションを取得して通常初期化へ進む。

callbackがない通常起動では、手順4以降を通常どおり実行する。

Authイベントと`getSession()`の両方が同じセッションを検知しても、uid／初期化世代単位のin-flight管理によりbootstrapは一度だけ実行する。

## 4. callback中の再読み込みに関する動作を追加

v1.3第3.2節の状態表へ次の行を追加する。

| 状況 | 動作 |
|---|---|
| TokenHash検証中にページが再読み込みされた | URLからTokenHashは既に除去されているため、古いTokenHashを再使用しない。起動後に`getSession()`でセッションを確認し、セッションがなければログイン画面へ戻してリンク再送を案内する。セッションが既に永続化されていれば通常初期化へ進む |

追加規則：

- TokenHashをlocalStorage、Dexie、URL以外の永続領域へ複製しない。
- ページ再読み込み後に、古いTokenHashを推測・復元して`verifyOtp`を再実行しない。
- `verifyOtp`成功後にセッションが永続化される前にページが終了した場合は、リンク再送で復旧する。自動的な二重検証で復旧させない。
- 再読み込みによって認証状態が確定できない場合も、Dexieを開いたり認証済み画面を表示したりしない。

## 5. v1.3第4章のテストケースUI-E4-12を次へ置換

| ID | ケース | 期待結果 |
|---|---|---|
| UI-E4-12 | callback中に再読み込み／Authイベント重複 | 古いTokenHashを再使用しない。永続化済みセッションがあれば通常初期化へ進み、なければログイン画面でリンク再送を案内する。いずれの場合も`verifyOtp`の自動二重実行、bootstrapの重複、Dexieの二重切替を発生させない |

## 6. 変更範囲と非変更事項

本修正で変更するのは、callbackと通常Auth初期化の順序、およびcallback中の再読み込み時の復旧動作・テスト期待値のみ。

次のv1.2／v1.3の方針は変更しない。

- メールのMagic Linkを使い、OTPコード入力方式は追加しない。
- `shouldCreateUser: false`を維持し、新規登録を無効のままにする。
- `flowType: 'pkce'`、`detectSessionInUrl: false`を維持する。
- TokenHashは`verifyOtp({ token_hash, type: 'email' })`で検証する。
- callback成功後のセッション管理とbootstrapの唯一の責任者はAuthOrchestratorとする。
- v1.2第4.4節の正規初期化シーケンス、SessionManager、Dexie、同期、RLSの仕様は変更しない。
- iPhone Safari／ホーム画面アプリでの実機確認を完了条件として維持する。

---

**以上。本書はv1.3の認証初期化順序に対する修正差分であり、レビュー中。ユーザー承認および別途の実装開始承認があるまで実装を開始しない。**
