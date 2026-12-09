# レシピ研究所 P0-1 E4 詳細設計書 v1.4.1（認証 callback の URL 処理に関する修正差分）

- 版：v1.4.1
- 作成：2026-12-09
- 作成担当：シロ（作成・実装担当）。設計内容はチャッピー（設計・レビュー担当）の v1.4 レビュー指摘に基づく
- 改訂元：`docs/design/e4-detailed-design-v1.4-integrated.md`
- 対象コミット：`2a13003`
- 状態：レビュー中（ユーザー承認前）
- 対象工程：E4「認証と画面骨格」

## 0. 本書の位置づけ・優先順位

本書は、E4 詳細設計書・実装計画 v1.4（統合版）に対する修正差分である。v1.4 のうち、本書で明示的に置換・追加するとした箇所以外は変更しない。

**優先順位：本書の記述が v1.4 と異なる場合、本書を優先する。**

本書は設計レビュー中の文書であり、E4 の実装開始を許可するものではない。本書のレビューとユーザー承認が完了するまで、E4 の実装は開始しない。

本書で変更するのは次の3点のみである。

| # | 対象 | 内容 |
|---|---|---|
| 修正1 | 第3.6.3節・第3.6.4節 | callback 処理の順序を統一し、未対応パラメータの検出前に処理が終了しないようにする（擬似コードを含む） |
| 修正2 | 第3.6.4節 | Fragment 内のルーター形式（ルートパスと Query 形式パラメータの共存）の解析規則を追加する |
| テスト追加 | 第12.8節 | UI-E4-27〜29 を追加する |

## 1. 修正1：未対応パラメータの検出前に処理が終了する問題

### 1.1 問題の内容

v1.4 第3.6.3節の擬似コードには、次の早期 return がある。

```ts
if (hashes.length === 0 && types.length === 0) {
  return { kind: 'none' as const }
}
```

一方、第3.6.4節では、Magic Link 用の `token_hash` がない通常起動でも、Query・Fragment に存在する未対応認証パラメータ（`access_token`、`refresh_token`、`code`）を検出・除去する仕様になっている（第3.6.3節の処理順序の項目8も同旨）。

このまま擬似コードに従うと、未対応パラメータだけが存在する場合（`token_hash` と `type` が両方とも存在しない場合）に、未対応パラメータの検出・除去を実行せずに処理が終了し、認証パラメータが URL に残留する可能性がある。

### 1.2 処理順序の統一（第3.6.3節の「処理順序」を置換）

第3.6.3節の「処理順序」（項目1〜8）を、次の統一順序へ置換する。第3.6.4節の検出・除去も、この順序の一部として実行する。

1. URL 全体から Query と Fragment を解析する。
2. 未対応認証パラメータ（`access_token`、`refresh_token`、`code`）を検出する。
3. `token_hash`、`type`、および未対応認証パラメータの除去対象を確定する。
4. URL を1回の `history.replaceState` で更新する。
5. 未対応認証パラメータが存在した場合は callback を拒否し、`verifyOtp` を呼ばない。既存セッションの通常復元のみ許可する。
6. 未対応パラメータがなく、`token_hash` と `type` もない場合は通常起動として扱う。
7. Magic Link 用パラメータが正常に存在する場合のみ `verifyOtp` へ進む。

補足規則：

- 未対応パラメータの検出（手順2）は、`token_hash` の有無にかかわらず必ず先に行う。検出を省略して早期に処理を終了してはならない。
- 従来の処理順序の項目8（「`token_hash` がない通常起動では callback 処理をスキップし、既存セッション復元へ進む。ただし未対応パラメータの検出・除去は通常起動でも行う」）は、本統一順序の手順1〜6に包含される。本書の適用後は、本統一順序をもって読み替える。
- `type` は `email` のみ受け入れること、欠落・不正値・重複パラメータがある場合は認証しないこと（従来の項目2）は維持し、手順7へ進む条件の判定に含める。
- 除去対象以外の Query、pathname、hash、`/recipe-lab/` の base パスを保持すること、URL の更新は除去対象をすべて反映した1回の `history.replaceState` で行うことは、従来どおり維持する。
- 第3.6.3節の「処理順序に関する規則」（callback 完了まで Auth イベント購読・`getSession()`・bootstrap を開始しない、bootstrap の唯一の責任者は AuthOrchestrator とする等）は変更しない。
- 第3.6.5節の失敗時の状態表は、本統一順序と矛盾しないため変更しない。

