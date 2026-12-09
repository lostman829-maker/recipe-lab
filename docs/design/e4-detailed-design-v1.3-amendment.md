# レシピ研究所 P0-1 E4 詳細設計書 v1.3（改訂差分・統合指示）

-   版：v1.3
-   作成：2026-12-09
-   作成担当：ChatGPT（設計・レビュー担当）
-   改訂元：`docs/design/e4-detailed-design-v1.2.md`
-   改訂元blob SHA：`9beccaf8c41894ae843017000165edc0889124be`
-   状態：レビュー中（ユーザーによるv1.3内容確認・承認前）
-   対象工程：E4「認証と画面骨格」

## 0. 本書の位置づけ・適用方法

本書はE4詳細設計書v1.2に対するv1.3改訂差分である。v1.2のうち、本書で明示的に置換・追加するとした箇所以外は引き続き有効とする。

**優先順位：v1.3の記述がv1.2と異なる場合、v1.3を優先する。**\
本書はv1.2を承認済みに変更するものではなく、v1.3のレビュー・承認が完了するまでE4実装開始を許可しない。

v1.2の次の記述はv1.3で置き換える。

  v1.2の箇所                           v1.3での扱い
  ------------------------------------ -----------------------------
  第3.1節「接続先とリダイレクトURL」   本書1.1で補足・置換
  第3.2節「Supabase Authの設定項目」   本書1.2で補足・置換
  第3.4節「クライアント設定」          本書1.3で置換
  第3.6節「マジックリンクのフロー」    本書第2章で全面置換
  第4.3節・第4.4節の初期化順序         本書第3章を追加
  第12.8節「実機・表示テスト」         本書第4章の追加ケースを統合
  第13.4節「メール送信の運用前提」     本書第5章で全面置換
  第14.3節「残る未決事項」             本書第6章で置換
  第15章「リスクと対策」               本書第7章の項目を追加・更新
  第16章「実装開始可否」               本書第8章で条件を更新

## 1. 認証設定

### 1.1 接続先とリダイレクトURL

既存の接続先はv1.2第3.1節を維持する。

-   本番アプリURL：`https://lostman829-maker.github.io/recipe-lab/`
-   本番Site URL：`https://lostman829-maker.github.io/recipe-lab/`
-   ローカル開発URL：`http://localhost:5173/recipe-lab/`
-   ローカルpreview URL：`http://localhost:4173/recipe-lab/`

アプリが`signInWithOtp`へ渡す`emailRedirectTo`は、実行中originとViteの`BASE_URL`から組み立てる。

``` ts
const emailRedirectTo = new URL(
  import.meta.env.BASE_URL,
  window.location.origin,
).toString()
```

`emailRedirectTo`にはアプリのルートURLのみを渡す。クエリ文字列は付けない。メールテンプレート側で`{{ .RedirectTo }}`を使い、TokenHashとtypeを付加する。

Supabase AuthのRedirect
URLsには、本番・ローカルで実際に使用するルートURLを個別に登録する。ワイルドカードは使用しない。GitHub
PagesはSPA用のサーバー側リライトを持たないため、`/auth/confirm`等のコールバック専用サブパスは作らず、必ず`/recipe-lab/`へ戻す。

### 1.2 Supabase Auth設定

v1.2第3.2節に次を追加する。

  設定                           v1.3方針
  ------------------------------ ---------------------------------------
  Email Provider                 有効
  Magic Link                     有効
  Magic Linkメールテンプレート   第2.1節のTokenHash方式へ変更
  Site URL                       本番アプリルートURL
  Redirect URLs                  本番・ローカルの許可済みルートURLのみ
  新規登録                       無効のまま。v1.2第3.9節を維持
  Google Provider                E4では無効のまま
  SMTP                           標準SMTPの制約を第5章に従って確認

E4-0の設定確認に、Magic
LinkテンプレートがTokenHash方式であることを追加する。`{{ .ConfirmationURL }}`を使う既定テンプレートのままでは、v1.3のクライアント実装と一致しない。

### 1.3 Supabaseクライアント設定

`getSupabaseClient()`は次を明示する。

  -------------------------------------------------------------------------------------------------------------------------------------------
  オプション              設定                    理由
  ----------------------- ----------------------- -------------------------------------------------------------------------------------------
  `persistSession`        `true`                  再読み込み・再起動後にセッションを復元

  `autoRefreshToken`      `true`                  アクセストークンを自動更新

  `flowType`              `'pkce'`                認証フローを明示

  `detectSessionInUrl`    `false`                 E4ではTokenHashコールバックをアプリ側で明示処理し、SDKの暗黙的URL検出との二重処理を避ける

  `storage`               `localStorage`          Supabase Auth標準の永続化先

  `storageKey`            `recipe-lab-auth-v1`    v1.2の既存キーを維持
  -------------------------------------------------------------------------------------------------------------------------------------------

