# レシピ研究所 E4-0 設定変更計画・デプロイ準備

- 版：v1.1（計画書）
- 作成：2026-12-09（v1.0）／改訂：2026-12-09（v1.1）
- 作成担当：シロ（計画内容は承認済み設計 v1.4／v1.4.1 と E4-0 読み取り確認結果に基づく）
- 対象工程：E4-0「実装前環境確認」のうち、設定変更・デプロイ準備の実施計画
- 状態：**計画段階。本書の作成時点では、Supabase 設定変更・ユーザー作成・メール送信・GitHub へのコミット／プッシュは一切実施していない。設定変更・ユーザー作成・メール送信は、v1.1 のレビューとユーザー承認が終わるまで実施しない。**
- 根拠文書：
  - E4 詳細設計書 v1.4 統合版（`docs/design/e4-detailed-design-v1.4-integrated.md`、コミット `2a13003`）第3.1／3.2／3.6／3.9節、第11章 E4-0、第13.3／13.4節、第16章
  - E4 v1.4.1 修正差分（コミット `e0c9356`）
  - E4-0 読み取り確認結果（2026-12-09、ChatGPT レビュー済み）
- 対象環境：
  - Supabase 東京プロジェクト（ref `wpwezlcdspmowfznlyvf`、ap-northeast-1、PostgreSQL 17）
  - GitHub リポジトリ `lostman829-maker/recipe-lab`（Public、GitHub Pages 公開）

## 改訂履歴

| 版 | 日付 | 内容 |
|---|---|---|
| v1.0 | 2026-12-09 | 初版 |
| v1.1 | 2026-12-09 | ChatGPT レビューに基づく必須修正5点の反映（下記「v1.0 からの変更点」） |

### v1.0 からの変更点

1. **実施順序の変更**：S-1（新規登録無効化）を最初にし、順序を「S-1 → S-5 → S-2 → S-3 → S-4 → S-6 → S-7」に変更した。あわせて「S-1 が失敗した場合は後続作業を止めて報告する」ことを明記し、文書内で順序に言及する箇所（1.0、S-7 手順1・2、4.、5.）をすべて新しい順序に整合させた。
2. **S-5 と S-4 の境界の明確化**：S-5 の確認で変更後のテンプレートを PATCH した場合、その時点で実際の設定が変更されるため、「S-5 の確認と S-4 の設定変更が同時に完了したものとして記録し、S-4 では再取得による最終確認のみを行う」形に書き直した（S-5、S-4、1.0）。
3. **SMTP 編集可否の判定の見直し**：Management API と Dashboard の両方で編集できなかった場合でも、直ちに「カスタム SMTP が必要」と断定しない形に変更した。エラー原因を確認し、原因が特定できなければ未解決として報告する。SMTP 導入は別途承認事項であることを明記した（S-5、4.）。
4. **未登録メールアドレスの検証基準の変更**：`otp_disabled` など特定のエラーコードを必須条件にせず、検証基準を「①未登録ユーザーが作成されない、②認証セッションが成立しない、③Dashboard のユーザー一覧に想定外のユーザーが追加されない」の3点に置き換えた（S-7 手順7）。
5. **実メールログイン検証の分離**：E4 実装前に仮アプリや独自の認証コードを作って検証する計画を改め、「メール送信・テンプレート・リンク内容の確認」（設定変更の実施フェーズ、S-7 手順5）と「E4 実装後の PKCE 実機ログイン検証」（E4-8）を分離する形に整理した（S-7 手順5・6、S-3・S-4 の確認方法、1.0）。

変更していない事項：v1.4／v1.4.1 の承認済み仕様、GitHub Actions の変更差分案（第2章の内容そのまま）、Repository Variables を使用する方針、Service Role Key をフロントエンドへ渡さない方針、GitHub レビュー対象をコミット ID で固定するルール。

---

## 0. 現在値の再確認（2026-12-09、読み取りのみ）

本書の作成にあたり、Management API の読み取りで現在値を再確認した（変更はしていない）。

