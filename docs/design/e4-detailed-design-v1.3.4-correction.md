# レシピ研究所 P0-1 E4 詳細設計書 v1.3.4（URL fragment内の認証パラメータ処理差分）

- 版：v1.3.4
- 作成：2026-12-09
- 作成担当：ChatGPT（設計・レビュー担当）
- 適用元コミット：`b284d64`
- 対象：v1.3.2第2節、v1.3.3第1節・第2節
- 状態：レビュー中（ユーザー承認前）
- 対象工程：E4「認証と画面骨格」

## 0. 本書の位置づけ

本書は、v1.3.3で未対応認証パラメータとして定義したURL fragment（hash）内の値について、検出・除去・通常hash保持の具体的な規則を定める追加差分である。

本書で明示的に追加・置換する箇所以外は、v1.2、v1.3、v1.3.1、v1.3.2、v1.3.3を維持する。本書はレビュー中であり、ユーザー承認および別途の実装開始承認を得るまでE4実装を開始しない。

## 1. v1.3.3第1節へ次の処理規則を追加

### 1.1 Queryとfragmentの区別

- Queryは`URL.searchParams`を使って処理する。
- Fragmentは`URL.hash`をそのまま`URLSearchParams`へ渡してはならない。先頭の`#`を除いた文字列を、下記1.2の条件に従って処理する。
- Fragmentは通常の画面内アンカーやルーター用パスとして使われる可能性があるため、認証パラメータを含まない通常hashを無条件に削除してはならない。

### 1.2 認証パラメータを含むfragmentの判定

Fragmentの先頭`#`を除いた文字列について、`&`区切りの各segmentを確認する。各segmentの最初の`=`より前をパラメータ名として扱い、URLデコード後の名前が次のいずれかと完全一致する場合、未対応認証パラメータとして検出する。

- `access_token`
- `refresh_token`
- `code`

パラメータ名の大文字・小文字は区別する。値は読み取ってログ・画面・分析・永続ストレージへ出さない。値の内容を認証判断に使用しない。

Fragmentが`#/recipes`等の通常ルーターパスで、上記のパラメータsegmentを含まない場合は変更せず保持する。

### 1.3 除去方法と保持規則

認証パラメータを含むfragmentが見つかった場合：

1. 該当する認証パラメータsegmentのみをfragmentから除去する。
2. fragment内のその他のsegmentは、順序と文字列表現を維持して残す。
3. 除去後にsegmentが残らない場合はfragment自体を空にする。
4. Query側の認証パラメータ除去と合わせ、1回の`history.replaceState`でURLを更新する。
5. pathname、GitHub Pagesの`/recipe-lab/` base path、無関係なquery、通常のfragmentを保持する。
6. 認証パラメータの重複があっても、該当するsegmentをすべて除去する。

パラメータ名のURLデコードに失敗したsegmentは、認証パラメータと安全に判定できないため、そのsegmentをfragmentから除去する。生のsegmentや値はログへ出さない。

### 1.4 Magic Linkとの同時存在

- Queryまたはfragmentに未対応認証パラメータが1つでも存在する場合、同じURLに`token_hash`／`type`が存在していてもcallback全体を不正として扱う。
- `verifyOtp`は呼ばない。
- Queryとfragment双方の未対応認証パラメータを除去してから、既存セッションの通常復元またはログイン画面への遷移を行う。
- 未対応パラメータを使ったセッション交換・Auth SDKへの取り込みを行わない。

## 2. v1.3.3第2節へテスト項目を追加

| ID | ケース | 期待結果 |
|---|---|---|
| UI-E4-22 | `#access_token=...&refresh_token=...`形式のfragment | 認証パラメータsegmentをすべて除去し、通常hashが残らなければfragmentを空にする |
| UI-E4-23 | `#/recipes`等の通常ルーターパス | hashを変更せず保持する |
| UI-E4-24 | `#section=top&access_token=...`形式のfragment | 認証パラメータsegmentだけ除去し、`section=top`を保持する |
| UI-E4-25 | Queryとfragmentの両方に未対応認証パラメータがある | 両方から該当segmentを除去し、認証処理を実行しない |
| UI-E4-26 | fragment内に認証パラメータが重複している | 該当segmentをすべて除去し、値をログ等へ出さない |

## 3. 変更しない方針

- E4で受け付ける認証callbackはMagic Linkの`token_hash`と`type=email`のみとする。
- `flowType: 'pkce'`、`detectSessionInUrl: false`、`shouldCreateUser: false`を維持する。
- OAuth、Implicit Flow、OTPコード入力方式をE4へ追加しない。
- 通常のアプリ用query、通常hash、pathname、base pathを保持する。
- callback処理後のAuthイベント購読、`getSession()`、AuthOrchestratorの初期化順序は変更しない。

---

**以上。本書はURL fragment内の未対応認証パラメータ処理を具体化する追加差分であり、レビュー中。ユーザー承認および別途の実装開始承認があるまで実装を開始しない。**