将来Google
OAuthを追加する際は、OAuthの`code`をどこで`exchangeCodeForSession`するかを別途設計する。E4のTokenHash処理をそのままOAuth
callbackへ流用しない。

アクセストークン、リフレッシュトークン、PKCE
verifier、TokenHashをアプリ独自のlocalStorageキーやDexieへ複製しない。認証情報をconsole、画面、分析イベント、例外監視へ出力しない。

## 2. マジックリンク方式（全面置換）

### 2.1 Magic Linkメールテンプレート

Supabase DashboardのAuthentication → Email Templates → Magic
Linkを次の内容へ変更する。

``` html
<h2>レシピ研究所へのログイン</h2>
<p>以下のリンクを開いてログインしてください。このリンクは一度だけ使用できます。</p>
<p><a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=email">ログインする</a></p>
```

設計上の規則：

1.  `{{ .RedirectTo }}`は`signInWithOtp`の`emailRedirectTo`に渡した値である。3.1節の許可済みアプリルートURL以外を渡さない。
2.  `{{ .TokenHash }}`を使う。既定の`{{ .ConfirmationURL }}`は使わない。
3.  `type=email`を使い、クライアント側も`verifyOtp({ token_hash, type: 'email' })`で検証する。
4.  Supabase公式のPKCEマジックリンク例に合わせ、`type=magiclink`へ独断で変更しない。
5.  GitHub Pagesで存在しない`/auth/confirm`等のサブパスは使わない。
6.  変更対象はMagic
    Linkテンプレートのみ。招待、確認、パスワードリセット等の他テンプレートを一括変更しない。

### 2.2 ログイン要求

``` ts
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

-   `shouldCreateUser`は常に`false`。v1.2第3.9節の新規登録無効方針を維持する。
-   `emailRedirectTo`はアプリルートURLのみで、クエリ文字列を含めない。
-   送信成功時に、対象メールアドレスの登録有無を追加表示しない。
-   レート制限、宛先未許可、メール送信失敗は、再試行可否を分けて表示する。無限再送はしない。

### 2.3 コールバック処理

アプリ起動時、通常の`getSession()`によるセッション復元、Authイベント購読、ユーザー別Dexie接続より先に、`completeMagicLinkCallback()`を一度だけ実行する。

処理順序：

1.  `window.location.search`から`token_hash`と`type`を取得する。
2.  `type`は`email`のみ受け入れる。欠落、不正値、重複パラメータがある場合は認証しない。
3.  必要な値をメモリ上へ退避した直後、`history.replaceState`で`token_hash`、`type`および認証関連クエリをURLから除去する。pathname、hash、`/recipe-lab/`のbaseパスは維持する。
4.  `supabase.auth.verifyOtp({ token_hash, type: 'email' })`を一度だけ呼ぶ。
5.  成功時は返却セッションを独自保存せず、Supabase
    Authの永続化に任せる。
6.  AuthOrchestratorの通常初期化へ一度だけ合流する。
7.  失敗時はログイン画面へ戻し、「リンクが無効か期限切れです。ログインリンクを再送してください」と案内する。TokenHashやSupabaseの生エラーは表示しない。
8.  `token_hash`がない通常起動ではcallback処理をスキップし、既存セッション復元へ進む。

擬似コード：

``` ts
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

これは処理順序を示す擬似コードである。実装では初期化Promise／in-flight管理により二重実行を防ぐ。Authイベント購読をcallback処理より先に開始して二重bootstrapしないこと。callback成功後のセッション初期化の唯一の責任者はAuthOrchestratorとする。

### 2.4 セキュリティとブラウザ文脈

-   TokenHashは一回限りの認証秘密情報として扱う。URLから速やかに除去し、console、分析、例外監視、画面へ出さない。
-   認証前に外部解析スクリプトや第三者スクリプトを読み込まない。認証処理以外の通信を増やさない。
-   `verifyOtp`はTokenHashをSupabase
    AuthへPOSTしてセッションを受け取る方式であり、メールリンクを開いたブラウザ文脈にPKCE
    verifierが存在することを要求しない。ただしiPhone
    Safari／ホーム画面アプリの起動文脈とセッション保存先は実機テストで確認する。
-   メールセキュリティ製品のリンク事前スキャンがTokenHashを先に消費する可能性がある。発生時はリンク再送で復旧できることを確認する。OTPコード入力方式への切替は別途設計・ユーザー承認を要し、今回の実装へ追加しない。

## 3. 起動・初期化シーケンスへの追加

v1.2第4.3節・第4.4節へ次を追加する。

### 3.1 認証callback先行処理