| 項目 | 現在値 | 確認方法 |
|---|---|---|
| プロジェクト状態 | `ACTIVE_HEALTHY` | Management API `GET /v1/projects/{ref}` |
| `disable_signup` | **false（新規登録は有効のまま）** | Management API `GET /v1/projects/{ref}/config/auth`（HTTP 200） |
| Site URL（`site_url`） | `http://localhost:3000`（デフォルト値のまま） | 同上 |
| Redirect URLs（`uri_allow_list`） | 空（未登録） | 同上 |
| Email Provider | 有効（`external_email_enabled: true`） | 同上 |
| Google Provider | 無効（設計どおり） | 同上 |
| Magic Link テンプレート | 既定のまま未カスタム。本文は `{{ .ConfirmationURL }}` のみ使用。カスタム済みフラグは全テンプレートで false | 同上（`mailer_templates_magic_link_content`、`mailer_templates_custom_contents`） |
| カスタム SMTP | 未設定（`smtp_host` 等すべて null）＝組み込み送信 | 同上 |
| 送信レート制限 | `rate_limit_email_sent: 2`（プロジェクト全体で2通／時） | 同上 |
| リンク／OTP 設定 | `mailer_otp_exp: 3600` 秒、`mailer_otp_length: 8`、`mailer_autoconfirm: false` | 同上 |
| トリガー／関数 | `trg_on_auth_user_created` 存在、トリガー21本・関数6本（E4-0 読み取り確認で確認済み） | Management API SQL 読み取り（E4-0 確認時） |

---

## 1. Supabase 設定変更計画

### 1.0 実施順序と依存関係

設定変更の実施フェーズでは、次の順序で行う。現在は新規登録が有効な状態（`disable_signup: false`）であり、公開状態のまま誰でも登録できる状態を残したまま他の変更を進めないため、S-1（新規登録の無効化）を最初に行う。原則としてこの順序は変更しない。

| 順 | 作業 | 依存・理由 |
|---|---|---|
| 1 | S-1 `disable_signup` の無効化（true へ） | 現在、新規登録が有効な状態なので、ほかの設定変更より先に閉鎖する。Dashboard／Admin API による作成は無効化の影響を受けないため、後続の S-7（オーナー作成）はこの順序でも実施できる |
| 2 | S-5 テンプレート編集可否の確認（PATCH 試行の受理判定） | テンプレート変更（S-4）の方法を確定させるため、S-1 の直後に行う。PATCH 試行で変更後文面が受理された場合は、その時点で S-4 の設定変更も同時に完了する（境界の扱いは S-5／S-4 を参照） |
| 3 | S-2 Site URL の変更 | テンプレート内の `{{ .SiteURL }}`／リダイレクトの基礎になる |
| 4 | S-3 Redirect URLs の登録 | マジックリンクの戻り先を成立させる。S-2 とあわせて実施 |
| 5 | S-4 Magic Link テンプレートの変更・最終確認 | S-5 で PATCH 済みの場合は、再取得による最終確認のみを行う。未実施の場合は、S-5 の結果で確定した方法で実施する |
| 6 | S-6 標準 SMTP の宛先適合性の確認 | S-7 手順5（実メール確認）の前提。適合しない場合は S-7 手順5を保留する |
| 7 | S-7 オーナー作成とトリガー確認・メール／リンク内容の確認 | 全設定が揃った状態で実施し、E4-0 の完了条件を満たす。リンクを開いてのログイン成立（PKCE 実機ログイン検証）は本フェーズでは行わず、E4 実装後の E4-8 で確認する |

**S-1 の失敗時**：順序の最初である S-1 が失敗した場合は、後続作業をすべて止めて報告する。登録が開いたままの状態で後続の設定変更には進まない。

**失敗時の総則**：各項目の確認が失敗した場合は、その項目で作業を止め、変更前の値へロールバックしたうえで事実を報告する。代替方式（新規登録の一時開放、招待経由への切替、独自 SMTP の独断導入等）へは切り替えない。判断が必要な場合は ChatGPT レビューとユーザー承認を仰ぐ。

### 1.1 変更項目一覧

#### S-1. `disable_signup` を true に変更（新規登録の無効化）

