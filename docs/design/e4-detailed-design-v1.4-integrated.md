# レシピ研究所 P0-1 E4 詳細設計書・実装計画

- 版: v1.4（統合版）
- 作成: 2026-12-08、シロ（実装担当）
- 改訂: 2026-12-08、v1.0 の ChatGPT レビュー結果とユーザー承認済み方針（1-1〜1-4）を反映
- 改訂: 2026-12-09、v1.1 の ChatGPT 再レビュー結果（追加確認・修正依頼5項目）を反映
- 統合: 2026-12-09、シロ（作成・実装担当）。v1.2 本文へ、ChatGPT（設計・レビュー担当）作成の v1.3 改訂差分および v1.3.1〜v1.3.4 修正差分を反映した統合版。本文の該当箇所へ反映済みであり、差分文書を末尾へ貼り付けたものではない
- 状態: レビュー中（v1.4 の ChatGPT レビューとユーザー承認前）。本書は E4 実装開始を許可するものではない
- 参照元コミット（レビュー用ブランチ `review/e4-design-v1.3-amendment`）:
  - v1.2 本文: コミット `dd9849b`、ファイル `docs/design/e4-detailed-design-v1.2.md`、blob SHA `9beccaf8c41894ae843017000165edc0889124be`
  - v1.3 改訂差分: コミット `2fa1028`、ファイル `docs/design/e4-detailed-design-v1.3-amendment.md`
  - v1.3.1 修正差分: コミット `66aadb5`、ファイル `docs/design/e4-detailed-design-v1.3.1-correction.md`
  - v1.3.2 修正差分: コミット `2413e10`、ファイル `docs/design/e4-detailed-design-v1.3.2-correction.md`
  - v1.3.3 修正差分: コミット `b284d64`、ファイル `docs/design/e4-detailed-design-v1.3.3-correction.md`
  - v1.3.4 修正差分: コミット `de12b6d`、ファイル `docs/design/e4-detailed-design-v1.3.4-correction.md`

## 改訂履歴

| 版 | 日付 | 内容 |
|---|---|---|
| v1.0 | 2026-12-08 | 初版 |
| v1.1 | 2026-12-08 | 下記の修正を反映（詳細は各節） |
| v1.2 | 2026-12-09 | 初回アカウント作成方式の見直し（第3.9節を全面改訂）、オフライン初期化シーケンスの明文化（第4.5節）、複数タブ同期の競合テスト追加とデータ層レベルの実測（第4.7節、第12.5節）、E3 非同期 DB 接続競合の最終確認結果の反映（第6.3節）。詳細は「v1.1 からの主な変更点」 |
| v1.3 | 2026-12-09 | ChatGPT 作成の改訂差分。PKCE マジックリンクを TokenHash＋`verifyOtp` 方式へ変更（第3.1節・第3.2節・第3.4節・第3.6節）、起動・初期化シーケンスへの callback 先行処理の追加（第4.4節）、実機・表示テストの追加（第12.8節）、メール送信の運用前提の全面置換（第13.4節）、未決事項の更新（第14.3節）、リスクの追加・更新（第15章）、実装開始条件の更新（第16章） |
| v1.3.1 | 2026-12-09 | ChatGPT 作成の修正差分。認証初期化順序の修正（callback 完了まで Auth イベント購読・`getSession()`・bootstrap を開始しない）、callback 中の再読み込み時の動作追加、UI-E4-12 の置換 |
| v1.3.2 | 2026-12-09 | ChatGPT 作成の修正差分。v1.2 第4.4節の起動時処理（`getSession()` と購読の並行開始）の明示的な置換、URL 除去範囲の明確化（除去するのは `token_hash` と `type` のみ）、テスト UI-E4-16〜18 の追加 |
| v1.3.3 | 2026-12-09 | ChatGPT 作成の修正差分。未対応の認証 callback パラメータ（`access_token`、`refresh_token`、`code`。Query・Fragment 双方）の処理規則と、テスト UI-E4-19〜21 の追加 |
| v1.3.4 | 2026-12-09 | ChatGPT 作成の修正差分。URL fragment 内の認証パラメータの解析方法の具体化（セグメント単位の判定・除去・通常 hash の保持）と、テスト UI-E4-22〜26 の追加 |
| v1.4 | 2026-12-09 | 統合版。v1.2 本文へ v1.3〜v1.3.4 の差分をすべて反映し、旧記述・矛盾する記述を除去した。統合内容と矛盾の採用理由は「v1.2 からの主な変更点（v1.3〜v1.3.4 の統合）」に記載 |

### v1.2 からの主な変更点（v1.3〜v1.3.4 の統合）

統合にあたり、差分は末尾への貼り付けではなく本文の該当箇所へ反映した。主な統合箇所は次のとおり。

1. **マジックリンク方式の全面置換（第3.6節）**：v1.3 第2章により第3.6節を全面置換した。メールテンプレートは `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=email` の TokenHash 方式とし、クライアントは起動時に `token_hash` と `type` を検出・除去したうえで `verifyOtp({ token_hash, type: 'email' })` によりセッションを確立する。
2. **クライアント設定の置換（第3.4節）**：v1.3 第1.3節により、`detectSessionInUrl` を `false` へ置換した（理由は下記の矛盾1）。
3. **接続先・リダイレクトと Auth 設定の補足（第3.1節・第3.2節）**：v1.3 第1.1節・第1.2節を反映した。`emailRedirectTo` はアプリのルート URL のみ（クエリ文字列なし）とし、E4-0 の設定確認へ Magic Link テンプレートが TokenHash 方式であることの確認を追加した。
4. **認証 callback 先行処理と起動順序の統一（第3.6節・第4.4節）**：v1.3 第3章、v1.3.1、v1.3.2 を統合した。callback がある場合は `verifyOtp` 完了後に Auth イベント購読を開始し、その後に `getSession()` を実行する。通常起動でも購読開始と `getSession()` は並行開始しない。v1.2 第4.4節にあった「起動時に `getSession()` を呼び、並行して `onAuthStateChange` を購読する」という記述は、v1.3.2 第1節により明示的に置換した。
5. **未対応の認証パラメータと Fragment 解析（第3.6節）**：v1.3.3 と v1.3.4 を統合した。`access_token`、`refresh_token`、`code` は Query・Fragment のいずれにあっても未対応パラメータとして除去し、存在する場合は `token_hash` が同時にあっても認証処理を拒否する。Fragment は `URL.hash` 全体を `URLSearchParams` へ渡さず、`&` 区切りのセグメントとして解析し、該当セグメントのみを除去して通常の hash（`#/recipes` 等のルーティングを含む）を保持する。
6. **callback 中の再読み込み時の動作（第3.6節）**：v1.3.1 第4節を反映した。TokenHash は URL から除去済みのため再使用せず、永続化済みセッションの有無で通常初期化または再送案内へ分岐する。
7. **メール送信の運用前提の全面置換（第13.4節）**：v1.3 第5章により全面置換した。Supabase 標準 SMTP は Organization Team に属する事前承認済みメールアドレスへの送信に限られ、プロジェクト全体で2通／時の制限があり SLA はない（2026-12-09 時点の公式仕様）。E4-0 での判定手順も同節に統合した。
8. **未決事項の置換（第14.3節）**：v1.3 第6章により置換した。第1項は TokenHash＋`verifyOtp` 方式を前提とする内容へ更新されている。
9. **リスクの追加・更新（第15章）**：v1.3 第7章の5項目（TokenHash の残留、callback 処理と Auth イベントの競合、メールリンクの事前スキャン、標準 SMTP の制限、iPhone の起動文脈差）を追加した。
10. **実装開始条件の更新（第16章）**：v1.3 第8章により条件を7項目へ更新した。設計承認と実装開始承認は別であることを明記した。
11. **テスト項目の追加（第12.8節）**：v1.3 第4章の UI-E4-09〜15、v1.3.1 で置換された UI-E4-12、v1.3.2 の UI-E4-16〜18、v1.3.3 の UI-E4-19〜21、v1.3.4 の UI-E4-22〜26 を追加した。

統合時に解消した矛盾と採用理由:

| # | 矛盾の内容 | 採用した内容と理由 |
|---|---|---|
| 1 | `detectSessionInUrl`：v1.2 第3.4節は `true`（OAuth／マジックリンクのコールバックを処理する）だったが、v1.3 第1.3節は `false` を指定した | v1.3 を採用し `false` とした。E4 では TokenHash コールバックをアプリ側で明示処理するため、SDK の暗黙的な URL 検出との二重処理を避ける必要がある |
| 2 | メールテンプレート：v1.2 第3.2節は「初期は Supabase 標準を利用する」としていたが、v1.3 第1.2節・第2.1節は TokenHash 方式への変更を必須とした | v1.3 を採用した。`{{ .ConfirmationURL }}` を使う既定テンプレートのままでは TokenHash 方式のクライアント実装と一致しない。2026-12-09 の読み取り調査で、現在のプロジェクトのテンプレートは既定（ConfirmationURL 方式）のままであることを確認済みであり、変更は E4-0 で実施する（本書の作成時点では未変更） |
| 3 | マジックリンクのコールバック処理：v1.2 第3.6節は「supabase-js が URL 内の認証情報を処理」する前提だったが、v1.3 第2章はアプリ側の明示処理（検出・除去・`verifyOtp`）へ全面置換した | v1.3 を採用した。Supabase の公式案内では、PKCE のマジックリンクは TokenHash をテンプレートへ含め `verifyOtp()` でセッションを確立する構成であり、`detectSessionInUrl` の自動処理は別のブラウザ文脈で開かれた場合に成立しない（2026-12-09 の事実確認に基づく） |
| 4 | Auth イベント購読の開始時点：v1.3 第2.3節には「callback を通常のセッション復元・Auth イベント購読より先に実行する」と「Auth イベント購読を callback 処理より先に開始する」が併存していた | v1.3.1 第2節・第3節を採用し、「callback 完了までは Auth イベント購読、`getSession()`、bootstrap を開始しない。callback 完了後に AuthOrchestrator が購読を開始し、その後に `getSession()` を実行する」へ統一した。二重 bootstrap を避け、bootstrap の唯一の責任者を AuthOrchestrator とするためである |
| 5 | 起動時の `getSession()` と購読の関係：v1.2 第4.4節は「並行して購読する」としていたが、v1.3.2 第1節は並行開始しない順序を定義した | v1.3.2 を採用した（v1.3.2 自身が v1.2 第4.4節の当該記述を明示的に置換すると定めている）。`INITIAL_SESSION` と `getSession()` の結果の競合は許容し、uid／初期化世代単位の in-flight 管理で bootstrap を一度だけ実行する |
| 6 | URL からの除去範囲：v1.3 第2.3節は「`token_hash`、`type` および認証関連クエリを除去」としていたが、v1.3.2 第2節は除去対象を `token_hash` と `type` に限定し、その他のクエリの保持を明示した | v1.3.2 を採用した（v1.3.2 自身が読み替えを定めている）。これに v1.3.3／v1.3.4 の未対応パラメータ（`access_token`、`refresh_token`、`code`）の除去を加えたものが、第3.6節の統合後の除去規則である |
| 7 | メール送信の運用前提：v1.2 第13.4節は標準送信の利用と制約の可能性に触れるのみだったが、v1.3 第5章は公式仕様に基づく具体的な制約と E4-0 での判定手順を定めた | v1.3 を採用し全面置換した。標準 SMTP の宛先制限は、オーナー宛の実メールログインが成立するかどうかを左右するためである |
| 8 | 未決事項 第1項（iPhone の認証コールバック）：v1.2 第14.3節は PKCE のコード検証子の文脈不一致を前提としていたが、v1.3 第6章は TokenHash＋`verifyOtp` 方式の採用を前提に書き換えた | v1.3 を採用した。`verifyOtp` はリンクを開いた文脈に PKCE verifier が存在することを要求しないため、残る確認点は「PWA がどの文脈で開くか」と「セッション保存先」である |
| 9 | 実装開始条件：v1.2 第16章は4条件だったが、v1.3 第8章は7条件へ更新した | v1.3 を採用した。テンプレートの TokenHash 化、標準 SMTP の宛先確認、秘密情報の非混入が、実装開始前に満たすべき条件として追加されたためである |

なお、v1.2 の「本書の範囲」にある機能範囲（承認済みの基本設計・詳細設計を変更、削除、縮小しない）は v1.4 でも維持する。本統合では、既存の決定事項（ユーザー承認済み方針 1-1〜1-4、E2／E3 の確定仕様、同期プロトコル等）を削除・変更していない。

### v1.1 からの主な変更点

1. **初回アカウント作成方法の見直し【重要】（第3.9節を全面改訂）**：v1.1 の「新規登録を一時的に有効化し、アプリ側の `shouldCreateUser` も一時的に `true` にする」方式は採用しない。アプリは公開 GitHub Pages で運用するため、一時開放中は第三者も登録できる状態になり得るためである。新方式は、Supabase Dashboard の管理機能（Add user）でオーナーの初期ユーザーを作成し、アプリ側は最初から `shouldCreateUser: false`、Supabase 側の新規登録も無効のままとする。成立確認として、東京プロジェクトの実環境で次を確認した（2026-12-09、読み取り確認のみ。設定変更は行っていない）。
   - auth.users への作成トリガー `trg_on_auth_user_created`（→ `fn_handle_new_user()`）が存在し、`profiles` 行と `user_sync_state` 行（`current_revision = 0`）を生成する。
   - E2 で SQL 経由で作成したテストユーザー2名について、両名とも `profiles` 行と `user_sync_state` 行が存在し、メール確認済みであることを DB の現状で確認した。トリガーは auth.users への INSERT で発火するため、作成経路（SQL／Dashboard／Admin API）を問わず同じ初期化が行われる。
   - 現在の Auth 設定は `disable_signup: false`（新規登録はまだ有効）であり、E4-0 で無効化する必要がある。あわせて Site URL はデフォルト値（`http://localhost:3000`）のまま、Redirect URLs の許可リストも未登録であることを確認した（いずれも E4-0 の作業として明記）。
   - Supabase の仕様上、サインアップ無効化（`disable_signup`）は新規ユーザー作成経路だけを止め、既存ユーザーのサインインと管理者によるユーザー作成には影響しない。また `signInWithOtp` の `shouldCreateUser: false` は、既存ユーザーには通常どおりマジックリンクを送り、未登録アドレスには作成せずエラー（`otp_disabled`）を返す。したがって Dashboard 作成ユーザー＋ `shouldCreateUser: false` の組み合わせは成立する。
2. **オフライン時の初期化シーケンスの明文化（第4.5節）**：オンライン時の正規シーケンス（第4.4節）と並ぶ形で、オフライン起動時の初期化シーケンス7手順を明記した。ユーザー分離・世代管理の原則はオンライン時と同一であることも明記した。
3. **複数タブ同期の競合テスト（第4.7節、第12.5節）**：第4.7節の方針（E4 ではタブ間排他制御を実装しない）は維持し、テストケース LIVE-15 を追加した。あわせて E3 検証環境でデータ層レベルの同時実行テストを実際に実行し、全18項目が成功した（同一 fake-indexeddb を共有する2つの SyncClient から syncCycle を同時開始し、カーソルの不整合・同期失敗・データ欠落・監査ログ重複のいずれも発生しないことを確認。5回連続実行でも安定）。実ブラウザの2タブでの確認は従来どおり手動確認項目に残す。
4. **E3 の非同期 DB 接続競合の最終確認（第6.3節）**：修正コミット `dae90ec`（recipe-lab リポジトリ main の現行 HEAD）の実コードとテスト結果を再確認し、設計書側にも根拠を明記した。検証スクリプトの再実行でも既存分（79件＋28件）が全件成功している。

### v1.0 からの主な変更点

1. **ログイン方式の確定（ユーザー承認 1-1）**：E4 ではメールログイン（マジックリンク）のみを実装範囲とする。Google ログインは E4 の完了条件から外し、E4 の認証基盤が安定した後の後続工程へ移した（第1.4節、第3.3節、第3.7節、第11章）。
2. **新規登録の制限（ユーザー承認 1-2）**：初回アカウント作成の手順と、作成後に新規登録を閉じる手順を新設した（第3.9節）。
3. **オフライン表示の確定（ユーザー承認 1-3）**：オフライン時の読み取り専用表示を「特例」から承認済み方針へ改め、確定操作を許可しない範囲と、P0-3 の前倒しではないことを明記した（第4.5節、第9.6節）。
4. **ログアウト範囲の確定（ユーザー承認 1-4）**：対象は現在の端末のみ、ローカルデータは削除しないことを承認済み方針として明記した（第3.8節、第8.1節）。
5. **同期カーソルの仕様照合（必須修正 2-1）**：第7.6節を E2 確定仕様（詳細設計 v2.5 第1章、移行 0001 の `get_sync_changes`）と E3 実装（`SyncClient.syncCycle`）の実際の挙動に基づいて全面改訂した。新規サイクルは毎回 `p_cursor=0`、`p_upper=NULL` で開始し、保存済みカーソルから再開するのは未完了サイクルの復旧時のみであること、およびその帰結（全件再取得方式であることと負荷特性）を明記した。
6. **ユーザー切替処理の順序統一（必須修正 2-2）**：初回ログイン・再ログイン・ユーザー切替に共通する単一の正規シーケンスを第4.4節に定義し、第8.3節の記述をこれへ統一した。v1.0 の第4.4節（profiles 取得後に switchUser）と第8.3節（switchUser 後に profiles 取得）で異なっていた順序は、後者（セッション無効化を先行させる順序）へ統一した。
7. **Google とメールログインの同一メール問題（必須修正 2-3）**：後続工程で Google ログインを追加する際の課題として明記した。メールアドレスの一致だけでは自動統合せず、連携には本人確認を伴う明示的手順が必要とする（第3.3節）。
8. **profiles 取得失敗時の再試行の具体化（必須修正 2-4）**：再試行の対象エラー、最大回数、間隔、終了後の画面・処理を数値で定義した（第4.4.1節）。
- 工程: E4「認証と画面骨格」
- 前提: 基本設計書 v1.1（確定版）、P0-1 詳細設計書 v2.3（全文）＋v2.4／v2.5（差分。正は v2.5 > v2.4 > v2.3）
- 実装済み前提: E1（画面プロトタイプ）、E2（Supabase DB／RLS／関数／トリガー、追加マイグレーション0002を含む）、E3（Dexie／同期／下書き／セッション世代管理）
- 本書の範囲: **E4の詳細設計と実装計画のみ**。本書の作成時点では、コード実装・DB変更・Supabase設定変更は行わない（本書自体のレビュー用ブランチへの登録は、ChatGPT への受け渡し方法として行う）。設計レビューとユーザー承認を受ける前にE4実装を開始しない。
- 機能範囲: 承認済みの基本設計・詳細設計を変更、削除、縮小しない。E4で先行接続しない機能は、後続工程の担当範囲として明示する。

---

## 0. 現行コード・基盤の確認結果

E4は新規に認証基盤を作るのではなく、E3で用意されたデータ層の公開口を、認証状態と画面へ安全に接続する工程とする。

| 対象 | 現状 | E4での扱い |
|---|---|---|
| `src/data/supabase.ts` | URL／anonキーを `import.meta.env` から読み、`persistSession: true`、`autoRefreshToken: true` のクライアントを生成する。`flowType` は未指定（インストール済み supabase-js の既定は implicit）であり未使用 | E4の認証クライアントとして拡張する。保存キー、PKCE（`flowType: 'pkce'`、`detectSessionInUrl: false` とアプリ側コールバック処理。第3.4節・第3.6節）、テスト用生成口を明確化する |
| `src/data/session.ts` | `SessionManager` が uid、世代、DB接続を管理する。`switchUser`、`logout`、`registerDbConnection`、`deleteLocalData`、`SessionAbortedError` を実装済み | そのまま認証オーケストレーターの中核として使う。新規の世代管理を作らない |
| `src/data/db.ts` | `openUserDb(session, uid)` がオープン後のuid照合と接続登録を行う。Dexieに業務データ、マスタ、下書き、同期カーソル、削除監査ログを保持する | ログイン確定後にだけ呼ぶ。接続ライフサイクルは `SessionManager` に委ねる |
| `src/data/sync.ts` | `SyncClient` が `get_sync_changes` のページング、上限R固定、適用、カーソル保存、世代ガードを行う。`fetchMasters` も実装済み | 本番経路では `session` と `uid` の指定を必須にする。同期の起動制御だけを新規コントローラーで包む |
| `src/data/drafts.ts` | ユーザー別Dexie内にフォーム下書きを保持する。サーバーへは送らない | E4では下書き保全の境界を定義する。冪等性キー等の書き込み意図はE6／E8接続時に保持できるよう拡張方法を定める |
| `src/data/canonical.ts` | サーバーと同じ正規化JSON／SHA-256／冪等性キー生成を実装済み | 書き込みコマンド層で利用する。ハッシュ自体はサーバーへ送らず、同一内容の再送判定に使う |
| `src/App.tsx` | 常にモック用 `StoreProvider` を掛け、4タブ画面を表示する。認証ゲートはない | 認証状態に応じて、ログイン画面／初期化画面／認証済み画面だけをマウントする構成へ変更する |
| `src/store.tsx` | モックデータを `localStorage` の `recipe-lab-mock-db-v1` に保存し、全画面が同期的に利用する | 本番データとは分離する。E4の認証済み経路では読み書きしない。プロトタイプ確認用としてだけ残す |
| E1画面 | Home、Recipes、Cooking history、Settingsと各サブ画面がモックストア前提 | E4では認証シェル、実データHome、Settingsのアカウント／同期／ログアウトを接続する。全画面の本番接続はE5〜E9へ段階的に移す |
| Supabase DB | profiles／user_sync_stateはauthユーザー作成トリガーで初期化される。業務データはRLSとSECURITY DEFINER関数で保護される | E4ではDBマイグレーションを原則行わない。不足が見つかれば実装を止めて別途レビューを受ける |
| Supabaseプロジェクト | Tokyoプロジェクト、ref `wpwezlcdspmowfznlyvf`、URL `https://wpwezlcdspmowfznlyvf.supabase.co` | Auth設定とアプリ接続先はこのプロジェクトを対象とする |
| 公開URL | `https://lostman829-maker.github.io/recipe-lab/`、Viteのbaseは `/recipe-lab/` | Authリダイレクト先はこのURLを正とする |