起動順序は次のとおり。

1.  Supabaseクライアントを生成する。
2.  URLにTokenHashがあるか確認する。
3.  TokenHashがあれば第2.3節の検証・URL除去を完了する。
4.  Authイベント購読と通常のセッション取得へ進む。
5.  v1.2第4.4節の正規初期化シーケンスへ合流する。
6.  profiles確認、SessionManager切替、Dexie接続、マスタ取得、初回同期を行う。

TokenHashがある場合、`verifyOtp`完了前に`getSession()`の結果だけで未認証画面へ確定してはならない。Authイベントとcallback結果が同時にセッションを検知しても、uid／初期化世代単位のin-flight管理によりbootstrapは一度だけ実行する。

### 3.2 失敗時の状態

  --------------------------------------------------------------------------------------------------------------------
  状況                                動作
  ----------------------------------- --------------------------------------------------------------------------------
  TokenHashなし                       通常のセッション復元

  TokenHash正常・verifyOtp成功        通常の認証済み初期化へ合流

  TokenHash欠落・重複・type不正       verifyOtpを呼ばずログイン画面へ

  使用済み・期限切れ                  ログイン画面へ戻し再送案内

  通信失敗                            認証失敗と通信失敗を区別して案内。TokenHashはURLから除去済みのため、再送を案内

  Authイベント重複                    bootstrapを重複実行しない
  --------------------------------------------------------------------------------------------------------------------

## 4. テスト項目の追加

v1.2第12.8節「実機・表示テスト」に次を追加する。

  ----------------------------------------------------------------------------------------------------------------------------------------
  ID                      ケース                                     期待結果
  ----------------------- ------------------------------------------ ---------------------------------------------------------------------
  UI-E4-09                マジックリンクURLを開く                    token_hash/typeを一度だけ処理し、URLから認証情報を除去

  UI-E4-10                token_hash欠落・重複・type不正             verifyOtpを呼ばずログイン画面へ安全に戻る。秘密値を表示・記録しない

  UI-E4-11                使用済み／期限切れTokenHash                セッションを作らず再送案内を表示

  UI-E4-12                callback中に再読み込み／Authイベント重複   verifyOtp／bootstrapが二重実行されず、DB切替も重複しない

  UI-E4-13                メールリンクが事前スキャンで消費済み       ログイン失敗を明示し、再送で復旧できる。自動で別方式へ切り替えない

  UI-E4-14                ローカル開発URLでメールリンクを要求        RedirectToがlocalhostの許可済みルートとなり、ローカルアプリへ戻る

  UI-E4-15                GitHub Pages本番URLでメールリンクを要求    RedirectToが`/recipe-lab/`のルートとなり、404にならない
  ----------------------------------------------------------------------------------------------------------------------------------------

既存のiPhone Safari／ホーム画面アプリ実機テストは維持し、PKCE
verifierの共有確認ではなくTokenHash検証・セッション確立・URL除去を確認する。

## 5. メール送信の運用前提（v1.2第13.4節を置換）

### 5.1 Supabase標準SMTPの制約（2026-12-09時点の公式仕様）

-   標準SMTPは本番運用向けではなく、プロジェクトのOrganization
    Teamに属する事前承認済みメールアドレスにのみ送信する。
-   現行の標準送信レート制限はプロジェクト全体で2通／時。変更される可能性があり、SLAもない。
-   オーナーのメールアドレスがOrganization
    Teamの許可対象であることをE4-0で確認する。許可対象外なら標準SMTPで実メールログインは成立しない。
-   一般のメールアドレスへ継続的に送信する、または標準SMTPの制限を超える場合はカスタムSMTPまたはSupabase
    Send Email Hook等が必要になる。
-   SMTP事業者の選定、アカウント作成、認証情報登録、独自ドメイン設定は本書の承認範囲外。ChatGPT／シロが独断で行わない。必要になった時点で費用・個人情報・運用負荷を比較し、ユーザー承認を得る。

### 5.2 E4-0での判定

1.  オーナー宛先がOrganization Teamの許可対象か確認する。
2.  許可対象でない場合、実メール送信を伴うE4-8の完了条件は保留する。SMTP導入案を別途提示し、承認を得る。
3.  許可対象であっても、2通／時の上限を超える連続試験は行わない。
4.  テンプレート編集とSMTP設定は別作業である。TokenHashテンプレートの設定だけを理由にカスタムSMTPを追加しない。