| 観点 | 内容 |
|---|---|
| 変更前 | `disable_signup: false`（誰でもサインアップ可能） |
| 変更後 | `disable_signup: true`（新規ユーザー作成経路を閉鎖。既存ユーザーのサインインと Dashboard／Admin API による作成には影響しない） |
| 変更方法 | Dashboard：Authentication → Settings（Sign up）の「Allow new users to sign up」をオフ。または Management API：`PATCH /v1/projects/{ref}/config/auth` に `{"disable_signup": true}`。どちらか一方の経路で実施し、実施経路を記録する |
| 確認方法 | Management API の Auth 設定を再取得し `disable_signup: true` であること。あわせて S-7 手順7の閉鎖状態の検証（未登録アドレスでユーザーが作成されないこと等）で実挙動を確認する |
| ロールバック | 同じ経路で `disable_signup: false` へ戻す。ただしロールバック中は公開登録が開くため、戻す必要が生じた場合は作業を止めて報告し、承認を得てから実施する |
| 実施順序 | 全体の最初（1.0 の順序1）。失敗した場合は後続作業をすべて止めて報告する |

#### S-2. Site URL を本番 URL へ変更

| 観点 | 内容 |
|---|---|
| 変更前 | `http://localhost:3000` |
| 変更後 | `https://lostman829-maker.github.io/recipe-lab/`（v1.4 第3.1節） |
| 変更方法 | Dashboard：Authentication → URL Configuration の Site URL。または Management API：`PATCH` に `{"site_url": "https://lostman829-maker.github.io/recipe-lab/"}` |
| 確認方法 | Auth 設定を再取得し `site_url` が変更後の値であること |
| ロールバック | `site_url` を `http://localhost:3000` へ戻す（変更前の値を本書に記録済み） |

#### S-3. Redirect URLs の登録

| 観点 | 内容 |
|---|---|
| 変更前 | 空（未登録） |
| 変更後 | 次の5件を個別登録する（v1.4 第3.1節どおり。ワイルドカードは使わない） |
| | `https://lostman829-maker.github.io/recipe-lab/` |
| | `http://localhost:5173/recipe-lab/` |
| | `http://127.0.0.1:5173/recipe-lab/` |
| | `http://localhost:4173/recipe-lab/` |
| | `http://127.0.0.1:4173/recipe-lab/` |
| 変更方法 | Dashboard：Authentication → URL Configuration の Redirect URLs へ1件ずつ追加。または Management API：`PATCH` の `uri_allow_list` に5件をカンマ区切りで指定 |
| 確認方法 | Auth 設定を再取得し `uri_allow_list` に5件すべてが含まれること。あわせて S-7 手順5で、メール内リンクのリンク先 URL が登録済みの戻り先であることを確認する。リンクを開いて戻り先で処理が成立するかは、E4 実装後の E4-8 で確認する |
| ロールバック | `uri_allow_list` を空へ戻す、または問題のある URL のみを削除する |

#### S-4. Magic Link テンプレートを TokenHash 方式へ変更

| 観点 | 内容 |
|---|---|
| 変更前 | 既定テンプレート。本文：`<h2>Your sign-in link</h2>` ＋ `{{ .ConfirmationURL }}` のリンク。件名 `Your sign-in link` |
| 変更後 | v1.4 第3.6.1節の文面どおり。本文： |
| | `<h2>レシピ研究所へのログイン</h2>` |
| | `<p>以下のリンクを開いてログインしてください。このリンクは一度だけ使用できます。</p>` |
| | `<p><a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=email">ログインする</a></p>` |
| | 件名は v1.4 で指定がないため変更しない（既定のまま） |
| 変更方法 | S-5 の確認結果で確定した経路で実施する。候補：(a) Dashboard：Authentication → Email Templates → Magic Link の本文を差し替え。(b) Management API：`PATCH` の `mailer_templates_magic_link_content` に変更後の本文を指定。変更対象は Magic Link テンプレートのみとし、他テンプレート（招待・確認・リセット等）は変更しない。**ただし、S-5 の PATCH 試行で変更後文面が既に適用されている場合は、S-4 では設定変更を行わず、再取得による最終確認のみを行う**（S-5 参照） |
| 確認方法 | Auth 設定を再取得し、`mailer_templates_magic_link_content` が変更後の文面であり `{{ .ConfirmationURL }}` を含まないこと、`mailer_templates_custom_contents` の Magic Link フラグが true になっていること。メール内のリンク内容（TokenHash 形式であること・リンク先 URL）は S-7 手順5で確認する。リンクを開いてのログイン成立は、E4 実装後の E4-8 で確認する |
| ロールバック | `mailer_templates_magic_link_content` を変更前の既定文面（本書 0. に記録の内容）へ戻す、または Dashboard の「Reset」に相当する操作で既定へ戻す。戻した場合は TokenHash 方式のクライアントと一致しなくなるため、その状態で E4 実装へ進まない |