### 0.1 E4で新規に作らないもの

- 独自認証サーバー、パスワード認証、独自トークン管理。
- 新しい同期プロトコル、同期キュー、競合解決UI。
- 新しいDBテーブル、RLSポリシー、サーバー側関数。
- React Router等のルーティングライブラリ。現行の画面状態遷移を維持し、ログインはシェル外の認証ゲートとして扱う。
- Service Workerによる認証情報やSupabase応答のキャッシュ。PWAキャッシュ対象は従来どおり静的アセットに限る。

---

## 1. E4の目的と範囲

### 1.1 目的

E4の目的は、次を一つの安全な導線として成立させることである。

1. 未認証ユーザーをログイン画面だけに止め、業務データやモックデータを表示しない。
2. Supabase Authのセッションを復元し、認証ユーザー本人の `profiles` を確認する。
3. E3の `SessionManager` と `openUserDb` を使い、そのユーザー専用のDexieだけを開く。
4. 分類マスタと `get_sync_changes` による初回同期を行い、Dexieから実データのHomeを表示する。
5. ログアウト、ユーザー切替、認証切れ、通信失敗時に、旧ユーザーの非同期結果・DB接続・画面状態が新しい状態へ混入しない。
6. 後続工程が使う読み取りリポジトリ、同期コントローラー、書き込みコマンド層の境界を固定し、E5〜E9で画面ごとに認証や同期を作り直さないようにする。

### 1.2 E4で実装する範囲

| 区分 | E4の範囲 |
|---|---|
| 認証 | マジックリンクログイン、ログアウト、セッション復元、トークン自動リフレッシュ、認証コールバック処理、認証エラー表示（Googleログインは含めない。第1.4節の後続工程で扱う） |
| 認証設定 | Supabase AuthのSite URL／Redirect URLs、Email Provider、新規登録の制限（第3.9節）、GitHub Pagesビルドへの公開設定値の注入方法 |
| 起動処理 | セッション復元、プロフィール取得、ユーザー別Dexie接続、マスタ取得、初回同期、Home表示までの状態機械 |
| 画面骨格 | 未認証時はログイン画面のみ、認証処理中は初期化画面、認証済み時はuidをキーにした4タブシェル |
| Home | Dexieの実データから「最近更新したレシピ」「お気に入り」「最近の調理記録」を表示する。E4では読み取り専用とし、詳細接続はE5／E8で行う |
| Settings | アカウント情報、認証状態、同期状態、手動同期、ログアウトを実接続する。表示名編集、削除済みレシピ復元、ローカルデータ削除の本番接続はE9で行う |
| 読み取り基盤 | Dexie行から画面用モデルへ変換するリポジトリと、世代ガード付き購読の仕組みを用意する |
| 同期基盤 | ログイン時、起動時、画面復帰時、オンライン復帰時、手動操作による同期起動を一元管理する |
| 書き込み基盤 | 作成系RPCと冪等性キーを使う共通コマンド層を設計し、テストユーザーで実接続を検証する。レシピ／記録フォームの本番接続はE6／E8で行う |
| テスト | 認証単体テスト、実Dexieテスト、認証付きライブ同期テスト、Pages／実機でのログイン確認 |

### 1.3 E4で実装しない範囲

| 対象 | 担当工程 | E4での扱い |
|---|---|---|
| レシピ一覧・詳細の本番検索、絞り込み、並び替え、詳細表示 | E5 | E4では実データ接続を行わない。モック画面は認証済み本番画面として表示しない |
| レシピ登録・編集フォームの本番保存 | E6 | E4では共通書き込み層と下書き境界だけを用意する |
| バージョン履歴、正式版切り替え | E7 | `set_current_version` の呼び出し方と世代ガードだけを共通方針として定義する |
| 調理記録の一覧・詳細・作成・編集 | E8 | Homeの最近の記録は読み取り専用表示に限る |
| Settingsの表示名編集、削除済みレシピ復元、ローカルデータ削除 | E9 | E4のSettingsには未接続項目を本番機能として表示しない |
| オフライン確定保存の後日同期 | P0-3 | P0-1のE4では行わない。オフライン時は下書き保持に限る |
| 競合検出・解決UI | P1 | revisionは維持するが、競合UIは作らない |
| 複合レシピ、AI手動連携、比較表示 | P1 | 対象外 |
| Googleログイン | E4後の後続工程 | E4では実装しない。設計上の置き場は第3.3節・第3.7節に残し、E4の完了条件には含めない（第1.4節） |
| Appleログイン | P2 | 対象外 |
| 調理モード、タイマー、写真 | P0-2／P0-3 | 対象外 |

### 1.4 E4の完了条件と後続工程

ユーザー承認（2026-12-08）により、E4の実装範囲はメールログイン（マジックリンク）とデータ基盤の接続とし、Googleログインは今回の実装範囲に含めない。したがって **E4の完了条件は次の1ゲートのみ** とする（v1.0 の E4a／E4b 分割は廃止し、旧 E4a の内容を E4 の範囲とする）。

#### E4: マジックリンクとデータ基盤の接続

- 未認証ではログイン画面だけが表示され、モックデータを含む業務画面が表示されない。
- マジックリンクでログインでき、再読み込み後もセッションが復元される。
- `profiles` 取得、ユーザー別Dexie接続、マスタ取得、初回同期を経て、実データHomeが表示される。
- ログアウトでDB接続が閉じ、画面状態が破棄され、ローカルDBと下書きは残る。
- ユーザーA／Bの実データが画面、Dexie、同期結果のいずれでも混ざらない。
- 新規登録が無効のままの状態で、初回アカウントが Dashboard の管理機能で作成されている（第3.9節）。
- 認証付きライブ同期テストのE4対象項目が成功する。

#### 後続工程: Googleログインの有効化（E4の範囲外）

- 開始条件: E4の認証基盤が安定していること、およびユーザーが Google Cloud の設定（第3.3節）を完了していること。
- Google CloudとSupabase AuthのGoogle Provider設定が完了している。
- Googleログインでセッションが発行され、E4と同じ初期化導線でHomeへ到達する。
- Googleログインのキャンセル／失敗時に、ログイン画面へ戻り、再試行できる。
- 第3.9節の新規登録制限と矛盾しないこと（登録を閉じた状態で、Google経由の新規ユーザーが作成されないことを確認する）。
- 同じメールアドレスでGoogleとメールログインを使った場合のuidの扱いを実測し、第3.3節の課題への対処を確定させる。

基本設計の認証開始セットは「Google＋マジックリンク」であるが、本工程分割はユーザーが承認した実施順序の変更であり、承認済み機能の削除・縮小ではない。Googleログインは後続工程で必ず追加する。

---

## 2. 全体構成と責務

### 2.1 構成

```text
main.tsx
  └─ App
      └─ AuthProvider / AuthOrchestrator
          ├─ 未認証: LoginPage
          ├─ 処理中: BootstrapScreen
          ├─ 認証エラー: LoginPage + エラー表示
          └─ 認証済み: UserDataProvider (key = uid)
              └─ AuthenticatedShell (key = uid)
                  ├─ Home (Dexie実データ、読み取り専用)
                  ├─ Recipes (E5接続までのプレースホルダ)
                  ├─ Cooking history (E8接続までのプレースホルダ)
                  └─ Settings (アカウント／同期／ログアウト)
```

E3のモック用 `StoreProvider` は、認証済み本番経路ではマウントしない。E1プロトタイプを残す場合も、明示的なプロトタイプモードに限定し、認証済み画面や実データと混在させない。

### 2.2 コンポーネントと責務

| 名称 | 主な責務 | 持ってよい状態 | 持ってはいけない状態 |
|---|---|---|---|
| Supabaseクライアント | URL／anonキーで `supabase-js` を生成し、Auth・PostgREST・RPCの入口になる | クライアント単体 | ユーザー固有データ、service_roleキー、管理用アクセストークン |
| AuthOrchestrator | Authセッションの監視、初期化状態機械、uid切替、プロフィール確認、データ接続の開始／終了 | 現在の認証状態、初期化世代、エラーの要約 | 画面固有のフォーム状態、業務データの複製 |
| SessionManager（E3既存） | uid、セッション世代、Dexie接続の所有者を管理する | 現在uid、世代、接続中DBのclose関数 | Supabaseセッションそのもの |
| UserDataContext | 現在ユーザーのDB、リポジトリ、下書き、同期状態、プロフィールを画面へ提供する | uidに紐付くDB参照、同期状態、プロフィール | 別ユーザーのDB参照、旧世代の非同期結果 |
| ReadRepository | Dexie行を画面用モデルへ変換し、検索・結合前の基礎読み取りを提供する | なし（DB参照は引数またはContext経由） | サーバーへの直接書き込み |
| SyncController | 同期の単一実行、起動契機の集約、状態通知、再試行方針 | 実行中フラグ、次回実行要求、最終結果 | 独自カーソル（カーソルはDexieが正） |
| WriteCommands | 作成系RPC、許可された直接更新、冪等性キー、保存後同期を一元化する | 書き込み試行のメタ情報 | 画面固有の入力状態そのもの |
| LoginPage | メール入力、マジックリンク送信、エラー／送信済み表示（Googleログイン開始は後続工程で追加） | 入力中メールアドレス、送信状態 | 認証済み業務データ |
| SettingsAccountPanel | アカウント、同期状態、手動同期、ログアウト | 表示用プロフィール、同期状態 | ローカルデータ削除等のE9未接続操作 |

### 2.3 単一所有者ルール

- Supabaseセッションの所有者はAuthOrchestratorだけとする。画面コンポーネントは `supabase.auth` を直接呼ばない。
- Dexie接続の所有者は `SessionManager` と現在のUserDataContextだけとする。画面は `RecipeDb` を直接生成しない。
- 同期の所有者はSyncControllerだけとする。画面は `SyncClient.syncCycle()` を直接並行実行しない。
- 書き込みの所有者はWriteCommandsだけとする。画面はRPC名、冪等性キー、保存後同期を個別に実装しない。
- Reactの画面状態は、必ず現在のuidとセッション世代に紐付ける。uidが変わる場合は画面ツリー全体を `key={uid}` で再マウントする。

### 2.4 提案ファイル構成

実装時は、既存構成を大きく変えず、次の追加・変更を基本とする。

| ファイル | 追加／変更 | 内容 |
|---|---|---|
| `src/data/supabase.ts` | 変更 | 認証オプションの固定、設定不足の検出、テスト用クライアント生成口 |
| `src/auth/authState.ts` | 追加 | 認証状態、初期化状態、エラー分類、表示文言への変換 |
| `src/auth/AuthProvider.tsx` | 追加 | Auth監視と初期化オーケストレーション |
| `src/auth/LoginPage.tsx` | 追加 | マジックリンクのログイン画面（Googleボタンは後続工程で追加） |
| `src/data/UserDataProvider.tsx` | 追加 | uid単位のDB、プロフィール、リポジトリ、同期状態の提供 |
| `src/data/repository.ts` | 追加 | Dexie行から画面用モデルへの変換と基礎クエリ |
| `src/data/syncController.ts` | 追加 | 同期の単一実行、契機集約、状態管理 |
| `src/data/writeCommands.ts` | 追加 | 作成系RPC、直接更新、冪等性、保存後同期の共通層 |
| `src/data/drafts.ts` | 変更 | 下書きへ任意の書き込み意図メタ情報を保持できるよう型を拡張する |
| `src/App.tsx` | 変更 | Authゲートとuid単位の画面再マウント |
| `src/pages/Home.tsx` | 変更または置換 | Dexie実データの読み取り専用Home |
| `src/pages/Settings.tsx` | 変更 | アカウント／同期／ログアウト部分を実接続し、E9項目と分離する |
| `src/index.css` | 変更 | ログイン、初期化、状態バナーのスタイル |
| `.github/workflows/deploy.yml` | 変更 | 公開ビルドへSupabase URL／anonキーを環境変数として渡し、不足時は失敗させる |
| `scripts/e4-*.ts` 等 | 追加 | 認証状態機械、実Dexie、ライブ接続の検証 |

新しいルーティングライブラリ、状態管理ライブラリ、Dexie用React Hooksライブラリは追加しない。Dexieの `liveQuery` を使う購読ラッパーは、プロジェクト内の小さなHookとして実装する。

---

## 3. Supabase Authによるログイン・ログアウト

## 3.1 接続先とリダイレクトURL

### 接続先

| 項目 | 値 |
|---|---|
| Supabaseプロジェクト | `wpwezlcdspmowfznlyvf` |
| Supabase URL | `https://wpwezlcdspmowfznlyvf.supabase.co` |
| アプリ公開URL | `https://lostman829-maker.github.io/recipe-lab/` |
| アプリのbase | `/recipe-lab/` |
| ローカル開発URL | `http://localhost:5173/recipe-lab/` |
| ローカルpreview URL | `http://localhost:4173/recipe-lab/` |

アプリがSupabaseへ渡す `redirectTo`／`emailRedirectTo` は、実行中originとViteの `BASE_URL` から組み立てる。コードへ環境ごとのURLを直書きしない。

```ts
const redirectTo = new URL(import.meta.env.BASE_URL, window.location.origin).toString()
```

これにより、本番では公開URL、ローカルではローカルURLへ戻る。末尾スラッシュを含める。

`signInWithOtp` へ渡す `emailRedirectTo` についても同じ組み立てとし、次を守る。

- `emailRedirectTo` にはアプリのルートURLのみを渡す。クエリ文字列は付けない。
- メールテンプレート側で `{{ .RedirectTo }}`（`emailRedirectTo` に渡した値）を使い、TokenHash と type を付加する（第3.6節）。

### Supabase Authへ登録するURL

| 設定 | 登録値 |
|---|---|
| Site URL | `https://lostman829-maker.github.io/recipe-lab/` |
| Redirect URL | `https://lostman829-maker.github.io/recipe-lab/` |
| Redirect URL | `http://localhost:5173/recipe-lab/` |
| Redirect URL | `http://127.0.0.1:5173/recipe-lab/` |
| Redirect URL | `http://localhost:4173/recipe-lab/` |
| Redirect URL | `http://127.0.0.1:4173/recipe-lab/` |

- 任意の外部URLへのオープンリダイレクトを避けるため、E4ではワイルドカードを使わず、実際に使うURLだけを登録する。
- LAN内IPアドレスで実機確認する場合は、そのURLを一時的に追加し、恒常的な許可リストへ残すかを実施時に判断する。
- GitHub PagesはSPA用のサーバー側リライトを持たないため、コールバック専用パスは作らず、アプリのルートへ戻す。現在のアプリはURLルーティングを使っていないため、この方式で問題ない。

## 3.2 Supabase Authの設定項目

E4実装前に、次の設定をSupabase DashboardまたはManagement APIで確認する。秘密値は設定画面へ直接入力し、チャット、GitHub、アプリの環境変数へ入れない。

| 区分 | 設定 | E4の方針 |
|---|---|---|
| General | Site URL | 公開URLを設定する |
| General | Redirect URLs | 3.1のURLだけを許可する |
| General | 新規登録の可否 | 閉じたまま運用する。初回アカウントは Dashboard の管理機能で作成し、新規登録を一時的にも有効化しない。手順は第3.9節 |
| Email Provider | 有効化 | 有効 |
| Email Provider | Magic Link | `signInWithOtp` で利用する。パスワードログイン画面は作らない |
| Email Provider | メールテンプレート | Magic Link テンプレートを TokenHash 方式（第3.6節）へ変更する。`{{ .ConfirmationURL }}` を使う既定テンプレートのままでは、TokenHash 方式のクライアント実装と一致しない。独自ドメイン／独自SMTPはE4の必須条件にしない |
| Email Provider | リンク有効期限、送信レート制限 | Supabase側の現在値を確認し、設定記録へ残す。アプリ側で独自に短縮・延長しない |
| メール送信 | SMTP | 標準SMTPの制約（Organization Team 宛先限定、プロジェクト全体で2通／時、SLAなし）を第13.4節に従って E4-0 で確認する |
| Google Provider | 有効化 | E4では無効のまま。後続工程で、Google CloudのClient ID／Secret設定後に有効化する（第3.3節） |
| Google Provider | Client ID／Secret | 後続工程でSupabase側へだけ登録する。アプリやGitHubへ入れない |
| Session | Refresh Token Rotation | Supabaseの標準動作を利用する。アプリで独自にローテーションしない |
| Session | セッションタイムアウト | E4では独自の無操作ログアウトを追加しない。Supabaseの現在設定を確認して記録する |
| CAPTCHA | 初期は導入しない | 公開ログイン画面の悪用が問題になった場合に別途検討する。承認済み機能として追加しない |
| Apple Provider | 無効のまま | P2で扱う |

### 設定確認の証跡

実装工程E4-0では、秘密値を除く設定値をチェックリスト化し、次を確認する。

- Site URLとRedirect URLsが3.1と一致する。
- Email Providerが有効である。
- Magic Link テンプレートが TokenHash 方式（第3.6節）へ変更されている。`{{ .ConfirmationURL }}` を使う既定テンプレートのままではないこと。
- Google Providerは、E4の期間中は無効である（後続工程で有効化する）。
- 新規登録は無効のまま（`disable_signup: true`）であり、初回アカウントは Dashboard の管理機能で作成されている（第3.9節）。
- anonキーでは業務データへアクセスできない。
- service_roleキーとSupabase管理用アクセストークンが、アプリのビルド成果物とGitHubのフロントエンド用変数に含まれていない。

## 3.3 Google OAuthのユーザー作業（後続工程）

本節は後続工程（Googleログインの有効化）のための設計であり、**E4では実施しない**。Googleログインには、ユーザーが所有するGoogle Cloudプロジェクトでの設定が必要である。

### 手順

1. Google Cloudでプロジェクトを作成または選択する。
2. OAuth同意画面を設定する。
   - User Typeは、個人利用でもGoogleアカウントでログインできるよう「外部」を基本とする。
   - アプリ名は「レシピ研究所」とする。
   - サポートメールと開発者連絡先はユーザーの管理するメールアドレスを使う。
   - 初期スコープはSupabase Authが要求する標準の本人確認範囲に限る。Google Drive等の追加権限は要求しない。
3. OAuthクライアントIDを作成する。
   - 種類: ウェブアプリケーション。
   - 承認済みJavaScript生成元: `https://wpwezlcdspmowfznlyvf.supabase.co`
   - 承認済みリダイレクトURI: `https://wpwezlcdspmowfznlyvf.supabase.co/auth/v1/callback`
4. 発行されたClient IDとClient Secretを、Supabase DashboardのGoogle Providerへユーザー自身が入力する。
5. Supabase側でGoogle Providerを有効化する。
6. アプリ側のGoogleログイン有効フラグを確認し、ログイン画面へGoogleボタンを表示する。

### 注意点

- Google側のリダイレクト先はGitHub Pagesではなく、Supabaseの `/auth/v1/callback` である。Supabaseが認証後、アプリへ登録済み `redirectTo` を使って戻す。
- Client Secretをシロへ渡す必要はない。ユーザーがSupabase Dashboardへ直接入力する方法を標準とする。
- Google Cloud側の設定が終わるまでは、Googleボタンを壊れた導線として表示しない。E4の期間中はマジックリンクだけを表示し、Googleは後続工程で設定完了後に有効化する。
- 同一メールアドレス問題については次項（第3.3.1節）に課題として明記する。

### 3.3.1 同じメールアドレスでGoogleとメールログインを使った場合の課題（後続工程）

- 同じメールアドレスでも、Googleログインとメールログイン（マジックリンク）で **異なるSupabase UIDになる可能性がある**。その場合、同一人物でも別アカウントとして扱われ、レシピや調理記録がログイン方法ごとに別々に見える。
- 本書のE4ではGoogleログインを実装しないため、この問題は直ちには発生しない。後続工程でGoogleログインを追加する際に、実測して扱いを確定させる。
- **メールアドレスが同じという理由だけで、アカウントを自動的に統合しない。** メールアドレスの一致は本人性の証明として不十分であり、自動統合は他人のデータへのアクセス経路になり得るためである。
- 将来アカウント連携を行う場合は、両アカウントへのログイン等による本人確認を伴う明示的な手順を、別途設計・承認してから実装する。P0-1の範囲ではアカウント統合機能を作らない。
- 後続工程までは、オーナーはメールログインを主たるログイン方法として使い続ける運用とする。

## 3.4 クライアント設定

`getSupabaseClient()` は、E4で次を明示する。

| オプション | 設定 | 理由 |
|---|---|---|
| `persistSession` | `true` | 再読み込み・再起動後にセッションを復元する |
| `autoRefreshToken` | `true` | アクセストークンの期限前に自動更新する |
| `detectSessionInUrl` | `false` | E4ではTokenHashコールバックをアプリ側で明示処理し、SDKの暗黙的URL検出との二重処理を避ける |
| `flowType` | `'pkce'` | 認証フローを明示する |
| `storage` | ブラウザの `localStorage` | Supabase Authの標準永続化先として使う |
| `storageKey` | `recipe-lab-auth-v1` | 他アプリと衝突しない専用キーにする。安易に変更すると既存セッションが読めなくなるため、変更は移行設計を伴う場合だけ行う |

補足:

- URLとanonキーが未設定の場合は、モック画面へフォールバックせず「アプリが設定されていません」という設定エラー画面を表示する。
- クライアントは原則シングルトンとする。ただしテストでは、モッククライアントや別設定を注入できる生成関数を用意し、グローバルなキャッシュへ依存しない。
- アクセストークン、リフレッシュトークン、PKCE verifier、TokenHashを、アプリ独自のlocalStorageキーやDexieへ複製しない。管理はsupabase-jsへ任せる。
- 認証情報をconsole、画面、分析イベント、例外監視、エラーメッセージへ出力しない。トークンや認証URL全体も同様である。
- 将来Google OAuthを追加する際は、OAuthの `code` をどこで `exchangeCodeForSession` するかを別途設計する。E4のTokenHash処理（第3.6節）をそのままOAuth callbackへ流用しない。