## 6. 未決事項の更新（v1.2第14.3節を置換）

  --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
  \#             項目                                               推奨案                                                                              影響                                                                                                        決定期限
  -------------- -------------------------------------------------- ----------------------------------------------------------------------------------- ----------------------------------------------------------------------------------------------------------- --------------
  1              iPhoneホーム画面アプリでリンクを開くブラウザ文脈   TokenHash＋verifyOtp方式を採用し、Safari／ホーム画面アプリで実機確認                verifyOtpはPKCE                                                                                             E4-8
                                                                                                                                                        verifierを別文脈から共有する必要がないが、PWAがどの文脈で開くか、セッション保存先が期待どおりかは実機依存   

  2              プロフィールの表示名初期値                         profiles.display_nameがNULLなら「未設定」とし、外部サービスの氏名を自動転記しない   個人情報を推測でコピーしない。表示名編集はE9                                                                E4-4実装前

  3              複数タブの協調                                     E4では専用ロックやBroadcastChannelを追加しない                                      実ブラウザ2タブ確認をLIVE-15で行う                                                                          実装開始前

  4              メール送信基盤                                     開発確認は標準SMTPの許可宛先内で行い、一般利用前にカスタムSMTP等を導入するか判断    標準SMTPはTeam宛先限定・2通／時・SLAなし。宛先が許可対象外ならE4-8は保留                                    E4-0／E4-8

  5              Authセッション保存先                               supabase-js標準のlocalStorage                                                       XSS時はトークンも影響を受けるため、外部スクリプトを入れない等の方針を維持                                   実装開始前
  --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

## 7. リスクと対策の追加・更新

v1.2第15章へ次を追加・更新する。

  --------------------------------------------------------------------------------------------------------------------------------------------------------------
  リスク                             影響                                                   対策
  ---------------------------------- ------------------------------------------------------ --------------------------------------------------------------------
  TokenHashのURL・ログへの残留       認証秘密情報の漏えい                                   callback冒頭でURLから除去し、ログ・分析・画面へ出さない

  callback処理とAuthイベントの競合   二重認証、二重bootstrap                                callback先行処理、初期化Promise、uid／世代単位のin-flight管理

  メールリンクの事前スキャン         ユーザーが開く前にTokenHashが消費される                再送で復旧できることをテスト。頻発時はOTP方式を別途設計

  標準SMTPの宛先・送信数制限         メールが届かず実機テスト不能                           E4-0で宛先許可を確認。上限超過や一般利用が必要ならSMTP案を別途承認

  iPhoneの起動文脈差                 認証後のセッションが期待したアプリ文脈に保存されない   Safari／ホーム画面アプリの実機テストを完了条件にする
  --------------------------------------------------------------------------------------------------------------------------------------------------------------

## 8. 実装開始条件の更新

v1.2第16章の実装開始条件を次へ更新する。

E4実装を開始するには、すべて満たすこと。

1.  本書v1.3についてChatGPTの再レビューを受け、指摘が解消されている。
2.  ユーザーがE4実装開始を明示承認している。
3.  Supabase AuthのSite URL／Redirect URLsが設定されている。
4.  Magic
    LinkテンプレートがTokenHash方式へ変更され、type=emailでverifyOtpする設計と一致している。
5.  Supabase標準SMTPを使う場合、オーナー宛先がOrganization
    Teamの許可対象であることを確認している。許可対象外ならSMTP方針の別途承認まで実メールテストを保留する。
6.  GitHub
    Pagesビルドに必要なVITE_SUPABASE_URLとVITE_SUPABASE_ANON_KEYの受け渡し方法が確認されている。
7.  service_roleキー、Management
    APIトークン等の秘密情報がフロントエンドや公開リポジトリへ入らないことを確認している。

本書v1.3の承認は**設計承認**であり、実装開始承認とは別である。実装開始は、ChatGPTレビュー後にユーザーが別途判断する。

実装中にTokenHash方式でiPhoneホーム画面アプリの認証が成立しない、E2トリガーが想定どおり動かない、RLS・DB・同期プロトコル変更が必要になる等の事象があれば、シロは実装を止めて事実と選択肢を報告する。独断でimplicit
flow、OTPコード方式、独自SMTP等へ切り替えない。

## 9. 公式資料・根拠

-   Supabase Passwordless email
    sign-in（PKCEではTokenHashをメールテンプレートに入れ、verifyOtpで検証する例。type=email）：https://supabase.com/docs/guides/auth/auth-email-passwordless
-   Supabase Email
    templates（TokenHash、SiteURL、RedirectToのテンプレート変数）：https://supabase.com/docs/guides/auth/auth-email-templates
-   Supabase Custom
    SMTP（標準SMTPはTeam宛先限定・2通／時・本番向けではない）：https://supabase.com/docs/guides/auth/auth-smtp
-   Supabase Testing auth
    flows（標準メール送信の制限）：https://supabase.com/docs/guides/auth/testing-auth-flows

------------------------------------------------------------------------

**以上。本書はv1.2の差分改訂案であり、レビュー中。実装開始を許可するものではない。**