#### S-5. カスタム SMTP なしでテンプレート編集できるかの確認

| 観点 | 内容 |
|---|---|
| 現状 | **未確認**。Management API でテンプレート項目が読み取り可能な形で公開されていること、公式ドキュメント（Email templates）に「Management API でテンプレートを管理できる」旨の記載があることは確認済み。ただしカスタム SMTP 未設定の状態で編集（書き込み）が受理されるかは、2026-12-09 の事実確認の範囲では明記を確認できなかった |
| 確認方法（実施フェーズ） | 次の手順で判定する。(1) 変更前のテンプレート全文を記録する。(2) Management API の `PATCH /v1/projects/{ref}/config/auth` で `mailer_templates_magic_link_content` に S-4 の変更後文面を送る。(3) 応答が 200 で受理され、再取得した設定値が変更後文面と一致すれば「編集可」と判定する。**この場合、PATCH の時点で実際の設定が変更されているため、S-5 の確認と S-4 の設定変更が同時に完了したものとして記録し、S-4 では再取得による最終確認のみを行う。**(4) エラーで拒否された場合は、Dashboard の Email Templates 画面で編集・保存が可能かも試す。(5) 両経路とも編集できなかった場合は、直ちに「カスタム SMTP が前提」とは断定せず、エラー内容（HTTP ステータス、エラーメッセージ、権限・プラン等の条件）を確認して原因の切り分けを行う。原因が特定できなければ「未解決」として報告し、作業を止める |
| 判定後の扱い | 編集可なら S-4 へ進む（PATCH 済みの場合は最終確認のみ）。編集不可で、原因がカスタム SMTP の未設定であることが確認できた場合に限り、カスタム SMTP の導入案（事業者選定・費用・設定範囲）を別途提示して承認を得てから進める。**SMTP の導入自体は別途承認事項**であり、TokenHash テンプレートの設定だけを理由に独断で追加しない（v1.4 第13.4.2節）。原因が特定できなければ未解決として報告し、判断を仰ぐ |
| ロールバック | PATCH 試行で変更後文面が適用された場合は、それ自体が S-4 の設定変更であるため通常はロールバックしない。実施を取りやめる判断になった場合は、(1) で記録した変更前の文面へ戻す |

#### S-6. 標準 SMTP の送信先制限とオーナー宛先の適合性の確認

| 観点 | 内容 |
|---|---|
| 前提（公式仕様、v1.4 第13.4節） | 標準 SMTP（組み込み送信）は本番運用向けではなく、プロジェクトの Organization Team に属する事前承認済みメールアドレスにのみ送信する。送信レートはプロジェクト全体で2通／時（現設定でも `rate_limit_email_sent: 2` を確認済み）。SLA はない |
| 現状 | オーナーのメールアドレスが Organization Team の許可対象かどうかは **未確認**。2026-12-09 に Management API の組織メンバー取得（`GET /v1/organizations/{slug}/members`）を読み取りで試したが、応答からはメールアドレスを特定できず、判定材料にならなかった |
| 確認方法（実施フェーズ） | (1) ユーザー（オーナー）本人が Supabase Dashboard の Organization 設定（Team／Members）で、オーナーのメールアドレスがその Organization のメンバーとして登録されているかを確認する。(2) 登録されている場合は「許可対象」と判定する。(3) Dashboard で判別できない場合は、S-7 手順5の実メール送信（マジックリンク要求1通）が届くかどうかで実測判定する。ただし 2通／時の上限があるため、試行回数は最小限にする |
| 適合しない場合の扱い | 実メール送信を伴う E4-8 の完了条件は保留し、SMTP 導入案を別途提示して承認を得る（v1.4 第13.4.2節）。設定変更フェーズの他の項目（S-1〜S-5、S-7 の手順4まで）は先行して完了させてよい |
| ロールバック | 確認のみの作業のため対象なし |