## 3.5 ログイン画面の構成

ログイン画面は、未認証時に表示される唯一の画面とする。業務タブ、モックデータ、サンプルレシピは表示しない。

### 構成要素

1. アプリ名「レシピ研究所」と短い説明。
2. Googleログインボタン。
   - E4では表示しない（Googleログインは後続工程）。
   - 後続工程でGoogle Providerを有効化した後に、公式の視認性を損なわない通常ボタンとして追加する。
3. メールアドレス入力欄。
   - `type=email`、`autocomplete=email`、`inputMode=email` を使う。
   - 空欄、メール形式として明らかに不正な入力は送信前に案内する。最終判定はSupabase側の結果に従う。
4. 「ログインリンクを送る」ボタン。
5. 送信済み状態。
   - 入力したメールアドレス宛にリンクを送ったことを表示する。
   - 「メール内のリンクを、この端末・同じブラウザ（またはホーム画面アプリ）で開いてください」と案内する。
   - TokenHash方式（第3.6節）では、リンクを開いた文脈にPKCE verifierがなくても認証自体は成立するが、セッションは開いた文脈のストレージに保存される。そのため、実際に利用する文脈で開くよう案内する。文脈とセッション保存先の実機確認は第14.3節 #1 のとおりE4-8で行う。
   - 再送ボタンを置くが、Supabaseのレート制限エラー時は再送可能になるまで無理に繰り返さない。
6. エラー表示領域。
   - `aria-live` で状態変化を通知する。
   - エラーコードやSupabaseの生の応答をそのまま表示せず、利用者向け文言へ変換する。
7. 現在利用できない認証方法や設定不備がある場合の案内。
   - 例: E4ではGoogleボタンを表示しない。設定エラー時はログイン操作を受け付けない。

### ログイン画面で表示しないもの

- パスワード入力欄。
- 新規登録専用フォーム。マジックリンクはログインと初回登録を同じ導線で扱うが、新規登録可否はサーバー側ポリシーで制御する。
- サンプルデータ、モックHome、業務タブ。
- service_roleや管理用キーに関する入力欄。

## 3.6 マジックリンクのフロー

E4のマジックリンクは、PKCE方式のもとで **TokenHash＋`verifyOtp`** によりセッションを確立する。`detectSessionInUrl` は `false` とし（第3.4節）、URL内の認証情報の処理はアプリ側で明示的に行う。SDKの自動処理には依存しない。

```text
LoginPage
  -> supabase.auth.signInWithOtp({ email, options: { emailRedirectTo, shouldCreateUser: false } })
  -> Supabaseがメールを送信（TokenHash方式のテンプレート。第3.6.1節）
  -> ユーザーがリンクを開く
  -> アプリのルートへ戻る（?token_hash=...&type=email）
  -> アプリが completeMagicLinkCallback() で token_hash を検出し、URLから除去してから verifyOtp で検証する
  -> callback完了後、AuthOrchestratorがAuthイベント購読を開始し、getSession()でセッションを確定する
  -> 初期化シーケンス（第4章）
  -> Home
```

### 3.6.1 Magic Linkメールテンプレート（TokenHash方式）

Supabase DashboardのAuthentication → Email Templates → Magic Linkを次の内容へ変更する（E4-0で実施する）。

```html
<h2>レシピ研究所へのログイン</h2>
<p>以下のリンクを開いてログインしてください。このリンクは一度だけ使用できます。</p>
<p><a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=email">ログインする</a></p>
```

設計上の規則:

1. `{{ .RedirectTo }}` は `signInWithOtp` の `emailRedirectTo` に渡した値である。第3.1節の許可済みアプリルートURL以外を渡さない。
2. `{{ .TokenHash }}` を使う。既定の `{{ .ConfirmationURL }}` は使わない。
3. `type=email` を使い、クライアント側も `verifyOtp({ token_hash, type: 'email' })` で検証する。
4. Supabase公式のPKCEマジックリンク例に合わせ、`type=magiclink` へ独断で変更しない。
5. GitHub Pagesで存在しない `/auth/confirm` 等のサブパスは使わない。リンク先は必ずアプリのルートURLとする。
6. 変更対象はMagic Linkテンプレートのみ。招待、確認、パスワードリセット等の他テンプレートを一括変更しない。

確認事項（未確認の扱い）:

- 現在のプロジェクトのメールテンプレートは既定（`{{ .ConfirmationURL }}` 方式）のままであることを、2026-12-09にManagement APIの読み取りで確認済みである。本節の内容への変更はE4-0で実施し、変更後に実際のメール送信でリンクが成立することを確認する。本書の作成時点では、テンプレート変更もメール送信も実施していない。
- `{{ .RedirectTo }}` は、Supabase公式ドキュメント（Email templates）で案内されるテンプレート変数であり、`signInWithOtp` の `emailRedirectTo` の値が入る。公式例は `{{ .SiteURL }}/auth/confirm?token_hash=...` の形式だが、本アプリは静的ホスティングでサブパスが使えないため、ルートURL＋クエリに読み替えた形である。

### 3.6.2 ログイン要求

```ts
await supabase.auth.signInWithOtp({
  email,
  options: {
    emailRedirectTo: new URL(
      import.meta.env.BASE_URL,
      window.location.origin,
    ).toString(),
    shouldCreateUser: false,
  },
})
```

設計上の扱い:

- `shouldCreateUser` は **常に `false`** とする。単一の定数で管理し、画面ごとに異なる値を渡さない。初回アカウントも含め、ユーザーはすべて Supabase Dashboard の管理機能で作成する（第3.9節）ため、アプリ経由でユーザーを作成する場面は存在しない。一時的に `true` へ切り替える運用も行わない。恒常的な制限はサーバー側設定（新規登録の無効化、第3.9節）で担保し、クライアント側の `false` は多重防御として扱う。
- `emailRedirectTo` はアプリルートURLのみで、クエリ文字列を含めない（第3.1節）。
- 送信成功時は、対象メールアドレスが実在するかどうかの情報（登録有無）を追加表示しない。
- レート制限、宛先未許可、メール送信失敗、無効なメールアドレスは、再試行可否を分けて表示する。無限再送はしない。

### 3.6.3 コールバック処理

アプリ起動時、通常の `getSession()` によるセッション復元、Authイベント購読、ユーザー別Dexie接続より先に、`completeMagicLinkCallback()` を一度だけ実行する。

処理順序:

1. `window.location.search` から `token_hash` と `type` を取得する。あわせて、第3.6.4節の規則でQuery・Fragmentの未対応パラメータを検出する。
2. `type` は `email` のみ受け入れる。欠落、不正値、重複パラメータがある場合は認証しない。
3. 必要な値をメモリ上へ退避した直後、`history.replaceState` で認証パラメータをURLから除去する。除去の対象と範囲は第3.6.4節のとおり（Queryの `token_hash` と `type`、および未対応パラメータ）。その他のクエリ、pathname、hash、`/recipe-lab/` のbaseパスは保持する。URLの更新は、除去対象をすべて反映した1回の `history.replaceState` で行う。
4. `supabase.auth.verifyOtp({ token_hash, type: 'email' })` を一度だけ呼ぶ。
5. 成功時は返却セッションを独自保存せず、Supabase Authの永続化に任せる。
6. callback完了後、AuthOrchestratorの通常初期化へ一度だけ合流する（第4.4節）。
7. 失敗時はログイン画面へ戻し、「リンクが無効か期限切れです。ログインリンクを再送してください」と案内する。TokenHashやSupabaseの生エラーは表示しない。
8. `token_hash` がない通常起動ではcallback処理をスキップし、既存セッション復元へ進む。ただし未対応パラメータの検出・除去（第3.6.4節）は通常起動でも行う。

擬似コード（Query側の `token_hash`／`type` の処理を示す。未対応パラメータの検出・除去は第3.6.4節の規則に従い、同じ1回のURL更新に含める）:

```ts
async function completeMagicLinkCallback() {
  const url = new URL(window.location.href)
  const hashes = url.searchParams.getAll('token_hash')
  const types = url.searchParams.getAll('type')

  if (hashes.length === 0 && types.length === 0) {
    return { kind: 'none' as const }
  }

  const tokenHash = hashes.length === 1 ? hashes[0] : null
  const type = types.length === 1 ? types[0] : null

  // 認証情報を先にURLから除去し、pathname/base pathは維持する
  url.searchParams.delete('token_hash')
  url.searchParams.delete('type')
  window.history.replaceState(
    window.history.state,
    '',
    url.pathname + url.search + url.hash,
  )

  if (!tokenHash || type !== 'email') {
    return { kind: 'invalid' as const }
  }

  const { data, error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type: 'email',
  })

  if (error || !data.session) {
    return { kind: 'error' as const }
  }

  return { kind: 'verified' as const }
}
```

処理順序に関する規則:

- callback処理が完了するまでは、通常のAuthイベント購読、`getSession()` による通常セッション復元、AuthOrchestratorのbootstrapを開始しない。callback処理中にAuthイベント購読を先行開始する実装は禁止する。
- callback完了後、AuthOrchestratorがAuthイベント購読を開始し、その後に `getSession()` で現在のセッションを確認する。`verifyOtp` が発火させたAuthイベントを購読前に取り逃しても、Supabase Authが永続化したセッションを `getSession()` で取得できるため、Authイベントの受信をセッション確立の唯一の根拠にしない。
- callback処理と通常初期化の双方からbootstrapを開始してはならない。bootstrapの唯一の責任者はAuthOrchestratorとする。実装では初期化Promise／in-flight管理により二重実行を防ぐ。
- TokenHashがある場合、`verifyOtp` 完了前に `getSession()` の結果だけで未認証画面へ確定してはならない。Authイベントとcallback結果が同時にセッションを検知しても、uid／初期化世代単位のin-flight管理によりbootstrapは一度だけ実行する。
- ログイン成功後は常にHomeを初期表示とする。ログイン前に見ていたタブへの復帰はE4では行わない。これは現行アプリにURLルーティングがなく、認証前に業務画面をマウントしないためである。

### 3.6.4 未対応の認証パラメータとQuery・Fragmentの解析規則

E4で受け付ける認証callbackは、Magic Linkの `token_hash` と `type=email` のみとする。次のパラメータは、E4では未対応の認証callbackパラメータとして扱う。

- Query: `access_token`、`refresh_token`、`code`
- URL fragment（hash）: `access_token`、`refresh_token`、`code`

これらがURLに含まれている場合:

1. 該当する認証パラメータを、値をログ・画面・分析・永続ストレージへ出すことなく、できるだけ早くURLから除去する。
2. 同じURLにMagic Link用の `token_hash`／`type` が同時に存在していても、未対応パラメータが含まれるcallbackは不正として扱い、`verifyOtp` を呼ばない。
3. 未対応パラメータを使った認証・セッション交換を行わない。`exchangeCodeForSession` やImplicit Flowのトークン取り込みも実装しない。
4. 既存のSupabaseセッションがある場合は、通常起動と同じ `getSession()` によるセッション復元を許可する。ただし、未対応callbackパラメータを認証成功の根拠にしてはならない。既存セッションがない場合はログイン画面へ戻し、E4で利用可能なMagic Linkの再送を案内する。
5. URLからの除去後も、無関係なアプリ用クエリ、通常のアプリ用hash、pathname、GitHub Pagesの `/recipe-lab/` base pathは保持する。

`code` 等の予約済み認証パラメータは、アプリ独自の一般クエリとして扱わない。将来Google OAuth等を追加する場合は、別途callback仕様を設計し、ユーザー承認を得る。

QueryとFragmentの解析は次に従う。

- QueryとFragmentを区別して解析する。Queryは `URL.searchParams` を使って処理する。
- Fragmentは `URL.hash` 全体をそのまま `URLSearchParams` へ渡してはならない。先頭の `#` を除いた文字列を、次の規則に従って `&` 区切りのセグメントとして解析する。
- Fragmentは通常の画面内アンカーやルーター用パスとして使われる可能性があるため、認証パラメータを含まない通常hashを無条件に削除してはならない。

Fragment内の認証パラメータの判定:

- Fragmentの先頭 `#` を除いた文字列について、`&` 区切りの各segmentを確認する。各segmentの最初の `=` より前をパラメータ名として扱い、パラメータ名をURLデコードした後の名前が `access_token`、`refresh_token`、`code` のいずれかと完全一致する場合、未対応認証パラメータとして検出する。
- パラメータ名の大文字・小文字は区別する。
- 値は読み取ってログ・画面・分析・永続ストレージへ出さない。値の内容を認証判断に使用しない。
- Fragmentが `#/recipes` 等の通常ルーターパスで、上記のパラメータsegmentを含まない場合は変更せず保持する。通常の `#/recipes` のようなルーティングを壊さないことを重視する。

除去方法と保持規則:

1. 該当する認証パラメータsegmentのみをfragmentから除去する。
2. fragment内のその他のsegmentは、順序と文字列表現を可能な限り維持して残す。
3. 除去後にsegmentが残らない場合はfragment自体を空にする。
4. Query側の認証パラメータ（`token_hash`、`type`、未対応パラメータ）の除去と合わせ、1回の `history.replaceState` でURLを更新する。
5. pathname、GitHub Pagesの `/recipe-lab/` base path、無関係なquery、通常のfragmentを保持する。
6. 認証パラメータの重複があっても、該当するsegmentをすべて除去する。
7. パラメータ名のURLデコードに失敗したsegmentは、認証パラメータと安全に判定できないため、安全側に倒してそのsegmentをfragmentから除去する。生のsegmentや値はログへ出さない。

Magic Linkとの同時存在:

- Queryまたはfragmentに未対応認証パラメータが1つでも存在する場合、同じURLに `token_hash`／`type` が存在していてもcallback全体を不正として扱う。
- `verifyOtp` は呼ばない。
- Queryとfragment双方の未対応認証パラメータを除去してから、既存セッションの通常復元またはログイン画面への遷移を行う。
- 未対応パラメータを使ったセッション交換・Auth SDKへの取り込みを行わない。

### 3.6.5 失敗時の状態

| 状況 | 動作 |
|---|---|
| TokenHashなし | 通常のセッション復元 |
| TokenHash正常・verifyOtp成功 | 通常の認証済み初期化へ合流 |
| TokenHash欠落・重複・type不正 | verifyOtpを呼ばずログイン画面へ |
| 使用済み・期限切れ | ログイン画面へ戻し再送案内 |
| 通信失敗 | 認証失敗と通信失敗を区別して案内。TokenHashはURLから除去済みのため、再送を案内 |
| Authイベント重複 | bootstrapを重複実行しない |
| TokenHash検証中にページが再読み込みされた | URLからTokenHashは既に除去されているため、古いTokenHashを再使用しない。起動後に `getSession()` でセッションを確認し、セッションがなければログイン画面へ戻してリンク再送を案内する。セッションが既に永続化されていれば通常初期化へ進む |
| 未対応パラメータが存在する | 第3.6.4節のとおり除去し、`verifyOtp` を呼ばない。既存セッションがあれば通常復元を許可し、なければログイン画面へ戻してMagic Linkの再送を案内する |

callback中の再読み込みに関する追加規則:

- TokenHashをlocalStorage、Dexie、URL以外の永続領域へ複製しない。
- ページ再読み込み後に、古いTokenHashを推測・復元して `verifyOtp` を再実行しない。
- `verifyOtp` 成功後にセッションが永続化される前にページが終了した場合は、リンク再送で復旧する。自動的な二重検証で復旧させない。
- 再読み込みによって認証状態が確定できない場合も、Dexieを開いたり認証済み画面を表示したりしない。

### 3.6.6 セキュリティとブラウザ文脈

- TokenHashは一回限りの認証秘密情報として扱う。URLから速やかに除去し、console、分析、例外監視、画面へ出さない。
- 認証前に外部解析スクリプトや第三者スクリプトを読み込まない。認証処理以外の通信を増やさない。
- `verifyOtp` はTokenHashをSupabase AuthへPOSTしてセッションを受け取る方式であり、メールリンクを開いたブラウザ文脈にPKCE verifierが存在することを要求しない。ただしiPhone Safari／ホーム画面アプリの起動文脈とセッション保存先は実機テストで確認する（第12.8節、第14.3節 #1）。
- メールセキュリティ製品のリンク事前スキャンがTokenHashを先に消費する可能性がある。発生時はリンク再送で復旧できることを確認する。OTPコード入力方式への切替は別途設計・ユーザー承認を要し、今回の実装へ追加しない。

## 3.7 Googleログインのフロー（後続工程）

本節は後続工程の設計であり、E4では実装しない。

```text
LoginPage
  -> supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } })
  -> Googleの同意画面
  -> Supabase /auth/v1/callback
  -> アプリのルートへ戻る
  -> supabase-jsがセッションを確立
  -> 初期化シーケンス（第4章）
  -> Home
```

設計上の扱い:

- 追加スコープは要求しない。
- Google側でキャンセルされた場合は、セッションを作らずログイン画面へ戻す。
- 現在のページで `signInWithOAuth` のPromise完了を待って画面遷移を組み立てない。ブラウザ遷移後のAuthイベントとセッション復元を正とする。
- Google Providerが無効な状態ではボタンを表示しないため、ユーザーが必ず失敗する操作を押すことはない。

## 3.8 ログアウトのフロー

ユーザー承認済み方針（1-4）として、ログアウトの対象は **現在使用している端末のみ** とする。他端末のログイン状態には影響させない。レシピ、調理記録、下書き、同期カーソルなどのローカルデータは削除しない。ログアウト後は、認証が必要な画面・操作を利用できない状態にする。

ログアウトは、ネットワーク成否に依存せず、この端末の画面とローカル接続を先に閉じる。

### 順序

1. AuthOrchestratorの状態を `signingOut` にし、新規同期・新規書き込みの受付を止める。
2. 現在のuidと世代を固定し、SyncControllerへ停止を指示する。実行中RPCの応答が返っても、世代変更後にDexieへ適用されないことはE3の `SyncClient` が保証する。
3. フォーム等の画面側が下書きを保存する必要がある場合は、切替前に用意された `beforeTeardown` フックでDexieへ保存する。E4時点では対象画面を接続しないため、フックの契約だけを定義する。
4. `SessionManager.logout()` を呼ぶ。
   - uidを `null` にする。
   - セッション世代を進める。
   - 登録済みDexie接続を閉じてから参照を破棄する。
5. Reactの認証済みツリーをアンマウントし、プロフィール、リポジトリ、同期状態、下書き参照を含むメモリ状態を破棄する。
6. `supabase.auth.signOut({ scope: 'local' })` を呼び、この端末に保存されたSupabaseセッションを削除する。
7. ログイン画面へ戻す。

### ログアウトで削除しないもの

- ユーザー別Dexie DB。
- Dexie内の業務データ、同期カーソル、下書き、削除監査ログ。
- Supabase上の業務データ。
- 他端末のセッション。

### `scope: 'local'` を採用する理由

- この端末からのログアウトを、オフライン時でもUI上完結できる。
- 全端末ログアウトはP0-1の承認済み操作に含まれていない。
- もし将来「全端末からログアウト」を追加する場合は、ネットワーク必須の別操作としてE9以降で設計する。

`signOut` がエラーを返した場合でも、ローカル画面はログイン状態へ戻さない。エラーは診断用に要約して記録し、次回起動時にセッションが不整合に残っていないかをテストで確認する。ローカルDBは削除しない。

## 3.9 新規登録の制限と初回アカウント作成手順

ユーザー承認済み方針（1-2）として、初期アカウントの作成後は新規登録を閉じる。公開状態のまま、誰でもアカウントを作成できる状態にしない。

v1.2 では作成方式を見直した。v1.1 の「新規登録を一時的に有効化し、アプリ側の `shouldCreateUser` も一時的に `true` にする」方式は **採用しない**。アプリは公開 GitHub Pages で運用するため、一時開放の間は第三者も新規登録できる状態になり得て、ユーザーの意図（公開状態のまま誰でも登録できる状態にしない）に反するためである。

新方式の原則は次のとおりである。

- 初回アカウントを含め、ユーザーはすべて **Supabase Dashboard の管理機能（Authentication → Users → Add user）** で作成する。
- アプリ側は最初から **`shouldCreateUser: false`** とし、一時的にも `true` へ切り替えない。
- Supabase 側の新規登録（サインアップ）は **無効のまま** とし、一時的にも有効化しない。
- 作成したアカウントで、マジックリンクログイン（`shouldCreateUser: false`）が成立することを確認する。

### 3.9.1 成立確認の結果（2026-12-09、読み取り確認のみ）

本方式が現在の Supabase 設定で成立するか、東京プロジェクト（ref `wpwezlcdspmowfznlyvf`）の実環境で次を確認した。設定変更や実アカウント作成は行っていない。

| 確認項目 | 結果 |
|---|---|
| auth ユーザー作成トリガーの存在 | 存在する。`trg_on_auth_user_created`（AFTER INSERT ON `auth.users` → `fn_handle_new_user()`）。関数本体は `profiles (id)` と `user_sync_state (owner_id, current_revision = 0)` を `ON CONFLICT DO NOTHING` で挿入する |
| トリガーが SQL 経由の作成でも発火した実績 | ある。E2 で SQL 経由で作成したテストユーザー2名について、DB の現状で両名とも `profiles` 行と `user_sync_state` 行が存在し、メール確認済みであることを確認した（auth.users 2件／profiles 2件／user_sync_state 2件、欠落0件）。トリガーは auth.users への INSERT で発火するため、Dashboard の Add user（Admin API 経由の作成）でも同一に初期化される |
| 現在の新規登録（サインアップ）の有効／無効 | **現在は有効**（Management API の Auth 設定で `disable_signup: false` を確認）。E4-0 で無効化する必要がある |
| Email Provider／マジックリンクの有効性 | 有効（`external_email_enabled: true`、マジックリンク無効化なし）。Google Provider は無効（設計どおり） |
| Site URL／Redirect URLs の現状 | Site URL はデフォルト値（`http://localhost:3000`）のまま、Redirect URLs の許可リストは未登録。第3.1節の値を E4-0 で設定する必要がある |
| Dashboard 作成ユーザーへの `shouldCreateUser: false` のマジックリンク | 成立する（Supabase の仕様）。サインアップ無効化（`disable_signup`）は新規ユーザー作成経路だけを止め、既存ユーザーのサインインと管理者によるユーザー作成（Dashboard の Add user／Admin API）には影響しない。`signInWithOtp` の `shouldCreateUser: false` は、既存ユーザーには通常どおりマジックリンクを送信し、未登録アドレスにはユーザーを作成せずエラー（`otp_disabled`）を返す |