### 1.3 擬似コードの置換（第3.6.3節）

第3.6.3節の擬似コードとその前置き文を、次へ置換する。

擬似コード（認証パラメータの解析・検出・除去から `verifyOtp` までの全体の流れを示す。Fragment の解析方法の詳細は第3.6.4節の規則に従う。除去はすべて、1回の URL 更新に含める）:

```ts
// 認証パラメータの解析結果。値はこの処理の中でのみ保持し、
// ログ・画面・分析・永続ストレージへ出さない。
type ParsedAuthParams = {
  // Query の token_hash（正常な場合のみ。重複時は null とし magicLinkInvalid を立てる）
  tokenHash: string | null
  // Query の type（正常な場合のみ）
  type: string | null
  // token_hash／type の形式が不正（重複など）の場合に true
  magicLinkInvalid: boolean
  // 未対応認証パラメータ（access_token／refresh_token／code）が
  // Query または Fragment に1つでも存在した場合に true
  hasUnsupported: boolean
}

async function completeMagicLinkCallback() {
  const url = new URL(window.location.href)

  // 手順1〜3: URL 全体（Query と Fragment）を解析し、未対応パラメータを
  // 検出して、除去対象を確定する（第3.6.4節の規則に従う。
  // Fragment 内のルーター形式の解析は第3.6.4節の追加規則に従う）
  const parsed = parseAndCollectAuthParams(url)

  // 手順4: 除去対象をすべて反映した URL へ、1回の replaceState で更新する。
  // pathname、base path、無関係な Query・Fragment は保持する。
  // 除去対象がない場合は URL を変更しない
  const cleaned = buildCleanedUrl(url, parsed)
  if (cleaned.changed) {
    window.history.replaceState(
      window.history.state,
      '',
      cleaned.pathname + cleaned.search + cleaned.hash,
    )
  }

  // 手順5: 未対応パラメータが存在した場合は callback を拒否する。
  // verifyOtp は呼ばず、既存セッションの通常復元のみ許可する
  if (parsed.hasUnsupported) {
    return { kind: 'rejected' as const }
  }

  // 手順6: Magic Link 用パラメータがなければ通常起動として扱う
  if (parsed.tokenHash === null && parsed.type === null && !parsed.magicLinkInvalid) {
    return { kind: 'none' as const }
  }

  // token_hash／type の欠落・重複・type 不正は認証しない
  if (parsed.magicLinkInvalid || parsed.tokenHash === null || parsed.type !== 'email') {
    return { kind: 'invalid' as const }
  }

  // 手順7: Magic Link 用パラメータが正常に存在する場合のみ verifyOtp へ進む
  const { data, error } = await supabase.auth.verifyOtp({
    token_hash: parsed.tokenHash,
    type: 'email',
  })

  if (error || !data.session) {
    return { kind: 'error' as const }
  }

  return { kind: 'verified' as const }
}
```

これは処理順序を示す擬似コードである。実装では初期化 Promise／in-flight 管理により二重実行を防ぐこと、Auth イベント購読を callback 処理より先に開始して二重 bootstrap しないこと、callback 成功後のセッション初期化の唯一の責任者は AuthOrchestrator とすることは、v1.4 の従来規則どおりとする。

## 2. 修正2：Fragment 内のルーター形式と Query の共存への対応

### 2.1 問題の内容

v1.4 第3.6.4節の Fragment 解析は、Fragment 全体を `&` 区切りの segment として処理する仕様である。

しかし、次の形式では認証パラメータを正しく検出できない可能性がある。

```text
#/recipes?access_token=SECRET
```