#### S-7. Dashboard でのオーナー作成手順とトリガー確認手順

v1.4 第3.9.2節の手順を実施フェーズの作業として整理したもの。実施者はユーザー（オーナー）本人とし、シロが手順案内と結果確認を行う。Supabase 側の新規登録は、この手順の前後を通じて有効化しない。

| 手順 | 内容 | 確認・失敗時の扱い |
|---|---|---|
| 1 | 事前設定：S-1〜S-6 を完了させる（特に S-2／S-3 の Site URL・Redirect URLs） | Auth 設定の再取得で値を確認 |
| 2 | 新規登録の無効化の確認：S-1 が完了済みであること（`disable_signup: true`）を確認する。S-1 は実施順序の最初に実施済みであり、本手順はその再確認である | `disable_signup: true` を確認。未完了の場合は S-1 へ戻り、完了するまで先へ進まない |
| 3 | オーナーユーザーの作成：Dashboard の Authentication → Users → Add user でオーナーのメールアドレスを指定し、「Auto Confirm User」を有効にして作成する（メール確認済みとして作成）。パスワード等の入力値は文書・チャットへ記録しない | Dashboard のユーザー一覧に作成されたことを確認 |
| 4 | トリガー初期化の確認：作成直後に `profiles` 行と `user_sync_state` 行がそのユーザーの ID で作られていることを確認する | 下記 SQL で確認。行がない場合は前提（E2 の DB 設計）が崩れる事象として作業を止めて報告する。クライアントから `profiles` を INSERT する迂回はしない（v1.4 第3.9.3節） |
| 5 | メール送信・テンプレート・リンク内容の確認：オーナーのメールアドレスへ `shouldCreateUser: false` でマジックリンクを要求し、(a) メールが届くこと、(b) メール本文が TokenHash 方式のテンプレート（S-4 の文面）であること、(c) リンク先 URL が登録済みの戻り先（本番／ローカルのルート URL）であることを確認する。**本フェーズでは、仮アプリや独自の認証コードを作ってログインを検証することはしない** | S-6 の判定が前提。メールが届かない場合は、メール確認状態（Auto Confirm）と送信制限（2通／時）を確認し、それでも解決しなければ作業を止めて報告する |
| 6 | ログイン成立と初期化導線の確認の引き継ぎ：リンクを開いてのログイン成立（PKCE 実機ログイン検証）と、ログイン後の第4.4節初期化シーケンス〜Home 表示の確認は、E4 実装後の E4-8 で行う。本フェーズの確認範囲は手順5（メール・テンプレート・リンク内容）までとする | E4-8 のテスト項目として引き継ぐ |
| 7 | 閉鎖状態の検証：(a) 未登録のメールアドレスでマジックリンクを要求し、次の3点を検証基準として確認する（`otp_disabled` 等の特定のエラーコードは条件にしない）：①未登録ユーザーが作成されない、②認証セッションが成立しない、③Dashboard のユーザー一覧に想定外のユーザーが追加されない。(b) 既存ユーザー（オーナー・テストユーザーA／B）宛のマジックリンク送信が受理されること（ログイン成立そのものの確認は E4-8 の PKCE 実機ログイン検証に含める）。(c) アプリ側の `shouldCreateUser` が `false` のままであること | 結果を E4-0 チェックリストへ記録する |

手順4の確認 SQL（Management API の SQL 読み取り、または Dashboard の SQL Editor で実施）：