確認できなかったこと・残る注意:

- Dashboard の Add user 操作そのものは、実アカウント作成を伴うため本確認では実行していない。実際の作成は第3.9.2節の手順として E4-0 で実施し、手順5〜7で検証する。
- Dashboard の Add user では、作成時に「Auto Confirm User」を有効にすること（メール確認済みとして作成する）。無効のまま作成すると未確認ユーザーとなり、マジックリンクでの初回ログイン導線が変わるため、手順に明記した。

### 3.9.2 初回アカウント作成の手順（E4-0 で実施）

実施者はユーザー（オーナー）本人とし、シロが手順案内と結果確認を行う。Supabase 側の新規登録は、この手順の前後を通じて有効化しない。

1. **事前設定（E4-0）**：第3.1節の Site URL と Redirect URLs を Supabase Auth へ登録する。
2. **新規登録の無効化**：Supabase Dashboard の Authentication 設定で、新規登録（サインアップ）を無効化する（`disable_signup: true`）。Management API で設定する場合も同じ設定項目を対象とし、秘密値をアプリや文書へ記録しない。
3. **オーナーユーザーの作成**：Dashboard の Authentication → Users → Add user で、オーナーのメールアドレスを指定してユーザーを作成する。「Auto Confirm User」を有効にし、メール確認済みとして作成する。パスワードはマジックリンク運用のため必須ではないが、Add user の入力要件に従う（設定した値は文書へ記録しない）。
4. **トリガー初期化の確認**：作成直後に、`profiles` 行と `user_sync_state` 行がそのユーザーの ID で作られていることを確認する（Dashboard の Table Editor または SQL で確認）。行が作られていない場合は E4 の前提が崩れるため、作業を止めて報告する。
5. **マジックリンクログインの確認**：アプリ（または同等のクライアント）から、そのメールアドレスへ `shouldCreateUser: false` でマジックリンクを要求し、届いたリンクでログインが成立することを確認する。
6. **初期化導線の確認**：ログイン後、第4.4節の初期化シーケンスが完了して Home が表示されることを確認する。
7. **閉鎖状態の検証**：次を確認し、結果を E4-0 のチェックリストへ記録する。
   - 未登録のメールアドレスでマジックリンクを要求しても、新規ユーザーが作成されず、ログインできないこと（`otp_disabled` 等のエラーになること）。
   - 既存ユーザー（オーナーおよびテストユーザー）は引き続きマジックリンクでログインできること。
   - Dashboard のユーザー一覧に想定外のユーザーが増えていないこと。
   - アプリ側の `shouldCreateUser` が `false` のままであること。

補足:

- E2 の動作テストで作成したテストユーザーA／Bは既存ユーザーであり、閉鎖の影響を受けない（ログインは継続できる）。
- 閉鎖後に追加のテストユーザーが必要になった場合も、Dashboard の管理機能で作成する。新規登録を再開放して作成する運用は行わない。

### 3.9.3 代替案とリスク（本方式が成立しない場合）

本方式は第3.9.1節のとおり成立する見込みだが、実施時に想定外が判明した場合の扱いを定める。

| 想定外 | 代替案 | リスク・注意 |
|---|---|---|
| Dashboard の Add user で作成したユーザーにトリガー初期化が行われない | 作業を止めて報告する。原因を確認し、`profiles`／`user_sync_state` の初期化を管理者 SQL で補う方法を別途設計・承認してから実施する | クライアントから `profiles` を INSERT する迂回はしない（RLS 上も権限がない）。前提（E2 の DB 設計）が崩れる事象として扱う |
| Dashboard 作成ユーザーでマジックリンクが成立しない | メール確認状態（Auto Confirm の有無）と Redirect URLs の登録を再確認する。それでも成立しない場合は、招待（Invite user）経由の作成を代替案として別途検討する | 招待リンクはマジックリンクと導線が異なるため、ログイン画面の案内文言に影響し得る。方式を無断で切り替えない |
| 新規登録を一時開放する旧方式（v1.1）へのフォールバック | **行わない** | 一時開放中は公開 URL から第三者が登録できる状態になり、ユーザーの意図に反する。必要になった場合は、先にユーザーへ報告し、開放時間の最小化と監視を含む別案を承認してから実施する |

### 3.9.4 将来のGoogleログイン追加時との整合

- Supabaseの新規登録の無効化は、メール経由だけでなくOAuth経由の新規ユーザー作成にも適用される前提とする。後続工程でGoogle Providerを有効化する際は、登録を閉じた状態のまま、未登録のGoogleアカウントで新規ユーザーが作成されないことを必ず実測する。
- もしOAuth経由では制限が効かない等の差異が実測された場合は、Googleログインを有効化する前に、対処を別途設計・承認する。制限と矛盾する状態でGoogleログインを公開しない。
- 後続工程でオーナーの Google ログインを有効にする場合も、ユーザーの新規作成は Dashboard 等の管理経路に限定し、登録を開放しない。

---

## 4. セッション永続化と再ログイン時の復元

## 4.1 永続化されるもの・されないもの

| 対象 | 保存先 | 復元方法 |
|---|---|---|
| Supabaseセッション | supabase-jsが管理するlocalStorage | `getSession()` と `onAuthStateChange` |
| アクセストークン／リフレッシュトークン | supabase-js管理領域 | アプリは直接読み書きしない |
| PKCE用一時情報 | supabase-js管理領域 | supabase-jsが管理する。E4のマジックリンク認証（TokenHash方式、第3.6節）では使用しない。将来のOAuth（後続工程）で使用する |
| 業務データ | ユーザー別Dexie | 現在uidのDBだけを開く |
| 同期カーソル | Dexie `sync_meta` | SyncClientが読み取る |
| 下書き | Dexie `drafts` | 対象フォームを再開したときだけ復元する |
| プロフィール | Supabase `profiles` が正。メモリ内にも保持 | 起動ごとにサーバーから取得する。Dexieへ複製しない |
| 分類マスタ | Dexieのマスタテーブル | 起動時にサーバー取得を試み、失敗時は既存ローカル値を使う |
| 画面遷移履歴 | メモリのみ | 再ログイン後はHomeから開始する |

## 4.2 トークンリフレッシュ

- `autoRefreshToken: true` を使い、更新処理をアプリで独自実装しない。
- `TOKEN_REFRESHED` イベントでは、uidが同じならDB接続、初期化、同期をやり直さない。新しいアクセストークンは、以降のSupabaseクライアント呼び出しが自動的に使う。
- `USER_UPDATED` でもuidが同じなら、プロフィール表示だけを必要に応じて再取得し、DBや画面ツリーは再構築しない。
- リフレッシュ失敗時は、エラーの種類で分岐する。
  - 一時的な通信失敗: 現在の認証済み画面がある場合はローカル読み取りを維持し、「認証確認待ち」として書き込みと同期を止める。オンライン復帰時に再確認する。
  - リフレッシュトークン無効、セッション欠落等の恒常的失敗: ローカル teardown を行い、ログイン画面へ戻す。下書きとDexieは残す。
- アクセストークンの期限切れだけで即座にDexieを閉じない。サーバーアクセスの可否と、ローカル表示の可否を分けて扱う。

## 4.3 初期化状態機械

AuthOrchestratorは、少なくとも次の状態を持つ。

| 状態 | 意味 | 画面 |
|---|---|---|
| `booting` | `getSession()` 等で初回確認中 | 初期化画面 |
| `configError` | URL／anonキー不足など、起動不能 | 設定エラー画面 |
| `signedOut` | 有効なセッションなし | ログイン画面 |
| `authenticating` | マジックリンク送信済み、またはOAuth遷移中 | ログイン画面の状態表示 |
| `restoringSession` | セッションはあるが、プロフィール確認中 | 初期化画面 |
| `openingDatabase` | uid確定後、Dexie接続中 | 初期化画面。既存ローカルデータがある場合は読み取り準備完了後に先行表示可 |
| `initialSyncing` | マスタ取得または初回同期中 | Homeの骨格＋同期中表示 |
| `ready` | 初期化完了 | 認証済み画面 |
| `readyStale` | ローカルデータは表示できるが、同期または認証再確認が未完了 | 認証済み画面＋状態バナー |
| `sessionUnverified` | 通信失敗で認証状態を確定できない | 状況に応じてログイン画面、または既存画面の読み取り専用 |
| `signingOut` | ログアウト処理中 | 操作不可の短い遷移状態 |
| `bootstrapError` | プロフィール、DB、マスタ等で再試行可能な初期化失敗 | エラーと再試行ボタン |
| `fatalDataError` | Dexie破損、スキーマ不整合など自動継続できない失敗 | データを消さず、復旧案内を表示 |

## 4.4 統一初期化シーケンス（正規シーケンス）

初回ログイン、再ログイン（セッション復元を含む）、ユーザー切替は、すべて次の単一のシーケンスを通る。場面ごとに順序を変えない。v1.0では本節（profiles取得の後に `switchUser`）と第8.3節（`switchUser` の後に profiles取得）で順序が異なっていたため、本書で「セッションの無効化を先行させる」順序へ統一した。

### 起動時の順序（認証callbackの先行処理を含む）

アプリ起動時は、本節の正規初期化シーケンスへ入る前に、Magic Link callbackの有無で次の順序を通る。

**A. Magic Link callbackがある場合**

1. Supabaseクライアントを生成する。
2. URLから `token_hash` と `type` を確認する（あわせて第3.6.4節の未対応パラメータを検出する）。
3. 該当パラメータをURLから除去する。
4. `verifyOtp({ token_hash, type: 'email' })` の完了を待つ（第3.6.3節）。
5. AuthOrchestratorが `onAuthStateChange` の購読を開始する。
6. 購読開始後に `getSession()` を実行する。
7. `getSession()` で確定したセッション・uidを使い、本節の正規初期化シーケンスへ進む。

**B. Magic Link callbackがない通常起動の場合**

1. Supabaseクライアントを生成する。
2. AuthOrchestratorが `onAuthStateChange` の購読を開始する。
3. 購読開始後に `getSession()` を実行する。
4. `getSession()` で確定したセッション・uidを使い、本節の正規初期化シーケンスへ進む。

共通規則:

- `onAuthStateChange` の購読開始と `getSession()` を並行開始しない。必ず購読開始を先に完了させ、その後に `getSession()` を呼ぶ。
- 購読開始後、`INITIAL_SESSION` イベントと `getSession()` の結果が競合・重複することは許容する。uid／初期化世代単位のin-flight管理により、bootstrapは一度だけ実行する。
- Authイベントのコールバック内から別のSupabase呼び出しを直接開始しない。イベント情報をAuthOrchestratorのキュー等へ渡して処理する。
- callbackがある場合は、`verifyOtp` 完了前にAuthイベント購読、`getSession()`、bootstrapを開始しない（第3.6.3節）。
- 本節の正規初期化シーケンスの手順2以降（受付停止・世代無効化、`switchUser`、旧状態破棄、profiles取得、Dexie接続、マスタ取得、初回同期、ready化）は変更しない。
- 第4.6節のAuthイベント別処理と、同節の「`getSession()`／現在uid／世代で最終状態を確定する」方針は維持する。

```text
1. Supabaseセッションの確定とuid確定
2. 受付停止と世代の無効化（Auth初期化世代を進め、同期・書き込みの新規受付を止める）
3. SessionManager.switchUser(newUid)
   （uidと世代を同期的に切り替え、旧ユーザーのDB接続を閉じる）
4. 旧ユーザーの画面・メモリ状態の破棄
   （認証済みツリーのアンマウント、プロフィール等のメモリ状態の破棄。Dexieの内容は削除しない）
5. profiles取得（新ユーザーのJWTで取得し、idがnewUidと一致することを確認。第4.4.1節の再試行仕様に従う）
6. openUserDb(session, newUid) で新ユーザーのDexie接続
7. 分類マスタ取得とDexie反映
8. 初回同期
9. 認証済み画面を ready にする
```

場面ごとの読み替え:

- **初回ログイン**: 旧ユーザーは存在しない。手順2〜4は「無効化する対象がない」ものとしてそのまま実行する（世代は進める）。
- **再ログイン／セッション復元**: ログアウト済みの場合は接続が閉じられているため、手順3で閉じる接続はない。同じuidでも本シーケンスを通す。
- **ユーザー切替（A→B）**: 手順2〜4がAの無効化、手順5〜9がBの初期化に当たる。AのDBは手順3で閉じられ、BのDBはBのprofiles確認（手順5）が終わるまで開かない。
- **同じユーザーのトークン更新**: 本シーケンスは実行しない（第4.6節）。

### 各段階の詳細

#### 1〜2. セッション確定、受付停止と世代の無効化

- 起動時の `getSession()` と `onAuthStateChange` 購読の順序は、本節冒頭の「起動時の順序」に従う。並行開始はしない。callbackがある場合は `verifyOtp` 完了後に購読を開始し、その後に `getSession()` を実行する。
- セッションがない場合は `signedOut` とし、Dexieを開かない。
- セッションがある場合は `session.user.id` をuid（newUid）とし、メールアドレス等の表示情報は補助として保持する。
- 新しい初期化を始める時点で、Auth初期化世代を進め、SyncControllerへ停止を指示して新規の同期・書き込みの受付を止める。これ以降、旧ユーザーの非同期処理の結果はすべて破棄対象になる。
- 同じuidに対する初期化は、単一のin-flight Promiseで多重実行を防ぐ。React StrictModeによるEffectの二重実行でも、DBオープン、プロフィール取得、初回同期が二重に走らないようにする。

#### 3. SessionManager.switchUser(newUid)

- AuthOrchestratorが初期化を開始するときに、profiles取得より **前に** 呼ぶ（順序の統一。第4.4節冒頭を参照）。
- E3実装のとおり、`switchUser` は uid と世代の更新を同期的に行い、旧ユーザーのDB接続が登録されていれば切り離して閉じる。返り値のPromiseは旧接続の close 完了を表すため、 **close 完了を待ってから** 後続手順へ進む。
- これにより、Aのセッション世代はこの時点で無効化され、Aの実行中同期・非同期応答は以後の確認（世代ガード）で破棄される。
- 同じuidへの `switchUser` では接続は閉じられない（E3実装の仕様）。ただし世代は進むため、トークン更新イベント等で安易に呼ばない。既に同じuidで初期化済みの場合は、本シーケンス自体を開始しない。

#### 4. 旧ユーザーの画面・メモリ状態の破棄

- 認証済みツリーをアンマウントし（`key={uid}` の変更による再マウント）、旧ユーザーのプロフィール、リポジトリ参照、同期状態、検索条件、画面履歴をメモリから破棄する。
- Aの画面データがBの画面に残らないことは、この破棄と「BのDB接続が終わるまで認証済み画面を表示しない」ことの両方で保証する。
- Dexie内のデータ自体は削除しない（第8.1節）。

#### 5. profiles取得

- 新ユーザー（newUid）のJWTを使い、`profiles` から自分の行だけを取得する。
- 返された `id` がnewUidと一致することを確認する。
- authユーザー作成トリガーにより行が作られていることが前提である。行がない場合は、クライアントからINSERTしない。RLS上もINSERT権限はない。
- 取得に失敗した場合は第4.4.1節の再試行仕様に従う。再試行を使い切っても取得できない場合は `bootstrapError` とし、 **新ユーザーのDBは開かない** 。推測でプロフィールを作らない。
- `display_name` がNULLの場合は「未設定」として扱い、外部サービスの氏名等を自動転記しない。

#### 6. openUserDb(session, uid)

- 必ず `switchUser(uid)` の後に呼ぶ。
- `openUserDb` 内の登録前照合と、`registerDbConnection` 側の照合をそのまま使う。
- オープン完了前にユーザー切替やログアウトがあった場合は `SessionAbortedError` を受け取り、結果を破棄する。エラー画面には出さない。
- DBが開けたら、Dexie内の同期カーソルと下書き件数等、表示に必要な最小限のメタ情報を読む。

#### 7. 分類マスタ取得

- `fetchMasters(client)` でサーバーから取得し、`putMasters(db, masters)` でDexieへ反映する。
- 取得前にuid／世代を確認し、取得後・反映前にも再確認する。`fetchMasters` 自体は世代を知らないため、世代管理はOrchestrator側で行う。
- 通信失敗時:
  - Dexieに既存マスタがあればそれを使い、`readyStale` として進める。
  - Dexieにもなければ、`src/masters.ts` の固定マスタをラベル表示用のフォールバックとして使う。サーバー値を上書きしたとは扱わない。
- 取得値の検証では、承認済みコードがすべて存在し、コードが重複していないことを確認する。未知コードはサーバーが正であるため拒否せず保持する。必須コード欠落時は既存ローカル値を上書きしない。

#### 8. 初回同期

- SyncController経由で `SyncClient.syncCycle()` を1回実行する。
- 本番経路では、SyncClientへ現在の `session` と `uid` を必ず渡す。
- 初回同期の完了を待ってからでないとHomeを表示してはいけない、とはしない。DB接続とプロフィール確認が終わればHomeの骨格と既存ローカルデータを表示し、同期中であることを示す。
- 初回同期が成功すれば `ready`、失敗すれば既存ローカルデータを保持したまま `readyStale` とする。ローカルデータがない場合も空表示と同期エラーを併せて表示し、無限にローディングへ留めない。

#### 9. ready化

- ready化の直前に、uidと世代が開始時と同じであることを確認する。
- 旧世代の初期化結果は、画面・プロフィール・同期状態のいずれにも反映しない。

## 4.4.1 profiles取得失敗時の再試行仕様

第4.4節の手順5（profiles取得）に適用する再試行の確定仕様。本書の他の箇所で profiles の再試行に触れる場合は、すべて本節を指す。

### 再試行の対象

| 失敗の種類 | 再試行 |
|---|---|
| ネットワークエラー、タイムアウト、HTTP 5xx | する |
| 行が0件（トリガー作成直後でまだ見えない場合を含む） | する |
| HTTP 401／403（セッション無効、権限なし） | しない。第9.2節のセッション喪失・認証エラーとして扱う |
| その他のHTTP 4xx | しない。`bootstrapError` として扱う |

### 回数と間隔

- 初回試行に加え、 **最大3回まで再試行する（合計最大4回）** 。
- 再試行間隔は指数バックオフとし、1回目の失敗後 **1秒** 、2回目の失敗後 **2秒** 、3回目の失敗後 **4秒** 待つ（ジッターは付けない）。
- 待機中にログアウトまたはユーザー切替で世代が変わった場合は、再試行を即座に中断し、結果を破棄する。
- 自動再試行は上記の上限で必ず終了する。 **無限リトライはしない。**

### 再試行を使い切った後の処理

- 状態を `bootstrapError` とし、初期化画面に「プロフィールを確認できませんでした」という利用者向け文言と、次の2つの導線を表示する。
  - **再試行ボタン**: 手動で手順5（profiles取得）からやり直す。再試行カウンタはリセットされ、本節の仕様が再び適用される。
  - **ログアウトボタン**: 第3.8節のログアウトフローでログイン画面へ戻る。
- この状態では新ユーザーのDBを開かず、同期も書き込みも開始しない。既存のDexieデータは削除しない。
- オンライン復帰イベント等を契機に、自動で再試行を再開しない。再開は利用者の再試行ボタン操作による。

## 4.5 復元時の分岐

| ケース | 挙動 |
|---|---|
| セッションなし | ログイン画面。Dexieは開かない |
| セッションあり、通信正常、profilesあり | 統一初期化シーケンス（第4.4節）でready |
| セッションあり、profiles取得が通信失敗（オンラインだがサーバーへ届かない等） | ローカル業務画面はまだ有効化しない。`sessionUnverified` とし、第4.4.1節の再試行と再試行導線を表示する |
| セッションあり、端末がオフライン | 第4.5節「オフライン時の読み取り専用表示」に従い、既存Dexieを読み取り専用で暫定表示する。オンライン復帰後にprofiles取得から再実行する |
| セッションあり、profiles行なし | 第4.4.1節の再試行を使い切った後、`bootstrapError`。クライアントでprofilesを作成しない |
| セッションあり、Dexieに既存データあり、初回同期失敗 | ローカルデータを表示し、`readyStale`。手動再同期を可能にする |
| セッションあり、Dexieなし／空、初回同期失敗 | Homeは空表示＋同期エラー。データがないことと同期できていないことを区別して表示する |
| 起動時にブラウザがDexieを削除していた | 空DBとして開き、同期サイクルでサーバーから再取得する。下書きは失われるため、復旧対象に含めない |
| DexieのスキーマVersionError等 | 自動削除しない。`fatalDataError` とし、再読み込み／E9以降の復旧導線へ委ねる |
| 初期化中に別ユーザーとしてログイン | AuthOrchestratorの初期化世代とSessionManager世代の両方で旧処理を破棄する。後述6.3参照 |
| 同じユーザーのトークン更新 | 再初期化しない。現在の接続と画面を維持する |

### オフライン時の初期化シーケンス（起動時）

起動時にローカルセッションはあるがネットワークが使えず、profiles 確認ができない場合は、次の順序で初期化する。第4.4節のオンライン時の正規シーケンスと並ぶ、オフライン時の正規シーケンスとして本節を正とする。

