# レシピ研究所 P0-1 E4 詳細設計書 v1.3.3（未対応認証callbackパラメータの処理差分）

- 版：v1.3.3
- 作成：2026-12-09
- 作成担当：ChatGPT（設計・レビュー担当）
- 対象：`docs/design/e4-detailed-design-v1.3-amendment.md`、`docs/design/e4-detailed-design-v1.3.1-correction.md`、`docs/design/e4-detailed-design-v1.3.2-correction.md`
- 適用元コミット：`2413e10`
- 状態：レビュー中（ユーザー承認前）
- 対象工程：E4「認証と画面骨格」

## 0. 本書の位置づけ

本書は、E4で採用するMagic Link＋TokenHash方式以外の認証callbackパラメータの扱いを明確にする追加修正差分である。

本書で明示的に置換・追加する箇所以外は、v1.2、v1.3、v1.3.1、v1.3.2を引き続き適用する。本書は設計レビュー中であり、ユーザー承認および別途の実装開始承認を得るまでE4実装を開始しない。

## 1. v1.3.2第2節へ次の規則を追加

E4で受け付ける認証callbackは、Magic Linkの`token_hash`と`type=email`のみとする。次のパラメータはE4では未対応の認証callbackパラメータとして扱う。

- Query：`access_token`、`refresh_token`、`code`
- URL fragment（hash）：`access_token`、`refresh_token`、`code`

これらがURLに含まれている場合：

1. 該当する認証パラメータを、値をログ・画面・分析・永続ストレージへ出すことなく、できるだけ早くURLから除去する。
2. 同じURLにMagic Link用の`token_hash`／`type`が同時に存在していても、未対応パラメータが含まれるcallbackは不正として扱い、`verifyOtp`を呼ばない。
3. 未対応パラメータを使った認証・セッション交換を行わない。`exchangeCodeForSession`やImplicit Flowのトークン取り込みも実装しない。
4. 既存のSupabaseセッションがある場合は、通常起動と同じ`getSession()`によるセッション復元を許可する。ただし、未対応callbackパラメータを認証成功の根拠にしてはならない。既存セッションがない場合はログイン画面へ戻し、E4で利用可能なMagic Linkの再送を案内する。
5. URLからの除去後も、無関係なアプリ用クエリ、通常のアプリ用hash、pathname、GitHub Pagesの`/recipe-lab/` base pathは保持する。

`code`等の予約済み認証パラメータは、アプリ独自の一般クエリとして扱わない。将来Google OAuth等を追加する場合は、別途callback仕様を設計し、ユーザー承認を得る。

## 2. v1.3.2第3節へテスト項目を追加

| ID | ケース | 期待結果 |
|---|---|---|
| UI-E4-19 | URL queryに`access_token`／`refresh_token`／`code`がある | 該当パラメータをURLから除去し、未対応callbackとして扱う。認証処理・`verifyOtp`・OAuth code交換を実行しない。既存セッションがなければログイン画面へ戻る |
| UI-E4-20 | URL hashに`access_token`／`refresh_token`／`code`がある | 該当パラメータをURLから除去し、未対応callbackとして扱う。通常のアプリ用hashは保持する |
| UI-E4-21 | Magic Link用パラメータと未対応認証パラメータが同時にある | 未対応callbackとして拒否し、`verifyOtp`を呼ばない。すべての認証秘密パラメータをURLから除去する |

## 3. 変更しない方針

- E4の認証方式はMagic Link＋TokenHash＋`verifyOtp({ token_hash, type: 'email' })`のみとする。
- `flowType: 'pkce'`、`detectSessionInUrl: false`、`shouldCreateUser: false`を維持する。
- Supabaseの新規登録無効を維持する。
- callback処理後のAuthイベント購読、`getSession()`、AuthOrchestratorによる初期化順序はv1.3.2の仕様を維持する。
- Google OAuth、Implicit Flow、OTPコード入力方式はE4へ追加しない。
- URL除去後の通常クエリ・通常hash・pathname・base pathの保持方針は維持する。ただし、上記の予約済み認証パラメータは保持対象外とする。

---

**以上。本書は未対応認証callbackパラメータの処理を明確化する追加修正差分であり、レビュー中。ユーザー承認および別途の実装開始承認があるまで実装を開始しない。**