```sql
-- 作成したオーナーの特定（メールアドレスは実施時に本人が指定した値を使う）
select id, email, email_confirmed_at is not null as confirmed
from auth.users
order by created_at desc;

-- トリガーによる初期化の確認（<owner_uid> は上記の id）
select id from public.profiles where id = '<owner_uid>';
select owner_id, current_revision from public.user_sync_state where owner_id = '<owner_uid>';
```

補足：E2 のテストユーザーA／Bは既存ユーザーであり、閉鎖の影響を受けない。閉鎖後に追加のテストユーザーが必要になった場合も Dashboard の管理機能で作成し、新規登録を再開放する運用は行わない。

---

## 2. GitHub Actions 変更計画

### 2.1 現行ワークフローの現状

対象ファイル：`.github/workflows/deploy.yml`（リポジトリ `lostman829-maker/recipe-lab`、main 上の blob SHA `509e6f08364e931cefb605dcb022641587d6c77e`、740バイト。2026-12-09 にローカルファイルとの blob 一致を確認済み）

| 項目 | 現状 |
|---|---|
| トリガー | `push`（main ブランチ）と `workflow_dispatch`（手動） |
| 権限 | `contents: read`、`pages: write`、`id-token: write` |
| 並行制御 | `concurrency: pages`（進行中のデプロイはキャンセルしない） |
| build ジョブ | checkout → Node 22 セットアップ（npm キャッシュ）→ `npm ci` → `npm run build`（= `tsc -b && vite build`）→ `dist` を Pages アーティファクトとしてアップロード |
| deploy ジョブ | `needs: build`。`actions/deploy-pages` で GitHub Pages（環境 `github-pages`）へデプロイ |
| 環境変数 | **なし**。ビルドステップに `env:` がなく、`VITE_SUPABASE_URL`／`VITE_SUPABASE_ANON_KEY` は渡されていない。現行の公開バンドルには Supabase 設定が含まれていない（データ層が未配線のため実害なし。E4 で配線すると未設定のまま公開される状態になる） |
| アプリ側の前提 | `src/data/supabase.ts` が `import.meta.env.VITE_SUPABASE_URL` と `import.meta.env.VITE_SUPABASE_ANON_KEY` を参照し、未設定時は例外メッセージを出す実装（E3 時点）。Vite のビルド自体は環境変数がなくても成功してしまうため、現行のままでは「未設定ビルドの公開」を防げない |

### 2.2 環境変数の受け渡し方法の設計

v1.4 第13.3節の方針どおり、次を標準とする。

1. GitHub の Repository Variables（Settings → Secrets and variables → Actions → Variables）に、次の2件を登録する（登録作業は実施フェーズでユーザーが行う。値は文書・チャットへ記録しない）。
   - `VITE_SUPABASE_URL` ＝ `https://wpwezlcdspmowfznlyvf.supabase.co`
   - `VITE_SUPABASE_ANON_KEY` ＝ 東京プロジェクトの anon キー
2. ワークフローのビルドステップで、この2値を `${{ vars.* }}` から環境変数として渡す（差分案は 2.5）。
3. あわせて、ビルド前に2値が設定されているかを検証するステップを入れ、欠けている場合はビルドを失敗させる（2.4）。

### 2.3 GitHub Secrets と Variables の使い分け

| 対象 | 置き場所 | 理由 |
|---|---|---|
| `VITE_SUPABASE_URL` | **Variables** | プロジェクトの公開 URL であり秘密ではない |
| `VITE_SUPABASE_ANON_KEY` | **Variables** | anon キーはブラウザへ埋め込まれる公開前提のキーであり、秘匿性ではなく RLS で安全性を担保する設計（v1.4 第13.3節）。ビルド成果物にそのまま含まれる値であるため、Secrets に置いても秘匿にはならない |
| service_role キー | **どちらにも登録しない** | RLS を迂回できる秘密鍵。フロントエンドのビルドに一切不要。混入した場合は即座にローテーションが必要な事故として扱う |
| Supabase Management API トークン | **どちらにも登録しない** | シロの管理作業専用で、アプリのビルドには不要 |
| SMTP 認証情報（将来カスタム SMTP を導入する場合） | GitHub には登録しない | Supabase 側の設定画面へ直接入力する対象であり、GitHub Actions とは無関係 |