```text
1. ローカルセッションから UID を取得する
   （supabase-js が復元したセッションの user.id を使う。セッション自体が
   ない場合は本シーケンスを使わず、ログイン画面へ戻す）
2. 初期化世代を更新し、旧ユーザーの処理を無効化する
   （Auth 初期化世代を進め、同期・書き込みの新規受付を止める）
3. SessionManager.switchUser(uid) で旧接続を閉じる
   （uid と世代を同期的に切り替え、旧ユーザーの DB 接続が登録されて
   いれば閉じる。close 完了を待ってから次へ進む）
4. 旧ユーザーの画面・メモリ状態を破棄する
   （認証済みツリーのアンマウント、プロフィール等のメモリ状態の破棄。
   Dexie の内容は削除しない）
5. UID に対応する Dexie を開く
   （openUserDb(session, uid)。登録前照合と登録側の防御はオンライン時
   と同じく効く）
6. 読み取り専用モードで表示する
   （「オフラインのため認証確認待ち」と明示する。作成・編集・削除・
   同期の操作は無効化する）
7. オンライン復帰後、profiles 確認を含む認証確認（第4.4節の手順5以降）
   を完了してから通常操作を許可する
   （確認が終わるまでは読み取り専用を維持する。確認の結果セッションが
   失われていた場合は、第8.4節の teardown を行いログイン画面へ戻す。
   Dexie と下書きは削除しない）
```

原則の一致:

- 手順2〜5は、オンライン時の正規シーケンス（第4.4節）の手順2・3・4・6と **同じ操作を同じ順序で** 行う。オフラインだからといって、世代の無効化、旧接続のクローズ、旧画面の破棄を省略しない。
- オンライン時との差分は、profiles 確認（第4.4節の手順5）を後回しにし、その間を読み取り専用に限定する点だけである。profiles 確認が済むまでは、マスタ取得・初回同期・書き込みは行わない。
- したがって、ユーザー分離（開いてよい DB は現在のセッションユーザーのものだけ）と世代管理（旧世代の非同期結果は破棄する）の原則は、オンライン時とオフライン時で食い違わない。

### オフライン時の読み取り専用表示（ユーザー承認済み方針 1-3）

ユーザー承認済み方針として、オフライン時は次の扱いとする。これは起動時に限らず、利用中のオフライン遷移にも同じく適用する。

- **許可**: 端末内に存在する既存データ（そのユーザーのDexie）の **読み取り専用表示** 。
- **許可しない**: 新規作成・編集・削除の確定操作、および同期。画面上でもこれらの操作は無効化し、オフラインであることを明示する。
- **オンライン復帰後**: 認証状態の確認（profiles取得を含む第4.4節の確認手順）を完了してから、通常操作（書き込み・同期）を許可する。確認が終わるまでは読み取り専用を維持する。
- これは P0-3 で予定しているオフライン書き込み・後日同期機能の **前倒しではない** 。オフライン中に確定保存や編集のキューイングは行わない（フォーム入力の下書き保持は、P0-1詳細設計で承認済みの範囲としてE6／E8で扱う。下書きは未確定の入力であり、作成・編集の確定操作には当たらない）。

起動時の適用条件:

- ローカルセッションがあり、ネットワークだけが使えない場合は、プロフィール取得を完了できないため、ローカルセッションのuidを使って既存Dexieを読み取り専用で開く暫定表示を行う（手順は第4.5節「オフライン時の初期化シーケンス」のとおり）。表示には「オフラインのため認証確認待ち」と明示する。
- オンライン復帰後は必ずprofiles取得から確認手順を再実行する。
- ローカルセッション自体がない、またはリフレッシュトークン無効が確定した場合は、この表示を使わずログイン画面へ戻す（Dexieと下書きは削除しない）。

## 4.6 Authイベントの扱い

| イベント | 処理 |
|---|---|
| `INITIAL_SESSION` | 起動時復元の一部として扱う。`getSession()` の結果と重複する場合は初期化を一本化する |
| `SIGNED_IN` | uidが現在と異なる、または未初期化の場合だけ初期化を開始する |
| `TOKEN_REFRESHED` | uidが同じなら何も再構築しない。認証確認待ち状態なら再確認を試みる |
| `USER_UPDATED` | uidが同じならプロフィール等の表示情報を必要に応じて更新する。DBは再接続しない |
| `SIGNED_OUT` | 未処理ならローカルteardownを行う。自分で開始したログアウト処理と重複しても冪等に扱う |
| `PASSWORD_RECOVERY` | パスワード認証を採用していないため、E4では専用画面を作らない。通常のセッションとして扱わず、必要ならログイン画面へ戻す |

注意:

- `onAuthStateChange` のコールバック内から、別のSupabase呼び出しを同期的に開始しない。処理はOrchestratorのキューまたはマイクロタスクへ渡し、デッドロックと重複初期化を避ける。
- Authイベントの発生順序だけに依存せず、最終的には `getSession()`／現在のuid／世代で状態を確定する。

## 4.7 複数タブの扱い

- SupabaseのlocalStorageセッションは同一ブラウザ内でタブ間共有される。
- Dexieは同じユーザーであれば複数タブから開ける。upsertと削除適用は冪等であるため、直ちにデータ破壊にはつながらないが、同一ユーザーの同期がタブ間で重なる可能性はある。
- E4ではタブ間排他ロックやBroadcastChannelによる協調は追加しない。これはP0-1が初期利用者1人を前提とし、承認済み仕様にタブ間協調が含まれていないためである。
- 別ユーザーへの切替が他タブのAuthイベントとして届いた場合は、各タブが世代ガードとuidキー再マウントで自分の画面を破棄する。
- タブ間競合をE4の完了条件には含めないが、同一ユーザーの2タブ表示で致命的なエラーや他ユーザーデータ表示がないことは手動確認項目に含める。

### データ層レベルの同時実行テスト結果（2026-12-09 実施）

方針は上記のとおり維持するが、同一ユーザーの複数タブから同期が同時実行された場合のデータ層レベルの安全性を、E3 の検証環境で先行して確認した。

- 再現方法: 同一の fake-indexeddb を共有する2つの `RecipeDb` 接続（タブごとに独立した `SessionManager` と `DexieChangeStore`）を作り、2つの `SyncClient` から `syncCycle()` を同時に開始した。サーバー側は確定仕様どおりに振る舞うモック RPC（上限 R の固定、ページング）で再現し、ページサイズを小さくして RPC にジッターを入れ、2タブの処理が互い違いに進む条件にした。スクリプトは `scripts/e3-multitab-checks.ts`（ランナー `scripts/e3-multitab-checks.mjs`）。
- 結果: **全18項目が成功**（5回連続実行でも安定）。
  - 2タブ同時の初回同期: 両サイクルとも正常終了し、データ欠落なし（全行が揃う）。削除イベントの効果は1回分だけが現れ、削除監査ログも重複しない。保存済みカーソルは `(cursor = R, upperRevision = R)` で整合した。
  - サーバー無変更での2タブ同時再実行: 両サイクルとも正常終了し、データと監査ログは不変、カーソルも整合したまま。
  - 同期の途中でサーバーに新規リビジョンが追加される条件: 両サイクルとも異常終了せず、後続の1サイクルで新規分を取り込んで収束し、カーソルが整合した。
- 解釈: 同時実行でも、適用がすべて冪等（upsert は主キーの `put`、削除は行キー指定、監査ログは一意キーの `put`）であることと、各サイクルが上限 R を固定して進むことにより、カーソルの不整合・同期失敗・データ欠落は発生しなかった。**実装の変更は行っていない。**
- 限界: 本テストは同一プロセス内の2接続による再現であり、実ブラウザの別プロセスとして動く2タブそのものではない。実ブラウザでの2タブ同時同期の確認は、第12.5節の LIVE-15 として E4 のライブテスト／手動確認に残す。問題が見つかった場合は、実装を独断で変更せず、原因と対策案を報告する。

---

## 5. 認証ユーザーとRLSによるデータ分離

## 5.1 リクエストの認証モデル

アプリは常に次の2要素だけでSupabaseへアクセスする。

| 要素 | 用途 |
|---|---|
| anonキー | Supabaseプロジェクトの公開識別子として `apikey` に使う。データ権限そのものではない |
| ログイン中ユーザーのJWT | ログイン後にsupabase-jsが自動で送る。PostgREST／RPCでは `authenticated` ロールと `auth.uid()` の根拠になる |

禁止事項:

- service_roleキーをブラウザ、GitHub Pages、フロントエンド用GitHub Variablesへ入れない。
- Supabase管理用アクセストークンをアプリへ入れない。
- ユーザーJWTを自前で組み立て、保存し、使い回さない。
- クライアントから送られた `owner_id` を信頼しない。作成系関数ではサーバーが `auth.uid()` から導出する。
- RLSを回避するために、業務データを汎用的なSECURITY DEFINER関数で追加取得しない。

## 5.2 E4で使うアクセス経路

| 対象 | 経路 | RLS／認可 |
|---|---|---|
| `profiles` | 自分の行をSELECT。表示名更新はE9でUPDATE | `id = auth.uid()` |
| 分類マスタ | SELECT | 認証済みユーザーのみ |
| 同期 | `get_sync_changes` RPC | 関数内で `auth.uid()` を解決し、自分の変更だけを返す |
| 作成系 | `create_recipe`、`create_recipe_version`、`create_cooking_record` RPC | 関数内で認証、所有者、入力、冪等性を検証する |
| 正式版切替 | `set_current_version` RPC | 関数内で所有者とバージョン帰属を検証する |
| レシピ等の直接更新 | E5以降で許可された列だけをUPDATE | RLSで自分の行だけに限定し、トリガーで不変条件を守る |
| タグ／リンク | E6以降で許可されたINSERT／DELETE／UPDATE | RLSで関連レシピとタグの所有者を検証する |
| `user_sync_state` | クライアント直接アクセスなし | 同期関数とトリガーだけが使う |
| `request_keys` | クライアントは結果確認用のSELECTのみ。作成処理では関数内処理 | 自分の行だけ |
| `sync_deletions` | 原則として `get_sync_changes` 経由 | 直接SELECTでも自分の行だけ |

E4のHomeはDexieから読むため、表示のたびにSupabaseへ直接SELECTしない。これにより、通信量だけでなく、画面側がRLS対象テーブルを自由に読み書きする経路も増やさない。

## 5.3 データ分離の確認方法

E4では、設計だけでなく次の方法で確認する。

### 静的確認

- マイグレーション0001／0002のGRANT、RLSポリシー、関数のEXECUTE権限を棚卸しする。
- アプリのソースとビルド成果物に、service_roleキー、管理用アクセストークン、Supabaseプロジェクト以外の秘密情報が含まれていないことを検索する。
- 画面コードからSupabaseへ直接アクセスしている箇所を洗い出し、許可された経路だけに限定されていることをレビューする。

### 実行時確認

- 未認証anonキーだけで、業務テーブルとマスタの読み取り、RPC実行ができないことを確認する。
- テストユーザーAのJWTで、Bのレシピ、記録、タグ、プロフィールが読めないことを確認する。
- AのJWTで、BのリソースIDを指定したRPC／直接更新が拒否されることを確認する。
- AでログインしたアプリのDexieにはAのデータだけが入り、Bでログインし直してもAのデータが画面へ出ないことを確認する。
- ログにAuthorizationヘッダーやトークンが出力されていないことを確認する。

### 判定基準

- 「クエリ結果が空」だけでなく、対象操作がRLS／関数側で拒否される、または自分のデータだけに限定されることを確認する。
- 他ユーザーの行が1件でもDexieや画面へ入れば、E4の失敗として扱う。

---

## 6. ログイン後のユーザー別Dexie接続

## 6.1 接続ライフサイクル

| 段階 | 処理 | 所有者 |
|---|---|---|
| セッション確定 | uidを取得する | AuthOrchestrator |
| セッション切替 | `SessionManager.switchUser(uid)`（旧接続を閉じ、世代を進める。第4.4節の正規シーケンスに従う） | AuthOrchestrator |
| プロフィール確認 | 自分の `profiles` を取得する | AuthOrchestrator |
| DBオープン | `openUserDb(session, uid)` | UserDataProvider |
| 接続登録 | `registerDbConnection(uid, closer)` | E3の `openUserDb` |
| 利用 | Repository、DraftStore、SyncClientへ同じ `RecipeDb` を渡す | UserDataContext |
| 終了 | `SessionManager.logout()` または次ユーザーへの `switchUser` でclose | SessionManager |
| 削除 | E9等で明示操作があった場合だけ `deleteLocalData(uid)` | SessionManager |

### 不変条件

- 開いてよいDBは、現在のセッションユーザーのものだけである。
- `RecipeDb` の `uid`、DexieChangeStoreの `uid`、SyncClientの期待uid、SessionManagerの現在uidがすべて一致しなければ、同期を開始しない。
- DB接続をReactコンポーネントのローカル変数だけで保持しない。必ずSessionManagerへ登録する。
- ログアウトや切替でcloseされたDBへの参照を、後続画面や非同期処理が保持し続けない。
- StrictModeの再実行、画面遷移、トークン更新ではDBを開き直さない。

## 6.2 UserDataContextの内容

認証済み画面へ渡す文脈は、次に限定する。

```ts
interface UserDataContextValue {
  uid: string
  generation: number
  profile: Profile
  db: RecipeDb
  repository: ReadRepository
  draftStore: DraftStore
  syncController: SyncController
  writeCommands: WriteCommands
  dataStatus: DataStatus
}
```

- `generation` は、非同期結果を画面へ反映する直前の確認に使う。
- Contextの値オブジェクトはuidごとに作り直し、別ユーザーの参照を再利用しない。
- Contextが破棄された後に完了したPromiseは、結果を破棄する。特にマスタ取得、プロフィール再取得、画面用クエリでこの規則を適用する。

## 6.3 初期化競合の防止

E3で解決済みの競合を、E4の上位処理で再発させないため、二段階の世代を使う。

| 世代 | 対象 | 用途 |
|---|---|---|
| Auth初期化世代 | AuthOrchestrator内部 | セッション復元、profiles取得、DBオープン開始前の競合を破棄する |
| SessionManager世代 | E3既存 | `switchUser`／`logout` 以後のDB接続、同期、画面反映を破棄する |

処理規則:

1. 新しいAuthイベントまたは初期化要求のたびに、Auth初期化世代を進める。
2. profiles取得の前後、 `switchUser` の直前、 `openUserDb` の直前に、初期化世代と対象uidを確認する。
3. `switchUser` 後はSessionManager世代を固定し、DBオープン、マスタ反映、同期、ready化の前に確認する。
4. `openUserDb` 自身の登録前照合と `registerDbConnection` の防御は、そのまま最後の防衛線として使う。
5. `SessionAbortedError` と `SyncAbortedError` は、ユーザー向けエラーではなく「古い処理の正常な破棄」として扱う。
6. 初期化のin-flight Promiseはuidと初期化世代をキーにして保持し、新しい世代が始まったら古いPromiseの結果を使わない。

想定する競合例:

- Aのprofiles取得中にBがログインする。
- AのDBオープン中にログアウトする。
- Aの初回同期中にBへ切り替わる。
- ログアウト処理中に古い `SIGNED_IN` イベントが遅れて届く。
- 再読み込み直後に `INITIAL_SESSION` と `SIGNED_IN` が重複する。

いずれも、新しいユーザーの接続を旧処理が閉じたり、旧ユーザーのデータを新しい画面へ反映したりしてはならない。

### E3 の非同期 DB 接続競合の最終確認（根拠、2026-12-09 再確認）

上記の防御のうち、E3 で対策した「A の DB オープンが遅延している間に B へ切り替えると、遅れて完了した A の接続登録が B の接続状態を壊す」競合については、実コードとテストで最終確認済みである。

- **修正コミット**: `dae90ec`「E3 final fix: guard openUserDb against user-switch race」（recipe-lab リポジトリ。2026-12-09 時点の main の HEAD であり、`src/data/session.ts`／`db.ts`／`sync.ts` のリモート blob SHA がローカルの現行コードと一致することを確認した）。
- **openUserDb の登録前照合**（`src/data/db.ts` の `openUserDb`）: `RecipeDb` を開いた直後、接続登録前に `session.uid` と対象 uid が一致するか確認する。不一致なら開いた DB を `close()` し、登録せずに `SessionAbortedError` で中断する。
- **registerDbConnection 側の防御**（`src/data/session.ts` の `SessionManager.registerDbConnection`）: 現在の `session.uid` と一致しない uid の接続は登録しない。渡された接続はそのまま閉じてリークを防ぎ、`SessionAbortedError` を投げる。登録済みの（新ユーザーの）接続には一切触れない（二重の防御）。
- **競合テスト**（`scripts/e3-dexie-checks.ts`、実 Dexie）: `RecipeDb.open` をゲートで止めて「A のオープン開始 → B へ切替し B の接続登録を完了 → A のオープンを完了させる」順序を再現した。結果はすべて成功：B の接続が登録され開いたまま維持される、A の `openUserDb` は `SessionAbortedError` で中断し A の接続は登録されない、A の DB は close される、その後のログアウトで B の接続が閉じられる。登録防御の単体テスト（スタブ）でも、不一致 uid の登録拒否と登録済み接続の維持を確認した。
- **再実行結果（2026-12-09）**: 検証スクリプト `npm run test:e3` を現行コードで再実行し、`scripts/e3-checks.ts` 79件、`scripts/e3-dexie-checks.ts` 28件がすべて成功した（詳細は `docs/e3-review-fixes-test-results.md`）。

## 6.4 `deleteLocalData` の位置づけ

- ログアウトでは呼ばない。
- ユーザー切替でも呼ばない。
- E4ではUIから呼ばない。
- E9で「この端末のデータを削除する」等の明示操作を接続するときだけ使う。
- 対象は引数で指定したuidのDexie全体であり、業務データだけでなく下書きと同期カーソルも消える。UIではその影響を明示しなければならない。
- 現在接続中のDBが対象uidと一致する場合だけ、その接続を閉じてから削除する。一致しない接続には触れない。
- 削除してもSupabase上のデータと認証セッションは削除されない。現在ユーザーのDBを削除した場合は、その後の画面を終了し、再初期化と全件再同期が必要になる。
- 他ユーザーの残存DBを削除するUIはE4／E9ともに追加しない。削除操作の対象は、原則として現在ログイン中ユーザーのDBだけに限定する。

---

## 7. SupabaseとDexie間の読み書き・同期

## 7.1 基本原則

- サーバー（Supabase）が正本、Dexieが端末内の複製である。
- 画面の通常読み取りはDexieから行う。
- 書き込みは、オンライン時にSupabaseへ確定させ、その後に同期してDexieへ反映する。
- P0-1では、オフラインで確定保存を完了したことにはしない。入力は下書きとして保持する。
- 同期は `get_sync_changes` のリビジョン方式だけを使う。`updated_at` を同期カーソルに使わない。
- 書き込みや同期の失敗で、既存のDexieデータを消したり、古いモックデータへ切り替えたりしない。

## 7.2 分類マスタのローカル保持

- マスタは同期対象外であり、`get_sync_changes` では取得しない。
- 起動時の統一初期化シーケンス（第4.4節）で `fetchMasters` を呼び、Dexieの `genres`、`dish_types`、`cooking_methods` へ保存する。
- 画面はDexieのマスタを優先して使う。Dexieが空の場合だけ、既存の固定定義 `src/masters.ts` を表示用フォールバックとして使う。
- サーバー取得に失敗しても、既存のDexieマスタを消さない。
- `putMasters` はトランザクション内で入れ替えるため、画面が中途半端なマスタ集合を読むことはない。
- マスタのコードとラベルはサーバーが正であり、クライアントで独自に追加・変更しない。

## 7.3 読み取り経路

### Home（E4）

Homeは次をDexieから読み取る。

| 表示 | Dexieの読み取り | 並び・件数 |
|---|---|---|
| 最近更新したレシピ | `recipes` の `deleted_at IS NULL` | `updated_at` 降順、上位3件 |
| お気に入り | 上記のうち `is_favorite = true` | `updated_at` 降順、上位3件 |
| 最近の調理記録 | `cooking_records` の `deleted_at IS NULL` | `cooked_at` 降順、上位3件 |
| レシピの分類表示 | `recipe_methods` とDexieマスタを結合 | コードではなくラベルを表示 |
| 記録のタイトル／バージョン | 原則として記録の `snapshot` を使う | 当時の表示を維持する |

HomeのカードはE4では読み取り専用とする。クリックでモック詳細へ遷移させない。詳細な読み取りと遷移はE5／E8で実データ画面へ接続する。

### Repositoryの責務

Repositoryは次を提供する。

- Dexieのsnake_case行を、既存画面型のcamelCaseモデルへ変換する。
- レシピ、バージョン、材料、工程、タグ、調理方法、調理記録を主キーで結合する。
- 論理削除済みデータの扱いを、呼び出し側の目的に応じて明示する。通常表示では除外し、E9の復元表示では削除済みレシピだけを対象にする。
- 集計では論理削除済み調理記録を除外する。
- 数値型がPostgREST由来の文字列で保持されている場合は、画面用モデルで数値へ正規化する。
- スナップショットJSONは書き換えず、そのまま画面用に渡す。

### 購読と再描画

- Dexieの変更を画面へ伝えるため、`liveQuery` を使う小さな `useDexieQuery` Hookを用意する。
- Hookは購読開始時のuidと世代を保持し、結果を受け取る直前に現在状態と照合する。不一致なら結果を破棄する。
- ログアウト／切替時は購読を解除し、認証済みツリーごとアンマウントする。
- 初期値がある場合はスケルトンではなく既存ローカルデータを即時表示し、背後で同期する。ローカルデータがない初回だけスケルトンを表示する。

### E5以降の読み取り

- E5の一覧・詳細、E8の記録一覧・詳細も、同じRepositoryと購読Hookを使う。
- 画面がSupabaseから直接業務データをSELECTして表示する方式は採用しない。
- 検索、絞り込み、並び替えはDexie内のデータに対して行う。材料検索は正式版の材料だけを対象にするという承認済み仕様を、Repositoryのクエリで守る。

## 7.4 同期の起動タイミング