単純に `&` で分割すると、最初の segment が `/recipes?access_token=SECRET` となり、パラメータ名が `/recipes?access_token` になって `access_token` と完全一致しないため、未対応パラメータとして検出できない。

### 2.2 解析規則の追加（第3.6.4節へ追加）

第3.6.4節の「Fragment 内の認証パラメータの判定」へ、次の規則を追加する。

- Fragment の先頭 `#` を除いた文字列が `/` で始まる場合はルーター形式として扱い、最初の `?` を境に、ルート部分と Query 部分へ分けて解析する。`?` がない場合は全体をルート部分として扱い、パラメータ解析の対象にしない（従来どおり保持する）。
- ルート部分（例：`/recipes`）は保持し、パラメータ名の判定対象に含めない。
- Query 部分は `&` 区切りの segment として、既存の判定規則（各 segment の最初の `=` より前をパラメータ名とし、URL デコード後の名前が `access_token`、`refresh_token`、`code` のいずれかと完全一致する場合に未対応認証パラメータとして検出する）で解析する。
- 未対応パラメータが検出された場合は、その segment のみを Query 部分から除去する。除去後に Query 部分の segment が残らない場合は `?` ごと取り除き、ルート部分のみを残す。
- Query 部分のうち未対応パラメータでない segment（例：`#/recipes?section=top` の `section`）は保持する。segment の順序と文字列表現を可能な限り維持すること、パラメータ名のデコードに失敗した segment は安全側に倒して除去すること等の既存規則は、Query 部分の segment にも同様に適用する。
- ルーター形式でない Fragment（`#access_token=...&refresh_token=...`、`#section=top&access_token=...` 等）は `?` で分割せず、従来どおり Fragment 全体を `&` 区切りの segment として処理する。
- 無関係なルートパス、Query、Fragment の内容は保持する。URL の更新は、Query 側の除去と合わせて引き続き1回の `history.replaceState` で行う。

## 3. テスト項目の追加（第12.8節）

第12.8節「実機・表示テスト」の表へ、次の3件を追加する。

| ID | ケース | 期待結果 |
|---|---|---|
| UI-E4-27 | `#/recipes?access_token=...` 形式の fragment | access_token を除去し、`#/recipes` を保持する |
| UI-E4-28 | `#/recipes?section=top&code=...` 形式の fragment | code だけ除去し、ルート（`#/recipes`）と section を保持する |
| UI-E4-29 | token_hash なしで Query または Fragment に未対応パラメータのみ存在 | 未対応パラメータを除去し、verifyOtp を呼ばず通常セッション復元へ進む |

あわせて、第12.8節末尾の「UI-E4-09〜26 は TokenHash 方式（第3.6節）のコールバック処理に関するケースである」という記述は、「UI-E4-09〜29」と読み替える。

## 4. 変更範囲と非変更事項

本修正で変更するのは、第3.6.3節の処理順序と擬似コード、第3.6.4節の Fragment 解析規則の追加、第12.8節のテスト項目の追加のみである。

次の v1.4 の方針・仕様は変更しない。

- メールの Magic Link を使い、OTP コード入力方式は追加しない。OAuth（Google ログイン等）も追加しない。
- Supabase Auth は PKCE 方式とし、`flowType: 'pkce'`、`detectSessionInUrl: false` を維持する。
- TokenHash は `verifyOtp({ token_hash, type: 'email' })` で検証する方式を変更しない。
- `shouldCreateUser: false` を維持し、新規登録を無効のままにする。初回オーナーアカウントは Dashboard から作成する。
- 既存のセキュリティ方針（認証情報をログ・画面・分析情報・永続ストレージに残さない）、認証処理の順序（callback 先行処理と AuthOrchestrator による初期化）、通常 Query・Hash の保持方針は維持する。
- 新しい機能は追加しない。本書の2点以外の仕様変更は行わない。
- E4 の実装は開始しない。

---

**以上。本書は v1.4 統合設計書に対する修正差分（v1.4.1）であり、レビュー中。ユーザー承認および別途の実装開始承認があるまで実装を開始しない。**