補足：Variables はリポジトリの閲覧権限がある人に値が見えるが、上記2値はもともと公開される値であるため問題にならない。逆に、秘密情報を Variables に置くことは絶対にしない。

### 2.4 ビルド失敗時の挙動と確認方法

- **検知方法**：ビルドステップの前に「Supabase build variables の検証」ステップを置き、`VITE_SUPABASE_URL` または `VITE_SUPABASE_ANON_KEY` が空の場合は `::error::` を出力して `exit 1` で終了させる（差分案 2.5）。Vite のビルド自体は未設定でも成功してしまうため、この明示チェックが「未設定のアプリを公開しない」（v1.4 第13.3節）ための担保になる。
- **失敗時の挙動**：build ジョブが失敗すると、deploy ジョブは `needs: build` のため実行されない。GitHub Pages の公開内容は前回成功時のデプロイのまま維持され、壊れた／未設定のビルドが公開されることはない。
- **確認方法**：GitHub Actions の実行ログで、検証ステップのエラーメッセージと、失敗したステップ名を確認する。復旧は Variables の登録漏れ・名前の不一致を直して再実行（Re-run jobs または再 push）する。
- **実施順序の注意**：Variables の登録が済む前にこのワークフロー変更だけを main へ入れると、以降の全ビルドが失敗し、デプロイが止まる。実施フェーズでは「Variables 登録 → ワークフロー変更のコミット」の順を必須とする。

### 2.5 変更差分案（deploy.yml）

実際のファイル変更・コミットは行っていない。以下は計画段階の差分案である。

```diff
--- a/.github/workflows/deploy.yml
+++ b/.github/workflows/deploy.yml
@@ -20,8 +20,20 @@ jobs:
       - uses: actions/setup-node@v4
         with:
           node-version: 22
           cache: npm
       - run: npm ci
-      - run: npm run build
+      - name: Check Supabase build variables
+        env:
+          VITE_SUPABASE_URL: ${{ vars.VITE_SUPABASE_URL }}
+          VITE_SUPABASE_ANON_KEY: ${{ vars.VITE_SUPABASE_ANON_KEY }}
+        run: |
+          if [ -z "$VITE_SUPABASE_URL" ] || [ -z "$VITE_SUPABASE_ANON_KEY" ]; then
+            echo "::error::VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set in Repository Variables"
+            exit 1
+          fi
+      - name: Build
+        run: npm run build
+        env:
+          VITE_SUPABASE_URL: ${{ vars.VITE_SUPABASE_URL }}
+          VITE_SUPABASE_ANON_KEY: ${{ vars.VITE_SUPABASE_ANON_KEY }}
       - uses: actions/upload-pages-artifact@v3
         with:
           path: dist
```

差分の要点：

- 追加は build ジョブ内の2ステップのみ。トリガー、権限、deploy ジョブには変更がない。
- ワークフロー内に `secrets.` の参照は一切入れない。参照するのは `vars.` の2件だけである。
- 検証ステップは値そのものをログへ出力しない（有無だけを判定する）。

### 2.6 秘密鍵がビルド成果物に混入しないことの確認方法

| 確認 | 方法 |
|---|---|
| ワークフロー側 | 変更後の deploy.yml 全文を確認し、`secrets.` の参照が存在しないこと、`vars.` の参照が上記2件だけであること |
| Variables／Secrets の登録内容 | 実施フェーズで登録時に目視確認する。フロントエンド用に登録するのは上記2件のみで、service_role キーや Management API トークンが Secrets 側にも存在しないこと |
| ビルド成果物 | デプロイ後に公開バンドル（dist 相当の JS）を対象に、`service_role` の文字列やトークン形式の文字列が含まれていないことを検索で確認する（E4 のセキュリティテスト SEC-E4-06 と同じ確認）。anon キーが含まれるのは公開前提であり問題ではない |
| リポジトリ | `.env` が `.gitignore` で除外され続けていること、`.env.example` にはプレースホルダだけが書かれていること（E3 で確認済みの状態を維持） |

---

## 3. GitHub レビュー用の情報