| 契機 | 実行条件 | 備考 |
|---|---|---|
| ログイン後の初回同期 | プロフィール確認とDexie接続の後 | 初期化シーケンスの一部 |
| セッション復元後の起動時同期 | 統一初期化シーケンスで認証が確定した後 | 再読み込み時も対象 |
| アプリ画面復帰 | `visibilitychange` でvisibleになったとき | 前回試行から短時間の連続実行を抑止する |
| ウィンドウフォーカス | PC等でフォーカス復帰したとき | 画面復帰と重なる場合は一本化する |
| オンライン復帰 | `online` イベント | 認証確認待ちの再確認も行う |
| 手動同期 | Settingsまたは同期状態表示のボタン | 実行中は重複起動しない |
| 本番書き込み成功後 | 作成系RPC／直接更新が成功した後 | サーバー確定値をDexieへ取り込むために1回実行する |
| 同期失敗後の再試行 | ユーザーの手動操作、オンライン復帰、画面復帰 | 自動で無限リトライしない |

### 同期の抑止条件

次に該当する場合は同期を開始しない。

- 未認証、ログアウト処理中、ユーザー切替処理中。
- 現在uidとDBのuidが一致しない。
- プロフィール確認前。ただしオフライン暫定表示中は、オンライン復帰後の再確認が終わるまで開始しない。
- ブラウザがオフラインと分かっている。
- 同じuid／世代で既に同期が実行中。

## 7.5 SyncController

SyncControllerは、E3の `SyncClient` を安全に呼び出すための薄い制御層とする。

### 責務

- uid／世代ごとに同期を単一実行にする。
- 実行中に追加の同期要求が来た場合は、並行実行せず「終了後に1回だけ再実行する」要求として保持する。
- SyncClient生成時に、現在のSupabaseクライアント、`DexieChangeStore`、`SessionManager`、uidを結び付ける。
- 状態を `idle`、`syncing`、`success`、`failed`、`aborted` に分け、画面へ通知する。
- `SyncAbortedError` は失敗として表示しない。
- 成功時は、完了時刻、適用件数、到達した上限Rをメモリ上に保持する。
- 失敗時は、既存データとカーソルを保持し、再試行可能な状態にする。

### 状態表示

SettingsとHomeの状態表示では、少なくとも次を区別する。

- 同期中。
- 同期済み（この起動で成功）。
- 未同期（この起動ではまだ成功していない）。
- 同期失敗（再試行可能）。
- オフライン。
- 認証確認待ち。

Dexieの `sync_meta.updatedAt` はカーソル更新時刻であり、同期全体の成功時刻とは同一ではない。そのため、最終同期日時の表示は、この起動で得た成功結果を正とし、再読み込み直後に過去の成功日時を推測表示しない。

## 7.6 同期サイクルとカーソル管理

E2で確定した同期プロトコル（詳細設計 v2.5 第1章、移行0001の `get_sync_changes`）と、E3実装（`SyncClient.syncCycle`）の実際の挙動を正とする。本節は v1.0 の記述を照合し直したものであり、プロトコル自体の変更は含まない。

### 7.6.1 サーバー側の確定仕様（根拠）

`get_sync_changes(p_cursor, p_upper, p_limit)` の意味は次のとおりである。

- 応答は、対象ユーザーの行のうち **`p_cursor < sync_revision <= R`** を満たすものを、`(sync_revision, table_name, row_key)` の順で返す。各業務行が持つ `sync_revision` は、その行の **最後の変更** のリビジョンであり、変更履歴のイベント列ではない。したがって、ある区間に含まれる行は、その行の現在の状態が1回だけ返る。
- `p_upper = NULL` の呼び出しは「 **新しい同期サイクルの開始** 」を意味する（初回同期のときだけではない）。サーバーは自分の `user_sync_state.current_revision` を上限Rとして確定して返し、この場合 `p_cursor` は **0 でなければならない**（0以外は例外。SYN-18）。
- 2ページ目以降は、確定したRを `p_upper` としてそのまま渡す。サーバーは `current_revision` を取り直さない（SYN-19）。同期中に発生したR超過の変更は、このサイクルには含まれず、次回サイクルで取得される。
- 検証: `1 <= p_limit <= 1000`、`0 <= p_cursor <= p_upper`、`p_upper <= current_revision`。違反は例外となり、何も返らない。
- サーバーはクライアントの到達位置を保持しない。到達位置の管理はクライアント側の保存済みカーソルの役割である。

### 7.6.2 クライアント側のサイクル開始判定（E3実装の実挙動）

`SyncClient.syncCycle()` は、開始時に Dexie の `sync_meta` に保存された `(cursor, upperRevision)` を読み、状態によって開始方法を切り替える。

| 保存状態 | 意味 | 開始方法 |
|---|---|---|
| 保存なし（`cursor=0, upperRevision=NULL`） | その端末・そのユーザーでは未同期 | 新規サイクル（下記） |
| `cursor < upperRevision` | 前回サイクルが途中で失敗・中断した（未完了） | **保存済み `(cursor, R)` から再開** する。`p_cursor=保存済みcursor`、`p_upper=保存済みR` で呼び、Rは取り直さない |
| `cursor = upperRevision` | 前回サイクルは完了済み | 新規サイクル（下記） |

新規サイクルは次の手順で進む。

1. `p_cursor = 0`、`p_upper = NULL` で呼ぶ。サーバーが現在の `current_revision` を上限Rとして確定し、1ページ目とともに `upper_revision = R` を返す。
2. `has_more` の間、`next_cursor` を `p_cursor` に、初回に確定したRを `p_upper` に渡して繰り返す（Rはサイクル内で固定）。
3. 各ページをDexieへ適用し、適用が完了したページの `next_cursor` までカーソルを保存する（`putCursor(next_cursor, R)`）。
4. 全ページ完了後に、カーソルをRまで進める（`putCursor(R, R)`）。
5. 途中で失敗した場合は、カーソルは最後に適用が完了したページまでしか進んでいない。次回の `syncCycle()` は上表の「未完了」として、保存済み `(cursor, R)` から再開する。再適用は主キーによる `put` で冪等であるため、適用済みページの再適用でも結果は同じになる。

### 7.6.3 全件再取得についての明記（負荷特性）

上記の確定プロトコルの帰結として、次を明記する。

- **新規サイクルは、保存済みカーソル位置からの差分取得ではない。** `p_upper = NULL` の開始では `p_cursor = 0` が必須であるため、新規サイクルは区間 `(0, R]` の全行、すなわち **そのユーザーの全データの現在の状態を再取得する** （全件再取得方式）。保存済みカーソルから再開できるのは、未完了サイクルの復旧時に限られる。
- 通信量・処理量は「最後の同期以降の変更件数」ではなく「 **現在の全データ量** 」に比例する。ただし、各行は最新リビジョンで1回だけ返るため、過去の変更回数には比例しない（履歴の累積ではない）。
- 例外として `sync_deletions`（削除イベント）は仕様上無期限保持されるため、削除イベントの件数は累積し、新規サイクルのたびに全件が再送される。個人利用の規模では直ちに問題になる量ではないが、長期的にはこの部分が増え続ける点に留意する。
- 適用はすべて冪等（upsertは主キーの `put`、削除は行キー指定）であるため、全件再取得でもデータの正しさは保たれる。欠落・重複は発生しない。
- E4ではこの承認済みプロトコルを **変更しない** 。E4のライブテスト（第12.5節）で実データ量に対する通信量と所要時間を実測し、将来の課題として記録する。プロトコルの変更（差分開始の導入等）が必要と判断される場合は、E4の範囲外として別途設計・承認を行う。

### 7.6.4 その他の確定事項

- 保存済みカーソルの役割は、(1) 未完了サイクルの再開位置、(2) サイクル完了状態の判定、(3) 表示用メタ情報、である。新規サイクルの開始位置としては使われない（第7.6.3節）。
- 削除イベントは行キーで適用し、監査ログは補助処理として扱う。監査ログの失敗で同期本体を止めない（E3で確定）。
- 同期対象は、recipes、recipe_versions、recipe_version_ingredients、recipe_version_steps、cooking_records、tags、recipe_tags、recipe_methodsである。profiles、マスタ、request_keys、user_sync_stateは同期対象外である。

## 7.7 書き込み経路

### 書き込みの分類

| 操作 | 経路 | 冪等性 | 主な担当工程 |
|---|---|---|---|
| レシピ新規作成 | `create_recipe` RPC | 必須。キー＋正規化内容で照合 | E6 |
| 新バージョン作成 | `create_recipe_version` RPC | 必須 | E6 |
| 調理記録作成 | `create_cooking_record` RPC | 必須 | E8 |
| 正式版切替 | `set_current_version` RPC | 同じ目標状態への再実行は結果が同じ | E7 |
| レシピのメタ情報、お気に入り、論理削除／復元 | RLS付き直接UPDATE | サーバー側revisionが加算される | E5／E6／E9 |
| 調理記録の評価、メモ、実績の編集 | RLS付き直接UPDATE | 不変項目はDBトリガーで保護 | E8 |
| タグ作成、名前変更、論理削除／復元 | RLS付き直接INSERT／UPDATE | 名前一意性はDBが保証 | E6／E9 |
| レシピとタグ／調理方法の付け替え | RLS付き直接INSERT／DELETE | 削除イベントと親touchはDBが処理 | E6 |
| プロフィール表示名 | RLS付き直接UPDATE | 自分の行だけ | E9 |
| バージョン、材料、工程の直接UPDATE／DELETE | 禁止 | 該当経路を作らない | 全工程 |

### WriteCommandsの共通手順

1. 実行前に、現在のuid、世代、認証状態、DBのuidを確認する。
2. オンラインでないことが分かっている場合はRPCを送らず、下書き保存へ分岐する。
3. 入力検証を画面側と共通ルールで行う。DB制約は最終防衛線とする。
4. 作成系では、送信前に冪等性キーを確定し、下書きと一緒に保持する。
5. RPCを実行する。
6. 成功したら、サーバーが返したIDと結果を正とする。クライアント側で仮IDや仮revisionを作らない。
7. 下書きは、サーバー成功が確定した後にだけ破棄する。
8. 保存後同期を1回要求する。同期が失敗しても、サーバー保存自体は成功として扱い、「保存しました（同期は未完了）」と区別して表示する。
9. 応答が世代と一致しない場合は、画面遷移や成功表示を行わない。サーバー側で完了している可能性があるため、次回同期で結果を確認する。

### 冪等性キーと下書き

- 冪等性キーは「1回の作成意図」に対して1つ発行する。
- 下書きには、少なくとも次の書き込み意図メタ情報を保持できるようにする。
  - 対象関数名。
  - 冪等性キー。
  - 正規化済み送信内容のハッシュ。
  - 初回作成時刻。
  - 試行回数。
  - 最後に得たエラーの分類。
- ハッシュはサーバーへ送信しない。ローカルで「キーを発行したときの内容」と「再送しようとしている内容」が同じかを確認するために使う。
- 通信切断等で結果が不明な場合は、同じキー・同じ内容で再送する。サーバーは前回結果を返すため、二重作成しない。
- 同じキーで異なる内容を送る必要が生じた場合は、自動で新しいキーに差し替えない。まず同期して前回試行の成否を確認する。前回が確定していない、またはサーバーがキー競合を返した場合は、下書きを保持してユーザーに再入力／新しい試みとしての再作成を求める導線を、E6／E8で具体化する。
- ユーザーが下書きを明示的に破棄し、新しい入力として作り直した場合だけ、新しいキーを発行する。

### E4で実接続する書き込み

E4の画面から本番書き込みを行うのは、原則として行わない。理由は次のとおりである。

- レシピ作成フォームの接続はE6、調理記録作成はE8が担当する。
- E4で中途半端にフォームを接続すると、未完成の導線が本番画面へ混ざる。
- ただしWriteCommands自体はE4で実装し、テストユーザーとテスト用入力でRPC、冪等性、保存後同期、Dexie反映までを検証する。
- Settingsの表示名編集はE9で接続する。E4ではプロフィール取得までを確認する。

この線引きは承認済み機能の削除ではなく、既存工程表どおりの段階接続である。

## 7.8 直接更新時の注意

- 直接UPDATEでは、対象行が0件でもHTTP的に成功する場合があるため、更新結果の行数または返却行を確認する。0件は「対象なし、またはRLSで不可視」として扱い、成功表示をしない。
- `owner_id`、`id`、不変項目は更新対象に含めない。
- revisionはクライアントで計算しない。DBトリガーが加算した値を、後続同期で取得する。
- P0-1では競合解決UIを作らないため、直接更新はサーバー側の現在値を前提とする。revisionの維持はP1の競合検出に備えるものであり、E4で独自の競合警告を追加しない。

---

## 8. ログアウト・ユーザー切替時のデータ保護

## 8.1 ログアウト

| 対象 | ログアウト時の扱い |
|---|---|
| Supabaseセッション | この端末分を削除する |
| Dexie接続 | 閉じる |
| Dexie DB | 残す |
| 業務データ | 残すが、未認証画面では表示しない |
| 下書き | 残すが、同じユーザーが再ログインするまで開かない |
| 同期カーソル | 残す |
| メモリ上のプロフィール／検索条件／画面履歴 | 破棄する |
| 実行中同期 | 世代変更で破棄し、以後の応答をDexie・画面へ反映しない |
| 実行中書き込み | 新規受付を止める。応答が戻っても画面へ反映しない。サーバー確定の有無は次回ログイン後の同期で確認する |

## 8.2 同じユーザーで再ログイン

- 同じuidであれば、残っているDexieと同期カーソルを使い、通常の初期化シーケンスで再開する。
- 下書きは、そのユーザーのDB内にあるものだけを復元候補にする。
- 前回ログアウト時に結果不明だった書き込みは、勝手に再送しない。フォーム再開時に下書きの書き込み意図を確認し、同じキー・同じ内容の場合だけ再送候補にする。

## 8.3 別ユーザーへの切替

切替は、第4.4節の統一初期化シーケンスそのものである（旧ユーザーのteardownと新ユーザーの初期化を、場面別の別手順にしない）。A→B切替時の保証は次のとおりである。

1. 新規書き込みと同期の受付を止め、Auth初期化世代を進める（Aの非同期処理を無効化する）。
2. `SessionManager.switchUser(B)` で、uidと世代を同期的に切り替え、AのDB接続を閉じる（close完了を待つ）。
3. AのReactツリー、プロフィール、リポジトリ、検索条件、画面履歴を破棄する（Aの画面データがBの画面に残らない）。
4. Bのprofilesを取得する。取得できない場合はBのDBを開かない。
5. `openUserDb(session, B)` でBのDBだけを開く。
6. マスタ取得と初回同期を行い、BのHomeを表示する。

非同期競合への防御（E3で対策済み、本書でも維持）:

- AのDBオープンが完了する前にBへ切り替わった場合、`openUserDb` の登録前照合と `registerDbConnection` の防御により、Aの接続は登録されずに閉じられ、Bの接続は壊れない。
- Aの同期が実行中に切り替わった場合、`SyncClient` の世代ガードにより、Aの応答はDexieへ適用されず、サイクルは破棄される。
- 遅れて届いたAのAuthイベントや初期化結果は、Auth初期化世代の確認で破棄される。

禁止事項:

- 旧ユーザーのDexieを新ユーザーの画面初期値として一時表示すること。
- 旧ユーザーの下書きを新ユーザーのフォームへ復元すること。
- 旧ユーザーの同期カーソルを新ユーザーのSyncClientへ渡すこと。
- 旧ユーザーのDBを、切替のついでに削除すること。

## 8.4 認証切れ

- アクセストークンの自動更新が成功した場合は、利用者に見える変化なく継続する。
- 一時的な通信失敗で更新できない場合は、既存のローカルデータを読み取り専用で維持し、書き込みと同期を止める。
- リフレッシュトークン無効等でセッションが失われたことが確定した場合は、ローカルteardownを行い、ログイン画面へ戻す。
- teardown後もDexieと下書きは残す。未認証状態でそれらを表示・編集させない。
- 認証切れの発生時に開いていたフォームの内容は、E6／E8で自動下書き保存の対象とする。E4では、teardown前に下書き保存フックを呼べる契約を用意する。

## 8.5 モックデータの保護と分離

- E1のモックデータは `localStorage` にあり、認証ユーザーのデータではない。
- E4の本番導線ではモックデータをDexieやSupabaseへ移行しない。
- ログアウト、切替、初期化の処理でモックデータを削除しない。単に本番画面で読み取らない。
- プロトタイプモードを残す場合も、URLやビルド設定で明示的に選択された場合だけ有効にし、認証済み本番画面へ自動フォールバックしない。

---

## 9. 通信エラー・認証切れ・同期失敗時の挙動

## 9.1 エラー分類

| 分類 | 代表例 | 再試行 | 画面方針 |
|---|---|---|---|
| `ConfigurationError` | URL／anonキー不足、Redirect URL未登録 | 設定修正が必要 | ログイン操作を止め、設定不足を表示する |
| `AuthInputError` | メール形式不正 | 入力修正後に可 | 該当欄の近くに表示する |
| `AuthLinkError` | リンク期限切れ、使用済み、コールバック失敗 | 新しいリンクで可 | ログイン画面へ戻し、再送導線を表示する |
| `AuthRateLimitError` | メール送信制限 | 時間を置いて可 | 連続送信を促さず、待つよう案内する |
| `SessionExpiredError` | リフレッシュトークン無効、セッションなし | 再ログイン | Dexieと下書きを残し、ログイン画面へ戻す |
| `SessionUnverified` | 通信失敗で認証確認ができない | 通信回復後に可 | 既存ローカルデータがある場合は読み取り専用、書き込み・同期は停止 |
| `OfflineError` | ブラウザがオフライン、fetch失敗 | オンライン復帰時 | 既存データを表示し、オフライン状態を示す |
| `ProfileBootstrapError` | profiles行なし、取得失敗 | 第4.4.1節の再試行後、手動再試行で可 | DBを開かず、再試行（第4.4.1節）または設定異常を表示する |
| `MasterDataError` | 必須マスタ不足、取得失敗 | 可 | 既存ローカル／固定マスタで表示を継続し、状態を示す |
| `SyncRpcError` | `get_sync_changes` の通信／サーバー失敗 | 可 | カーソルを進めず、既存データを表示する |
| `SyncApplyError` | Dexie適用失敗、想定外の変更形式 | 同じ範囲から可 | 同期を中断し、データ削除はしない |
| `SyncAbortedError` | 同期中のログアウト／切替 | 新ユーザーで再実行 | エラーとして表示しない |
| `SessionAbortedError` | DBオープン中の切替 | 新ユーザーで再実行 | エラーとして表示しない |
| `IdempotencyConflictError` | 同じキーで異なる内容 | 自動再試行不可 | 下書きを保持し、競合状態を表示する |
| `PermissionError` | RLS／関数で拒否 | 同じ操作は不可 | 成功扱いせず、対象データへの権限がないことを表示する |
| `StorageError` | Dexie容量不足、VersionError、DB開けない | 原因により可 | 自動削除せず、復旧案内を表示する |
| `UnknownError` | 分類できない失敗 | 手動再試行のみ | 生の例外や秘密情報を表示しない |

## 9.2 トークンリフレッシュ失敗時

処理は次の順序とする。

1. 現在のSupabaseセッションと、最後に成功した認証確認状態を確認する。
2. アクセストークン期限切れなら、supabase-jsの自動更新結果を待つ。必要に応じて `refreshSession()` を1回だけ明示的に試みる。
3. 更新成功時は、現在のDB接続と画面を維持したまま、止まっていた同期を再開する。
4. 通信失敗の場合は `sessionUnverified` とし、ローカル読み取りだけを許可する。再試行はオンライン復帰、画面復帰、手動操作に限る。
5. リフレッシュトークン無効が返った場合は、セッション喪失としてteardownする。
6. teardown時は、フォーム側の下書き保存フックを先に呼び、下書きを保全する。
7. ログイン画面では「セッションの有効期限が切れました」と表示し、同じメールアドレスを初期入力として残してよい。トークンや詳細エラーは表示しない。

## 9.3 同期失敗時

- 既存のDexieデータは表示し続ける。
- 同期カーソルは、適用が完了したページまでだけ進める。未完了ページ以降は進めない。
- 次回同期は、保存済みの未完了サイクルがあればその `(cursor, R)` から再開する。前回サイクルが完了済みの場合は、第7.6節のとおり新規サイクルとして `(0, NULL)` から開始する（確定プロトコルの全件再取得方式であり、冪等な再適用で結果は一致する）。
- RPCエラー、ネットワークエラー、Dexie適用エラーを区別して状態へ記録するが、画面表示は利用者向けに要約する。
- 自動リトライは無限に行わない。オンライン復帰、画面復帰、手動同期、次回起動を再試行契機とする。
- 同期失敗を理由に、ローカルDBを初期化したり、サーバーへ再アップロードしたりしない。
- 同期の成否と書き込みの成否は分けて表示する。保存後同期だけが失敗した場合は「サーバーへ保存済み、同期は未完了」とする。

## 9.4 RPC／書き込みエラー時

| エラー | 扱い |
|---|---|
| 送信前の検証エラー | RPCを送らず、入力欄へ表示する。下書きは保持する |
| 通信開始前のオフライン | RPCを送らず、下書き保存として扱う |
| RPC実行中の通信切断 | 結果不明として扱う。同じキー・同じ内容でのみ再送する |
| サーバー検証エラー | 下書きを保持し、エラー項目を表示する。自動再送しない |
| RLS／所有者エラー | 成功扱いしない。下書きは保持するが、同じ内容の自動再送はしない |
| 冪等性キー競合 | 第7.7の競合状態へ移行する。自動で新キーを発行しない |
| 保存成功後の同期失敗 | 保存成功として扱い、下書きは破棄する。同期だけを再試行対象にする |
| 応答前にログアウト／切替 | 画面へ結果を反映しない。次回同じユーザーがログインした後の同期で確定状態を確認する |

## 9.5 画面表示方針

- 通信エラーは、画面全体をブロックするモーダルにしない。対象画面の上部バナー、状態表示、再試行ボタンで扱う。
- ローカルデータがある場合は即時表示し、背後で同期する。同期中であることと、古い可能性があることを区別できる表示にする。
- ローカルデータがない場合だけスケルトンを表示する。同期失敗時はスケルトンを続けず、空状態とエラーを表示する。
- 認証エラーだけは業務画面を表示できないため、ログイン画面へ戻す。
- エラー文言には、Supabaseの生メッセージ、SQL、URLパラメータ、トークン、ユーザーIDを含めない。
- 開発用診断情報が必要な場合は、秘密情報を除いたエラー分類と相関IDだけをコンソールへ出す。

## 9.6 P0-1のオフライン範囲との整合

| 状況 | P0-1 E4での扱い |
|---|---|
| 同期済みデータの閲覧 | 認証済みユーザーのDexieから読み取り専用で可能（ユーザー承認済み方針 1-3。第4.5節） |
| オフライン起動 | ローカルセッションがある場合に限り、第4.5節の読み取り専用表示を許可する |
| オフライン中の新規作成・編集・削除・同期 | 許可しない。操作を無効化し、オフラインであることを表示する |
| オンライン復帰後 | 認証状態の確認（profiles取得）を完了してから通常操作を許可する |
| レシピ／記録フォーム入力 | 下書きとしてDexieへ保存する（E6／E8で接続。下書きは未確定入力であり、確定保存ではない） |
| オフライン確定保存 | 行わない。オンラインになるまで下書きとして保持する |
| 同期 | オンライン復帰後に手動または自動契機で実行する |
| オフライン編集の後日送信 | P0-3の範囲。E4では行わない（上記の読み取り専用表示はその前倒しではない） |
| 競合解決 | P1の範囲。E4では行わない |

---

## 10. E1画面との接続範囲と後続工程への影響

## 10.1 App構成の移行方針

現行の `App.tsx` は、起動直後からモック `StoreProvider` と4タブを表示する。E4では次へ変更する。

```text
App
  ├─ 設定不足: ConfigurationErrorScreen
  ├─ Auth初期化中: BootstrapScreen
  ├─ 未認証: LoginPage
  └─ 認証済み: UserDataProvider
      └─ AuthenticatedShell (key = uid)
```

- 認証済みシェルは、認証前にマウントしない。
- uidが変わったらシェルを新しいキーで作り直し、旧画面の状態を保持しない。
- 4タブの見た目と基本構成はE1を維持する。
- E4で実データ接続しないタブは、モックデータを表示せず、接続予定であることと同期状態が分かるプレースホルダにする。これは機能削除ではなく、実データとモックデータの混同を避けるための段階移行である。
- E1プロトタイプは、明示的なプロトタイプモードでのみ確認できるよう分離する。本番ビルドの既定値は実データモードとする。

## 10.2 画面別の接続範囲

| 画面 | E4 | 後続工程 |
|---|---|---|
| ログイン | 新規作成。マジックリンク、送信済み、エラー、コールバック処理 | Googleログインは後続工程、AppleログインはP2 |
| 初期化 | 新規作成。復元、プロフィール、DB、同期の進捗と再試行 | 大きな変更なし |
| Home | Dexie実データで3セクションを読み取り専用表示。同期状態を表示 | セクションカスタマイズと研究統計はP0-2／バックログ。詳細遷移はE5／E8で接続 |
| Recipesタブ | シェルとプレースホルダ。同期済み件数等の最小情報は表示可 | E5で一覧・詳細・検索・お気に入りを本番接続 |
| RecipeDetail | E4では本番接続しない | E5 |
| RecipeForm | E4では本番接続しない | E6。下書きと作成RPCを接続 |
| VersionHistory | E4では本番接続しない | E7 |
| Cooking historyタブ | シェルとプレースホルダ | E8で一覧・詳細を本番接続 |
| RecordForm | E4では本番接続しない | E8。下書きと作成RPCを接続 |
| RecordDetail | E4では本番接続しない | E8 |
| Settings | アカウント、認証状態、同期状態、手動同期、ログアウトを実接続 | E9で表示名編集、削除済み復元、ローカルデータ削除等を接続 |
| 削除済みレシピ | E4のSettingsでは本番表示しない | E9 |

### Settingsの同期状態説明

UI改善バックログにある「Settingsの同期状態説明を現在の工程に合わせて修正」は、E4でダミー文言を実状態へ置き換えることで前倒しに対応する。ただし、Settings全体の完成はE9であり、E4でバックログ項目全体を完了扱いにしない。

## 10.3 既存モックストアへの影響

- `src/store.tsx` のインターフェースを、無理に非同期Dexieへ合わせない。モックストアはプロトタイプ専用として残し、本番画面は新しいRepository／Contextを使う。
- E5以降の画面移行では、画面ごとにモックストア依存を取り除く。全画面をE4で一斉に置換しない。
- モックの `localStorage` データは移行しない。理由は、認証ユーザーの所有情報がなく、IDやrevisionもサーバーの正本と対応しないためである。
- 本番モードでは、モックデータが空表示の代わりに出ることはない。

## 10.4 後続工程との接続点

| 工程 | E4から引き継ぐもの |
|---|---|
| E5 | UserDataContext、Repository、Dexie購読、直接更新後の同期要求 |
| E6 | WriteCommands、下書きの書き込み意図、作成系RPC、保存後同期 |
| E7 | 認証済みSyncClient、`set_current_version` の世代ガード |
| E8 | WriteCommands、調理記録作成RPC、下書き、スナップショット読み取り |
| E9 | プロフィール、ログアウト、同期状態、`deleteLocalData`、削除済みデータのRepository読み取り |
| E10 | 認証、同期、エラー、実機PWAを含む全体テスト観点 |

---

## 11. 実装計画

実装は次の順序で行う。各ステップの完了条件を満たしてから次へ進む。DBマイグレーションは計画に含めない。実装中にDB／RLS／関数の変更が必要と分かった場合は、その時点で作業を止め、理由と影響範囲を報告して別途承認を得る。

### E4-0: 設定と前提の確認

**作業**

- Supabase AuthのSite URL、Redirect URLs、Email Providerを確認する。
- Magic LinkテンプレートをTokenHash方式（第3.6.1節）へ変更し、既定のConfirmationURL方式のままではないことを確認する。
- オーナーのメールアドレスが、Supabase標準SMTPの送信許可対象（Organization Teamに属する事前承認済みメールアドレス）であることを確認する（第13.4節）。
- GitHub Pages側のビルド環境変数の受け渡し方法を確認する。
- Google Providerは無効であることを確認し、後続工程の作業として切り分ける。
- テストユーザーA／Bと、テストデータの扱いを確認する。
- 第3.9節の手順で、新規登録を無効化したまま、Dashboard の管理機能で初回アカウント（オーナー）を作成し、マジックリンクログインと閉鎖状態を検証する。新規登録の一時開放は行わない。

**成果物**

- Auth設定チェックリスト（新規登録が閉じられていることを含む）。
- ローカル／本番の接続設定手順。
- 未設定項目の一覧。

**完了条件**

- ローカルと本番のRedirect URLがSupabaseへ登録されている。
- anonキーで業務データへアクセスできないことを確認している。
- 初回アカウントが Dashboard で作成され（トリガーによる `profiles`／`user_sync_state` の初期化を含む）、新規登録が無効のままの状態で、既存ユーザーがマジックリンクでログインできることを確認している。
- オーナー宛先が標準SMTPの許可対象でない場合は、実メール送信を伴うE4-8の完了条件を保留し、SMTP導入案を別途提示して承認を得る（第13.4節）。許可対象であっても、2通／時の上限を超える連続試験は行わない。

### E4-1: Supabaseクライアントと認証状態基盤

**作業**

- `src/data/supabase.ts` にPKCE（`flowType: 'pkce'`、`detectSessionInUrl: false`）、保存キーを明示する。
- 設定不足を例外ではなく画面表示可能な状態として扱う。
- 認証状態、初期化状態、エラー分類を `src/auth/` に定義する。
- テスト用にクライアントを差し替えられる構造にする。

**成果物**

- 認証クライアント。
- 認証状態型とエラー変換。

**完了条件**

- 設定不足時にモック画面が表示されない。
- トークンや秘密情報がログへ出ない。
- 認証状態機械の単体テストが通る。

### E4-2: ログイン画面とコールバック

**作業**

- LoginPageを作成する。
- マジックリンク送信、送信済み、再送、エラー表示を実装する。
- GoogleボタンはE4では実装しない（後続工程でProvider有効化とともに追加する）。
- 第3.6節のTokenHashコールバック処理（`token_hash` の検出・URLからの除去・`verifyOtp`）と、未対応パラメータの検出・除去を行う。
- ログイン成功後はHomeへ進める。

**成果物**

- ログイン画面。
- 認証エラー表示。

**完了条件**

- マジックリンクの送信と戻りがローカル環境で確認できる。
- 期限切れ／無効リンクでログイン画面へ戻り、再送できる。
- 未認証時に業務画面が一切表示されない。

### E4-3: AuthOrchestratorと初期化シーケンス

**作業**

- `getSession()` とAuthイベントを一本化する。
- profiles取得、 `switchUser` 、 `openUserDb` を順に接続する。
- 初期化世代とin-flight管理を実装する。
- ログアウトとユーザー切替のteardownを実装する。
- StrictModeの二重Effectでも多重初期化しないようにする。

**成果物**

- AuthProvider／AuthOrchestrator。
- UserDataContextの生成と破棄。

**完了条件**

- 再読み込み後にセッションとデータが復元される。
- A→B切替で旧接続が閉じ、BのDBだけが開く。
- 初期化中の切替・ログアウトで旧結果が反映されない。

### E4-4: マスタ、初回同期、実データHome

**作業**

- `fetchMasters` と `putMasters` を世代ガード付きで接続する。
- SyncControllerを作成し、初回同期を一本化する。
- RepositoryとDexie購読Hookを作成する。
- HomeをDexie実データの読み取り専用表示へ置き換える。
- ローカルデータがある場合は即時表示し、同期状態を併記する。

**成果物**

- SyncController。
- ReadRepository。
- 実データHome。

**完了条件**

- ログイン後にサーバーのデータがDexieへ入り、Homeへ表示される。
- 再読み込み時はローカルデータが先に表示され、背後で同期される。
- 同期失敗時も既存データが消えず、再試行できる。

### E4-5: 同期契機とSettingsのアカウント接続

**作業**

- 画面復帰、フォーカス、オンライン復帰、手動同期をSyncControllerへ接続する。
- Settingsへアカウント情報、同期状態、手動同期、ログアウトを実装する。
- 同期状態のダミー文言を実状態へ置き換える。
- E9項目をE4のSettingsへ混ぜない。

**成果物**

- 同期契機の配線。
- Settingsのアカウント／同期セクション。

**完了条件**

- 手動同期と自動契機で同期が二重実行されない。
- ログアウトがSettingsから正しく行える。
- 同期状態が実際の結果と一致する。

### E4-6: WriteCommandsと下書きの書き込み意図

**作業**

- 作成系RPCの共通呼び出しを実装する。
- 冪等性キーと正規化ハッシュを下書きへ保持できるよう拡張する。
- 保存後同期、結果不明時の再送、キー競合の扱いを実装する。
- テストユーザーで実RPCを検証する。フォームUIは接続しない。

**成果物**

- WriteCommands。
- 下書きの書き込み意図型。
- 書き込み連携テスト。

**完了条件**

- テストユーザーの作成RPCが成功し、後続同期でDexieへ反映される。
- 同じキー・同じ内容の再送で二重作成されない。
- 同じキー・異なる内容で自動再送されず、競合として扱われる。

### E4-7: 自動テストとライブテスト

**作業**

- 認証状態機械、初期化競合、実Dexie、ライブ同期のテストを追加する。
- E3の既存テスト79件＋28件を回帰として実行する。
- E2の認証付きテストのうち、E4のクライアント経路で再確認すべき項目を実施する。

**成果物**

- E4テストスクリプト。
- テスト結果記録。

**完了条件**

- 第12章の必須テストが成功し、未実施項目が理由付きで記録されている。
- 他ユーザーのデータ混入がゼロである。
- ビルドが成功する。

### E4-8: Pages公開と実機確認

**作業**

- GitHub Actionsのビルドへ `VITE_SUPABASE_URL` と `VITE_SUPABASE_ANON_KEY` を渡す。
- 設定不足のビルドを公開しないよう、ワークフロー側で検証する。
- Pagesへデプロイし、本番URLでマジックリンクを確認する。
- iPhoneのSafariとホーム画面アプリ、PCブラウザで確認する。

**成果物**

- 公開済みE4。
- 実機確認記録。
- チャッピー宛レビュー報告。

**完了条件**

- 本番URLで未認証→ログイン→Homeの導線が動く。
- iPhoneのホーム画面アプリでログイン状態とデータが扱える。問題がある場合は、第14.3節 #1（リンクを開くブラウザ文脈とセッション保存先）の実機確認課題として未完了扱いにする。

### 後続工程（E4の範囲外）: Googleログインの有効化

**作業**

- ユーザーがGoogle Cloudの設定を行う（第3.3節）。
- Supabase AuthのGoogle ProviderへClient ID／Secretを登録し、有効化する。
- 第3.9.3節のとおり、新規登録を閉じた状態でGoogle経由の新規ユーザーが作成されないことを確認する。
- ログイン画面へGoogleボタンを追加し、E4と同じ初期化導線で確認する。
- 第3.3.1節の同一メールアドレス問題を実測し、扱いを確定させる。

**完了条件**

- 第1.4節「後続工程」の条件を満たす。

### 依存関係

```text
E4-0 設定確認
  -> E4-1 クライアント／状態基盤
  -> E4-2 ログイン画面
  -> E4-3 初期化オーケストレーション
  -> E4-4 マスタ／同期／Home
  -> E4-5 同期契機／Settings
  -> E4-6 書き込み基盤
  -> E4-7 テスト
  -> E4-8 公開／実機
  （E4完了）
  -> 後続工程: Googleログインの有効化（ユーザーのGoogle Cloud設定が前提）
```

Google Cloud作業はユーザーが任意の時期に行ってよいが、Googleログインの有効化はE4完了後の後続工程として扱い、E4の進行・完了判定には影響させない。

---

## 12. テスト計画

## 12.1 テストの層

| 層 | 対象 | 実行方法 |
|---|---|---|
| 単体テスト | 認証状態機械、エラー変換、初期化の重複防止、世代ガード | モックSupabaseクライアントとスタブ |
| 実Dexieテスト | DBオープン競合、下書き、カーソル、マスタ、切替 | fake-indexeddb上の実 `RecipeDb` |
| API／ライブテスト | RLS、RPC、同期、冪等性、プロフィール | 東京プロジェクトのテストユーザーA／B |
| ブラウザテスト | ログイン画面、コールバック、再読み込み、オフライン表示 | ローカル／Pages、ブラウザ |
| 実機テスト | iPhone Safari、ホーム画面PWA、PC | ユーザー操作を含む手動確認 |

## 12.2 既存テストとの関係

| 既存項目 | E4での扱い |
|---|---|
| E3検証79件＋28件 | 全件を回帰テストとして実行し、成功を維持する |
| E2動作テスト64項目中63成功 | DB／APIの結果は前提とする。E4ではクライアント経路で関係する項目だけを再確認する |
| DEL-07 | 未実施のまま維持する。E4では実施しない。将来、テスト専用DBで削除イベント記録の失敗とロールバックを確認する |
| テストユーザー／テストデータ | 開発中は残置する。E4テストでも専用テストユーザーを使う |
| 旧ムンバイプロジェクト | 保留したまま触らない |
| 認証付きライブ同期 | E4で初めてアプリの実経路として実施する |

## 12.3 認証テスト

| ID | ケース | 期待結果 |
|---|---|---|
| AUTH-01 | 未認証でアプリを開く | ログイン画面だけが表示され、モック／業務データは表示されない |
| AUTH-02 | 無効なメール形式で送信する | Supabaseへ送らず、入力エラーが表示される |
| AUTH-03 | マジックリンクを送信する | 送信済み状態になり、対象メールと再送導線が表示される |
| AUTH-04 | 有効なマジックリンクを開く | セッションが確立し、profiles取得、DB接続、初回同期を経てHomeが表示される |
| AUTH-05 | 期限切れ／使用済みリンクを開く | 業務画面は表示されず、ログイン画面で再送を案内する |
| AUTH-06 | （後続工程）Googleログインを行う | Google同意後、アプリへ戻り、Homeが表示される。E4では実施しない |
| AUTH-07 | （後続工程）Googleログインをキャンセルする | セッションは作られず、ログイン画面へ戻る。E4では実施しない |
| AUTH-08 | ログイン後に再読み込みする | セッションが復元され、同じユーザーのHomeが表示される |
| AUTH-09 | アクセストークン更新を跨いで利用する | DB再接続や画面再構築なしに利用を継続できる |
| AUTH-10 | リフレッシュトークン無効状態で起動する | Dexieと下書きを残し、ログイン画面へ戻る |
| AUTH-11 | ログアウトする | DB接続が閉じ、認証済み画面が破棄され、ログイン画面へ戻る |
| AUTH-12 | ログアウト後に同じユーザーで再ログインする | 既存Dexieとカーソル、下書きを使って再開できる |
| AUTH-13 | Aでログイン中にBのセッションへ切り替える | Aの画面・DB・同期が破棄され、Bのデータだけが表示される |
| AUTH-14 | Authイベントが重複して届く | 初期化、DBオープン、初回同期が二重実行されない |
| AUTH-15 | コールバックURLを再読み込み／再利用する | 二重初期化や不正な画面遷移が起きない |
| AUTH-16 | 設定不足のビルドを開く | モックへフォールバックせず、設定エラーを表示する |
| AUTH-17 | 新規登録を閉じた後、未登録のメールアドレスでマジックリンクを要求する | 新規ユーザーは作成されず、ログインできない。既存ユーザーは引き続きログインできる（第3.9節） |
| AUTH-18 | profiles取得が失敗し続ける状態で初期化する | 第4.4.1節の回数・間隔で再試行が終了し、`bootstrapError`（再試行／ログアウト導線）になる。無限リトライにならず、DBは開かれない |

## 12.4 初期化・Dexieテスト

| ID | ケース | 期待結果 |
|---|---|---|
| BOOT-01 | profilesが存在するユーザーで初期化する | profiles確認後にだけDBが開く |
| BOOT-02 | profilesが存在しないユーザーで初期化する | DBを開かず、設定異常として扱う。クライアントからprofilesを作らない |
| BOOT-03 | profiles取得が通信失敗する | DBと同期を開始せず、再試行できる |
| BOOT-04 | Aのprofiles取得中にBへ切り替える | AのDBは開かず、Bだけが初期化される |
| BOOT-05 | AのDBオープン中にログアウトする | Aの接続は登録されず、DBは閉じられる |
| BOOT-06 | AのDBオープン中にBを登録する | Bの接続が維持され、Aの接続は登録されない |
| BOOT-07 | マスタ取得に失敗し、既存マスタがある | 既存マスタで表示を継続し、同期状態へ反映する |
| BOOT-08 | マスタ取得に失敗し、Dexieも空である | 固定マスタでラベル表示を継続し、サーバーマスタ未取得と分かる |
| BOOT-09 | 必須マスタコードが欠けた応答を受ける | 既存マスタを上書きしない |
| BOOT-10 | Dexieが削除された状態でログインする | 空DBから同期し、サーバーデータを復旧する。下書き喪失を成功扱いしない |
| BOOT-11 | DexieのVersionErrorが発生する | DBを自動削除せず、復旧案内を表示する |

## 12.5 ライブ同期テスト

| ID | ケース | 期待結果 |
|---|---|---|
| LIVE-01 | 空のテストユーザーで初回ログインする | マスタが入り、カーソルがRまで進み、Homeは空表示になる |
| LIVE-02 | サーバーに既存データがある状態で初回ログインする | 同期後にDexieとHomeへ同じデータが表示される |
| LIVE-03 | AとBでそれぞれログインする | 各ユーザーのDexieと画面には自分のデータだけが入る |
| LIVE-04 | 200件を超える変更を用意し、複数ページ同期する | 上限Rが維持され、欠落・重複がない |
| LIVE-05 | 調理方法／タグの付け替えによる削除イベントを同期する | 正しい行だけが削除され、監査ログが重複しない |
| LIVE-06 | 同期途中で通信を切断する | 適用済みページまでだけカーソルが進み、再試行で完了する |
| LIVE-07 | 同期中にログアウトする | 応答はDexieへ適用されず、カーソルも不当に進まない |
| LIVE-08 | 同期中にAからBへ切り替える | Aの同期は破棄され、BのDBへ書き込まれない |
| LIVE-09 | オフラインで起動し、同期済みデータを見る | 読み取り専用で表示され、同期は失敗扱いのまま暴走しない |
| LIVE-10 | オフライン後にオンラインへ復帰する | 認証再確認と同期が実行される |
| LIVE-11 | 画面復帰とフォーカスを連続発生させる | 同期は単一実行に集約される |
| LIVE-12 | 手動同期を連打する | 並行実行されず、必要なら終了後に1回だけ再実行される |
| LIVE-13 | サーバー側に変更がない状態で新規サイクルを再実行する | 第7.6節の全件再取得方式で再適用されても、Dexieの内容が同一に保たれ、欠落・重複がない。あわせて実データ量に対する通信量と所要時間を記録する |
| LIVE-14 | 同期サイクルの途中で失敗させ、次回同期する | 保存済み `(cursor, R)` から再開し、Rを取り直さずに完了する（第7.6.2節） |
| LIVE-15 | 同一ユーザーの2タブから同時に同期を開始する | カーソルの不整合、同期失敗、データ欠落が発生しない。データ層レベルでは E4 設計段階で先行検証済み（第4.7節、全18項目成功）。本ケースでは実ブラウザの2タブで再確認する。問題が見つかった場合は実装を独断で変更せず、原因と対策案を報告する |

## 12.6 書き込み基盤テスト