| 項目 | 内容 |
|---|---|
| 対象リポジトリ | `lostman829-maker/recipe-lab` |
| 対象ファイル | `.github/workflows/deploy.yml` |
| 現在のブランチ | `main` |
| 現在の HEAD コミット ID | `dae90ec64cde6424320f5792486bc55f8c0cd0af`（2026-12-09 に GitHub API で実測確認。前回確認値と一致） |
| 対象ファイルの現行 blob SHA | `509e6f08364e931cefb605dcb022641587d6c77e`（740バイト。ローカルファイルと一致） |
| 変更予定の内容 | build ジョブへ「Supabase build variables の検証」ステップと、ビルドステップへの `env:`（Repository Variables からの2値の受け渡し）を追加する。差分案は本書 2.5 |
| 変更の前提作業 | GitHub Repository Variables への `VITE_SUPABASE_URL`／`VITE_SUPABASE_ANON_KEY` の登録（実施フェーズ、ユーザー作業）。**この登録が先**で、ワークフロー変更はその後にコミットする |
| 影響範囲 | GitHub Pages デプロイのビルド工程のみ。アプリのコード、DB、Supabase 設定には影響しない。Variables 未登録のままワークフロー変更を入れると全ビルドが失敗しデプロイが止まる点が唯一のリスクで、実施順序（2.4）で回避する |
| レビュー固定方法 | レビューは上記 HEAD コミット ID（`dae90ec`）を基準に行うこと。実施フェーズでワークフロー変更をコミットした際は、その新しいコミット ID を別途報告し、再レビューの対象として固定する |

---

## 4. 未確認事項と解消方法

| # | 未確認事項 | 解消方法 | 解消タイミング |
|---|---|---|---|
| 1 | カスタム SMTP 未設定で Magic Link テンプレートを編集できるか | S-5 の手順（Management API の PATCH 試行→再取得で判定。不可なら Dashboard でも試行し、エラー原因を確認する。原因が特定できなければ未解決として報告する） | 設定変更の実施フェーズ、S-1 の直後（順序2） |
| 2 | オーナーのメールアドレスが標準 SMTP の許可対象（Organization Team）か | S-6 の手順（Dashboard の Organization Team でユーザーが確認。判別できなければ実メール1通で実測判定） | S-7 の実メール確認の前 |
| 3 | Dashboard の Add user（Auto Confirm 有効）でトリガーが実際に発火するか | S-7 手順3〜4で実作成と SQL 確認を行う。SQL 経由の作成で発火実績があること、トリガーが経路を問わない DB トリガーであることは確認済みだが、Dashboard 実操作そのものは未実施 | S-7 実施時 |
| 4 | TokenHash 方式のリンクが iPhone ホーム画面アプリで成立するか | 実機テスト（E4-8、LIVE 系テスト）で確認する。本計画の範囲外 | E4 実装後 |

いずれの未確認事項も、推測で「確認済み」とはしない。解消できない場合は、その項目に依存する後続作業を保留し、事実と選択肢を報告する。

---

## 5. 実施フェーズへの進行条件（自己評価）

- 本計画の範囲（Supabase 設定変更7項目の手順化、GitHub Actions の変更差分案、レビュー固定情報）は、承認済み設計 v1.4／v1.4.1 の範囲内で作成できており、設計変更は含んでいない。
- 本計画が ChatGPT レビューとユーザー承認を通過すれば、設定変更の実施フェーズ（S-1→S-5→S-2→S-3→S-4→S-6→S-7、および Variables 登録→ワークフロー変更コミット）へ進める状態になる。
- ただし実施フェーズの完了をもって直ちに E4 実装開始とはならない。実装開始は v1.4 第16章の7条件（設計レビュー通過、ユーザーの明示承認、Auth 設定、テンプレートの TokenHash 化、SMTP 宛先確認、ビルド変数の受け渡し確認、秘密情報の非混入）をすべて満たしたうえで、ユーザーが別途判断する。
- 未確認事項 #1（テンプレート編集可否）と #2（SMTP 宛先適合性）の結果によっては、SMTP 導入案の別途承認が必要になり、実施フェーズの完了時期が変わる可能性がある。

以上。