| ID | ケース | 期待結果 |
|---|---|---|
| WRITE-01 | テストユーザーで `create_recipe` を呼ぶ | サーバーへ作成され、保存後同期でDexieへ反映される |
| WRITE-02 | 作成直後のrevisionを確認する | クライアントが1と仮定せず、サーバー返却値／同期値を正とする |
| WRITE-03 | RPC成功直後に通信を切り、保存後同期を失敗させる | 保存成功と同期未完了が区別され、再送で二重作成されない |
| WRITE-04 | 結果不明の作成を同じキー・同じ内容で再送する | 前回結果が返り、二重作成されない |
| WRITE-05 | 同じキー・異なる内容を送る | 冪等性競合として扱い、自動で新キーを発行しない |
| WRITE-06 | オフラインで書き込みを試みる | RPCを送らず、下書きとして保持される |
| WRITE-07 | BのリソースをAのセッションで操作する | RLS／関数で拒否され、成功扱いにならない |
| WRITE-08 | 直接UPDATEで対象行が0件になる | 成功扱いせず、対象なし／権限なしとして扱う |

## 12.7 RLS・セキュリティテスト

| ID | ケース | 期待結果 |
|---|---|---|
| SEC-E4-01 | anonキーだけで業務テーブルを読む | 読めない |
| SEC-E4-02 | anonキーだけでマスタを読む | 読めない |
| SEC-E4-03 | anonキーだけで作成系RPCを呼ぶ | 実行できない |
| SEC-E4-04 | AのJWTでBのprofilesを読む | 読めない |
| SEC-E4-05 | AのJWTでBのレシピ／記録を読む | 読めない |
| SEC-E4-06 | ビルド成果物を検索する | service_roleキー、管理用アクセストークンが含まれていない |
| SEC-E4-07 | エラー表示とコンソールを確認する | トークン、認証URL、他ユーザーのIDが表示されない |
| SEC-E4-08 | ログイン画面の送信を繰り返す | レート制限時に適切に止まり、無限送信しない |

## 12.8 実機・表示テスト

| ID | ケース | 期待結果 |
|---|---|---|
| UI-E4-01 | PCブラウザでログイン→Home | 導線が完了し、レイアウトが崩れない |
| UI-E4-02 | iPhone Safariでマジックリンクログイン | 同じブラウザ文脈でログインが完了する |
| UI-E4-03 | iPhoneホーム画面アプリでログイン導線を使う | セッションが確立し、Homeが表示される。メール／OAuthが別文脈で開く場合は結果を記録し、完了判定へ反映する |
| UI-E4-04 | iPhoneホーム画面アプリを再起動する | セッションとDexieデータが復元される |
| UI-E4-05 | ローカルデータがある状態で起動する | スケルトンで隠し続けず、既存データを先に表示する |
| UI-E4-06 | ローカルデータがない状態で同期失敗する | 空状態と同期エラーが表示され、再試行できる |
| UI-E4-07 | 同期中、成功、失敗、オフラインの各状態を見る | 状態表示が実際の処理と一致する |
| UI-E4-08 | オフライン状態で画面を操作する | 既存データは読み取り専用で表示され、作成・編集・削除・同期の操作は無効化される。オンライン復帰後は認証確認を経て通常操作に戻る（第4.5節） |
| UI-E4-09 | マジックリンクURLを開く | token_hash／typeを一度だけ処理し、URLから認証情報を除去する |
| UI-E4-10 | token_hash欠落・重複・type不正のURLを開く | verifyOtpを呼ばずログイン画面へ安全に戻る。秘密値を表示・記録しない |
| UI-E4-11 | 使用済み／期限切れTokenHashのURLを開く | セッションを作らず再送案内を表示する |
| UI-E4-12 | callback中に再読み込み／Authイベント重複 | 古いTokenHashを再使用しない。永続化済みセッションがあれば通常初期化へ進み、なければログイン画面でリンク再送を案内する。いずれの場合も `verifyOtp` の自動二重実行、bootstrapの重複、Dexieの二重切替を発生させない |
| UI-E4-13 | メールリンクが事前スキャンで消費済み | ログイン失敗を明示し、再送で復旧できる。自動で別方式へ切り替えない |
| UI-E4-14 | ローカル開発URLでメールリンクを要求する | RedirectToがlocalhostの許可済みルートとなり、ローカルアプリへ戻る |
| UI-E4-15 | GitHub Pages本番URLでメールリンクを要求する | RedirectToが `/recipe-lab/` のルートとなり、404にならない |
| UI-E4-16 | 通常起動時の購読・セッション取得順序 | `onAuthStateChange` 購読開始後に `getSession()` が呼ばれ、並行開始されない。`INITIAL_SESSION` との競合時もbootstrapは一度だけ |
| UI-E4-17 | callback URLにアプリ用クエリとhashが含まれる | `token_hash` と `type` のみ除去し、その他のクエリ、pathname、base path、hashを保持する |
| UI-E4-18 | callback時の初期化順序 | `verifyOtp` 完了前にAuthイベント購読、`getSession()`、bootstrapが開始されない |
| UI-E4-19 | URL queryに `access_token`／`refresh_token`／`code` がある | 該当パラメータをURLから除去し、未対応callbackとして扱う。認証処理・`verifyOtp`・OAuth code交換を実行しない。既存セッションがなければログイン画面へ戻る |
| UI-E4-20 | URL hashに `access_token`／`refresh_token`／`code` がある | 該当パラメータをURLから除去し、未対応callbackとして扱う。通常のアプリ用hashは保持する |
| UI-E4-21 | Magic Link用パラメータと未対応認証パラメータが同時にある | 未対応callbackとして拒否し、`verifyOtp` を呼ばない。すべての認証秘密パラメータをURLから除去する |
| UI-E4-22 | `#access_token=...&refresh_token=...` 形式のfragment | 認証パラメータsegmentをすべて除去し、通常hashが残らなければfragmentを空にする |
| UI-E4-23 | `#/recipes` 等の通常ルーターパス | hashを変更せず保持する |
| UI-E4-24 | `#section=top&access_token=...` 形式のfragment | 認証パラメータsegmentだけ除去し、`section=top` を保持する |
| UI-E4-25 | Queryとfragmentの両方に未対応認証パラメータがある | 両方から該当segmentを除去し、認証処理を実行しない |
| UI-E4-26 | fragment内に認証パラメータが重複している | 該当segmentをすべて除去し、値をログ等へ出さない |

UI-E4-09〜26 は TokenHash 方式（第3.6節）のコールバック処理に関するケースである。既存のiPhone Safari／ホーム画面アプリ実機テストは維持し、PKCE verifierの共有確認ではなく、TokenHash検証・セッション確立・URL除去を確認する。

## 12.9 テストデータと記録

- テストには、東京プロジェクト内の専用テストユーザーA／Bを使う。
- テストユーザーの認証情報や実IDを公開リポジトリの文書へ記載しない。結果記録では「テストユーザーA／B」と匿名化する。
- テストデータは開発中は残置し、リリース前に整理する。
- 実ユーザーのメールアドレスでテストする場合は、ユーザー本人の操作と明示的な合意がある場合だけ行う。
- DEL-07はE4テストへ含めず、未実施のまま管理する。

---

## 13. 前提・ユーザー作業・責任分担

## 13.1 前提

- E2のDB、RLS、関数、トリガーは適用済みであり、E4では原則として変更しない。
- E3のデータ層はレビュー修正と最終競合対応まで完了している。
- SupabaseプロジェクトはTokyoプロジェクトを使う。
- アプリの公開先はGitHub Pagesであり、独自ドメインは使わない。
- 初期利用者は1人だが、認証とRLSによる分離は複数ユーザー前提で正しく実装する。
- テストユーザーとテストデータは開発中残置する。
- 旧ムンバイプロジェクトは保留し、E4では使わない。

## 13.2 作業分担

| 作業 | ユーザー | シロ | 備考 |
|---|---|---|---|
| Google Cloudプロジェクト作成 | 主担当 | 手順案内 | 後続工程の作業。ユーザーのGoogleアカウントで所有する |
| OAuth同意画面の設定 | 主担当 | 設定値の確認 | 後続工程の作業。追加権限は要求しない |
| Google OAuthクライアント作成 | 主担当 | 必要値の案内 | 後続工程の作業。Redirect URIはSupabaseのcallback |
| Google Client ID／SecretをSupabaseへ入力 | 主担当 | 入力有無と動作確認 | 後続工程の作業。秘密値をチャットやGitHubへ送らない |
| Supabase Site URL／Redirect URLs設定 | 確認 | 主担当または共同確認 | Management API／Dashboardで設定する |
| 初回アカウント（オーナー）の作成 | 主担当 | 手順案内と結果確認 | Dashboard の Add user で作成する（第3.9.2節）。新規登録の一時開放は行わない |
| Email Provider確認 | 確認 | 主担当 | 標準メール送信を初期利用する（第13.4節の制約確認を含む） |
| GitHub Variablesの設定 | 必要に応じて主担当 | ワークフロー変更と確認 | 対象はURLとanonキーだけ |
| Authコード実装 | レビュー／承認 | 主担当 | 本書の承認後に開始する |
| テストユーザーでの自動テスト | 不要 | 主担当 | 認証情報は公開文書へ残さない |
| 実メールへのマジックリンク確認 | 主担当 | 結果確認 | ユーザーの実メールを使う場合だけ |
| Googleログイン実機確認 | 主担当 | 結果確認 | 後続工程の作業。本人のGoogleアカウント操作が必要 |
| iPhoneホーム画面アプリ確認 | 主担当 | 結果確認と切り分け | PWA文脈の問題があれば未決事項として扱う |
| 設計レビュー | 最終承認 | 修正対応 | ChatGPTレビュー結果を反映する |

## 13.3 GitHub Pagesの環境変数

現在、アプリは `import.meta.env.VITE_SUPABASE_URL` と `import.meta.env.VITE_SUPABASE_ANON_KEY` を必要とする。ローカルの `.env` はGitHubへpushされないため、Pagesのビルドでは別途値を渡す必要がある。

E4では次を標準とする。

- GitHub Repository Variablesに `VITE_SUPABASE_URL` と `VITE_SUPABASE_ANON_KEY` を登録する。
- GitHub Actionsのビルドステップで、この2値を環境変数として渡す。
- どちらか欠けている場合は、ビルドを失敗させる。未設定のアプリを公開しない。
- anonキーはブラウザへ埋め込まれる公開キーであり、秘匿性ではなくRLSで安全性を担保する。
- service_roleキーと管理用アクセストークンは、フロントエンド用Variables／Secretsのどちらにも登録しない。

## 13.4 メール送信の運用前提

### 13.4.1 Supabase標準SMTPの制約（2026-12-09時点の公式仕様）

- 標準SMTPは本番運用向けではなく、プロジェクトのOrganization Teamに属する事前承認済みメールアドレスにのみ送信する。
- 現行の標準送信レート制限はプロジェクト全体で2通／時。変更される可能性があり、SLAもない。
- オーナーのメールアドレスがOrganization Teamの許可対象であることをE4-0で確認する。許可対象外なら標準SMTPで実メールログインは成立しない。
- 一般のメールアドレスへ継続的に送信する、または標準SMTPの制限を超える場合はカスタムSMTPまたはSupabase Send Email Hook等が必要になる。
- SMTP事業者の選定、アカウント作成、認証情報登録、独自ドメイン設定は本書の承認範囲外。ChatGPT／シロが独断で行わない。必要になった時点で費用・個人情報・運用負荷を比較し、ユーザー承認を得る。

### 13.4.2 E4-0での判定

1. オーナー宛先がOrganization Teamの許可対象か確認する。
2. 許可対象でない場合、実メール送信を伴うE4-8の完了条件は保留する。SMTP導入案を別途提示し、承認を得る。
3. 許可対象であっても、2通／時の上限を超える連続試験は行わない。
4. テンプレート編集とSMTP設定は別作業である。TokenHashテンプレートの設定だけを理由にカスタムSMTPを追加しない。

未確認事項:

- オーナーのメールアドレスが実際にOrganization Teamの許可対象かどうかは、本書の作成時点では未確認である。E4-0で確認する。
- ホスティング版Supabaseでメールテンプレートを編集する際にカスタムSMTPが前提になるかどうかは、2026-12-09の事実確認で開いた公式ドキュメントの範囲では明記を確認できなかった。本プロジェクトはカスタムSMTP未設定のため、E4-0のDashboard実操作時に確認する（編集できない場合はSMTP設定が先行作業になる）。

---

## 14. 決定済み事項と未決事項

### 14.1 ユーザー承認により決定済みの事項（2026-12-08）

v1.0で未決事項としていた次の4点は、ユーザーの承認により決定済みとなり、本書の設計へ反映した。実装開始のブロッカーではなくなっている。

| 項目 | 決定内容 | 反映先 |
|---|---|---|
| ログイン方式 | E4ではメールログイン（マジックリンク）を先行実装する。Googleログインは認証基盤が安定した後の後続工程とし、E4の実装範囲に含めない | 第1.4節、第3.3節、第3.7節、第11章 |
| 新規登録 | 初期アカウントの作成後は新規登録を閉じる。初回アカウント作成の手順を明記し、公開状態のまま誰でも作成できる状態にしない。将来のGoogle追加時もこの制限と矛盾させない。なお作成方式は v1.2 で、Dashboard の管理機能で作成し新規登録は無効のまま（一時開放なし）に確定した | 第3.9節 |
| オフライン時の表示 | 端末内の既存データの読み取り専用表示を許可する。新規作成・編集・削除・同期は許可しない。オンライン復帰後に認証状態を確認してから通常操作を許可する。P0-3の前倒しではない | 第4.5節、第9.6節 |
| ログアウト | 現在使用している端末のみを対象とし、他端末へ影響させない。ローカルデータは削除しない。ログアウト後は認証が必要な画面・操作を利用できない | 第3.8節、第8.1節 |

### 14.2 後続工程へ引き継ぐ課題

| 項目 | 内容 | 扱う時期 |
|---|---|---|
| 同じメールアドレスでGoogleとメールログインを使った場合のuid | 別uidになる可能性がある。メールアドレスの一致だけでは自動統合せず、連携には本人確認を伴う明示的手順が必要（第3.3.1節） | 後続工程（Googleログイン有効化時）に実測して確定 |

### 14.3 残る未決事項

次は、推奨案は示すが本書だけで確定扱いにしない事項である。

| # | 項目 | 推奨案 | 影響 | 決定期限 |
|---|---|---|---|---|
| 1 | iPhoneホーム画面アプリでリンクを開くブラウザ文脈 | TokenHash＋verifyOtp方式を採用し、Safari／ホーム画面アプリで実機確認する | verifyOtpはPKCE verifierを別文脈から共有する必要がないが、PWAがどの文脈で開くか、セッション保存先が期待どおりかは実機依存である | E4-8 |
| 2 | プロフィールの表示名初期値 | `profiles.display_name` がNULLなら「未設定」とし、外部サービスの氏名を自動転記しない | 個人情報を推測でコピーしない。表示名編集はE9で扱う | E4-4実装前 |
| 3 | 複数タブの協調 | E4では専用ロックやBroadcastChannelを追加しない | 同一ユーザーの同期が重なる可能性は残るが、冪等性で吸収する。別ユーザー切替は世代ガードで防ぐ。データ層レベルの同時実行テストは実施済みで、カーソル不整合・データ欠落は発生しなかった（第4.7節）。実ブラウザ2タブ確認を LIVE-15 で行う | 実装開始前 |
| 4 | メール送信基盤 | 開発確認は標準SMTPの許可宛先内で行い、一般利用前にカスタムSMTP等を導入するか判断する | 標準SMTPはTeam宛先限定・2通／時・SLAなし。宛先が許可対象外ならE4-8は保留する（第13.4節） | E4-0／E4-8 |
| 5 | Authセッション保存先 | supabase-js標準のlocalStorageを使う | GitHub PagesではCookie基盤を追加できない。XSS時はトークンも影響を受けるため、外部スクリプトを入れない等の方針を維持する | 実装開始前 |

### 実装開始の条件

v1.0のブロッカー4点は第14.1節のとおり解消した。実装開始の条件は第16章のとおり、本書（v1.4）の再レビューとユーザー承認を含む7条件である。第14.3節の #1 は実機でしか確定できないため、E4-8の完了条件として管理する。

---

## 15. リスクと対策

| リスク | 影響 | 対策 |
|---|---|---|
| Auth初期化とDBオープンの競合 | 旧ユーザーのDB登録、画面混入 | Auth初期化世代＋SessionManager世代の二段階ガード、E3の二重防御を維持する |
| Authイベントの重複 | 二重初期化、二重同期 | uid／世代単位のin-flight管理、イベント処理の直列化 |
| トークン更新ごとの再初期化 | 画面リセット、同期中断 | uidが同じ `TOKEN_REFRESHED` では再構築しない |
| iPhoneの起動文脈差 | 認証後のセッションが期待したアプリ文脈に保存されない | TokenHash＋verifyOtp方式ではPKCE verifierの文脈一致は不要だが、Safari／ホーム画面アプリの実機テストを完了条件にする。失敗時は方式を無断変更せず再レビューする |
| GitHub Pagesへ未設定ビルドを公開 | ログイン不能、モック表示との混同 | ビルド時env必須化、設定不足時は専用画面、モックへフォールバックしない |
| 公開ログイン画面からの無制限アカウント作成 | リソース消費、想定外ユーザー | 新規登録は無効のままとし、ユーザーは Dashboard の管理機能でのみ作成する（第3.9節）。一時開放も行わない |
| 同期の全件再取得方式 | 新規サイクルのたびに現在の全データ量に比例した通信・処理が発生する。削除イベントは無期限保持のため累積する（第7.6.3節） | 承認済みv2.5プロトコルを変更しない。E4では実測し、問題があればE4の範囲外の設計課題として別途報告する |
| 同期と書き込みの競合 | 古い画面結果の反映、二重送信 | SyncControllerの単一実行、WriteCommandsの冪等性、世代ガード |
| Dexieの容量・破損 | ローカル表示や下書きの喪失 | 自動削除しない。サーバーデータは同期で復旧し、下書き喪失は明示する |
| メール到達性・送信制限 | マジックリンクが使えない | E4ではメールログインのみのため、到達性を実機で確認する。独自SMTPは無断で追加せず、別途判断する。Googleログインは後続工程で追加する |
| Googleとメールで別uidになる | データが分かれる | 後続工程の課題（第3.3.1節）。自動統合は行わず、後続工程で実測して扱いを確定する |
| TokenHashのURL・ログへの残留 | 認証秘密情報の漏えい | callback冒頭でURLから除去し、ログ・分析・画面へ出さない（第3.6節） |
| callback処理とAuthイベントの競合 | 二重認証、二重bootstrap | callback先行処理、初期化Promise、uid／世代単位のin-flight管理（第3.6.3節、第4.4節） |
| メールリンクの事前スキャン | ユーザーが開く前にTokenHashが消費される | 再送で復旧できることをテストする。頻発時はOTP方式を別途設計する |
| 標準SMTPの宛先・送信数制限 | メールが届かず実機テスト不能 | E4-0で宛先許可を確認する。上限超過や一般利用が必要ならSMTP案を別途承認する（第13.4節） |

---

## 16. 実装開始可否についての自己評価

### 評価

**条件付きで実装開始可能**と評価する。

理由:

- E2のDB／RLS／関数は実装・検証済みであり、E4に必要なサーバー側の土台が揃っている。
- E3の `SessionManager`、`openUserDb`、`SyncClient`、下書き、冪等性正規化は、E4の認証接続を前提に設計されており、新しい競合対策を別方式で作り直す必要がない。
- E1画面は存在するが、本番接続範囲をHomeとSettingsの一部に限定すれば、E5〜E9の工程を壊さず段階移行できる。
- E4に必要なDBマイグレーションは現時点では見当たらない。
- 認証、セッション復元、Dexie接続、初回同期、ログアウト、切替、エラー分岐、テスト観点は、本書で実装可能な粒度まで定義できている。

### 条件

E4実装を開始するには、次をすべて満たすこと。

1. 本書（v1.4）についてChatGPTの再レビューを受け、指摘が解消されている。
2. ユーザーがE4実装開始を明示承認している。
3. Supabase AuthのSite URL／Redirect URLsが設定されている。
4. Magic LinkテンプレートがTokenHash方式へ変更され、type=emailでverifyOtpする設計（第3.6節）と一致している。
5. Supabase標準SMTPを使う場合、オーナー宛先がOrganization Teamの許可対象であることを確認している。許可対象外ならSMTP方針の別途承認まで実メールテストを保留する。
6. GitHub Pagesビルドに必要なVITE_SUPABASE_URLとVITE_SUPABASE_ANON_KEYの受け渡し方法が確認されている。
7. service_roleキー、Management APIトークン等の秘密情報がフロントエンドや公開リポジトリへ入らないことを確認している。

本書の承認は **設計承認** であり、実装開始承認とは別である。実装開始は、ChatGPTレビュー後にユーザーが別途判断する。なお、v1.0のブロッカー4点はユーザー承認により決定済みである（第14.1節）。

### 実装中に止まる条件

実装中でも、次に該当した場合は独断で仕様変更せず、作業を止めて報告する。

- profiles行が通常の認証ユーザーで作られない等、E2の前提と異なる動作が見つかった。
- RLSまたは作成系関数の変更が必要になった。
- iPhoneホーム画面アプリでTokenHash方式の認証が成立せず、認証方式の変更が必要になった。
- E2トリガーが想定どおり動かないことが判明した。
- 後続工程でGoogleとマジックリンクの同一人物が別uidとなることが実測され、アカウント統合の要否判断が必要になった（E4の期間中は発生しない）。
- E1画面の承認済み機能を削らなければ接続できない箇所が見つかった。
- DBスキーマ、同期プロトコル、冪等性仕様の変更が必要になった。

上記の場合も、独断でimplicit flow、OTPコード方式、独自SMTP等へ切り替えない。事実と選択肢を報告し、判断を仰ぐ。

以上。
