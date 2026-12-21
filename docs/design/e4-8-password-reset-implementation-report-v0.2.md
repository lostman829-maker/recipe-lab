# レシピ研究所 パスワード再設定フロー 実装報告 v0.2

- 作成日: 2026-12-21
- 状態: 完了レビューR1（`BRIDGE-20261221-e4-8-password-impl-R1`、判定「要修正」）の指摘2件を修正し、再レビュー待ち。本報告の作成はSupabase設定変更・mainマージ・Pages公開・再設定メール送信・実機確認・パスワード操作の承認ではない。
- 正本設計書: `docs/design/e4-8-password-reset-design-v0.4-proposal.md`（固定コミット `a4a998ed7b8a2b4ca40ef6883ef857d56a911a45`、2026-12-21正式承認）
- 実装計画: `docs/design/e4-8-password-reset-implementation-plan-v0.1-proposal.md`（固定コミット `9a2c0364b04de24fe38e14dd01d4fc3718bce146`、レビューPASS・2026-12-21正式承認）
- 前版報告: `docs/design/e4-8-password-reset-implementation-report-v0.1.md`（`f6ea5b8521a1a21c8f0832e0d0c3aac589cfe6c0`、上書きしていない）
- リポジトリ: `lostman829-maker/recipe-lab`（公開）
- 実装ブランチ: `review/e4-8-password-reset-design`
- R1レビュー対象HEAD: `f6ea5b8521a1a21c8f0832e0d0c3aac589cfe6c0`（実装コード `4c6af011688c7f463cc2d3c54ddf5cc714214c68`）
- 修正コードの固定コミット: `17959795515ce01189f5495fc509733d3b40a37b`（親は `f6ea5b8`。本報告のコミットが再レビュー対象HEAD）
- 基準コード: `main` の `1d22fe89f3a8eee0750ef71c714b3ace65787fba`（mainは変更していない）
- 対象: テストユーザーAのみ。テストユーザーBは対象外。新パスワードはユーザー本人がアプリ画面へ直接入力し、チャット・メール・GitHub・ログ等へ記録していない。Admin API／service_role／secret keyは取得・登録・使用していない。

## 1. R1指摘への対応

### 新規-1（高）: 同一タブ内のロック再入・重複操作が遅延実行され得る

- `src/auth/authMutationLock.ts` に同一タブ内の取得待ち・保持中フラグ（`activeInTab`）を追加した。`runExclusive` の呼び出し時点で同期的に立て、取得・実行の完了（成功・失敗・タイムアウト・例外のいずれでも）で下ろす。
- 同一インスタンス（同一タブ）で取得待ち・保持中の間に来た再入・重複要求は、Web Locksのキューへ並べず `{ status: 'busy' }` として即時に拒否し、対象処理を実行しない。先行処理が取得タイムアウト（10秒）より短く終わっても、後続が解放後に遅れて実行されることはない。単なるタイムアウトには依存しない。
- 別タブ（別インスタンス）の要求は従来どおりWeb Locksのキュー＋取得タイムアウトで直列化される。ロック非対応時の `unavailable` とフォールバック禁止は従来どおり。
- 全ロック参加経路（再設定送信、code交換、明示的中断、通常ログイン、通常ログアウト、残留マーカー掃除、期限切れフラグ掃除）は同一のロックインスタンスを共有するため、このガードが全経路に効く。各経路の既存の「取得できなかった場合」の扱い（`busy` 等の固定文言、安全中止）へそのまま接続される。
- 解放完了後の同一タブ操作は通常どおり取得できる（テストで確認）。claim終了直後などロック解放完了前の同一タブ要求は `busy` になり、解放後に再操作すれば実行できる。抑止表示からの明示的中断もこの扱いであり、既存テストは解放完了を待ってから中断するよう明示した。

### 新規-2（高）: セッション確認失敗をセッション不在と誤認する

- `src/auth/authOrchestrator.ts` の `requestPasswordReset()`（送信経路）と `exchangeUnderLock()`（交換経路）で、ロック取得後の `fetchSession()` 失敗を `existing = null` として続行していた箇所を修正した。
- 送信経路: 確認不能の場合は安全中止し、`resetPasswordForEmail` を呼ばず、要求フラグの作成・上書きも行わない（既存フラグは不変）。戻り値は固定文言（`RESET_GENERIC_FAILURE_MESSAGE`）による再試行案内。
- 交換経路: 確認不能の場合は安全中止し、`exchangeCodeForSession` を呼ばず、要求フラグの消費・消去も抑止マーカー作成も行わない（既存フラグは不変）。ログイン画面へ戻し、固定文言（`RESET_GENERIC_FAILURE_MESSAGE`）の通知表示とする。通常起動への接続（`continue`）もしない。
- セッション同一性が不一致・確認不能の場合に `updateUser` も自動サインアウトも行わない規則、全 `signOut` が共通関数経由で `scope: 'local'` のみであることは変更していない。

### R1で解消確認・許容とされた点

- 計画補強テスト新規-1（storageイベントによる起動済みタブの抑止切替）と新規-2（起動時マーカー残留掃除）: 変更なし。今回のテスト実行でもPASSを維持した。
- `src/index.css` の最小スタイル追加: 許容判定のため変更なし。

## 2. 差分ファイル一覧（R1対象HEAD `f6ea5b8` との比較）

| ファイル | 変更内容 | 対応する指摘 |
|---|---|---|
| `src/auth/authMutationLock.ts` | 同一タブ内ガード（`activeInTab`）と即時 `busy` 拒否、ヘッダーコメント更新 | 新規-1 |
| `src/auth/authOrchestrator.ts` | 送信・交換両経路のセッション確認失敗時の安全中止 | 新規-2 |
| `scripts/e4-password-reset-checks.ts` | 回帰テスト追加・更新（下記第3節） | 新規-1・新規-2 |
| `docs/design/e4-8-password-reset-implementation-report-v0.2.md`（本書） | 修正報告（新規バージョン。v0.1は上書きしていない） | — |

変更していないもの: 設計書・実装計画・前版報告、`src/data/supabase.ts`、`.github/workflows/`、`vite.config.ts`、`supabase/migrations/`、Supabase設定、main。

## 3. テスト実行結果（2026-12-21実行）

実Supabaseへ接続せず、認証メールも送信していない。モック検証のみ。

| コマンド | 結果 |
|---|---|
| `npm run test:e4` | 全件PASS。auth 68、login 53、orchestrator 46、home 59、settings 46、write 85、live 39、password-reset 70（合計466） |
| `npm run test:e4:security` | 30 passed、0 failed |
| `npm run test:e3` | PASS（e3-checks 79 passed、e3-dexie-checks 28 passed） |
| `npm run build` | 成功 |
| `npm run lint` | 0 errors、9 warnings（既存警告のみ） |

追加・更新した回帰テスト（`scripts/e4-password-reset-checks.ts`、password-resetは64件から70件へ）:

- 更新: 同一タブ再入（入れ子）は取得タイムアウトではなく即時 `busy` で実行されない。
- 追加: 同一タブの独立した同時呼び出しで、外側処理が取得タイムアウトより短く終わっても2回目が解放後に実行されない。解放後の同一タブ操作は通常どおり取得できる。
- 追加: 同一タブで `signOut()` を重ねても `doSignOut`（SDK `signOut`）は1回だけ。
- 追加: 同一タブで明示的中断を重ねても2回目は `busy` で遅延実行されず、SDK `signOut` は1回だけ。
- 追加: 送信経路でセッション確認に失敗した場合、`resetPasswordForEmail` を呼ばず、既存の要求フラグも変更せず、固定文言で再試行案内になる。
- 追加: 交換経路でセッション確認に失敗した場合、`exchangeCodeForSession` を呼ばず、要求フラグを消費・消去せず、マーカーも作らず、固定文言の通知表示になる。
- 更新: 分類Fの明示的中断テストは、claim終了に伴うロック解放の完了を待ってから中断するよう明示した（解放前の同一タブ要求が `busy` になるのは新規-1ガードの想定どおり）。

未実施（実環境範囲、設計第10.2節）: Safariでの送信→受信→着地→新パスワード設定→通常ログイン（AUTH-04、AUTH-17側面2）、iPhone実機UI確認、実機Web Locks利用可否等。いずれも個別承認後の実行工程で実施する。

## 4. 未確認事項の状態（確認済みとして扱っていない）

- テストユーザーAの登録メール受信可否: 未確認。
- Supabase Auth設定の現在値: 未確認。変更も確認もしていない（実行直前に再確認する）。
- 再設定リンクの実有効期限: 未確認。フラグ有効時間は30分（実リンク期限が短ければ短い方）。
- iPhone実機のWeb Locks利用可否: 未確認。実行時の機能検出を必須とし、利用できない環境では送信・交換を開始しない。
- `exchangeCodeForSession` 戻り値のAMR等の有無: 未確認。判定の正本はclaim＋交換成功。
- SDKのセッション参照挙動: 未確認。参照保持を前提にしていない。

## 5. 実行状態

R1指摘2件の修正完了・再レビュー待ち。Supabase設定変更、mainマージとPages公開、テストユーザーA宛て再設定メール送信（再送も都度承認）、実機での新パスワード設定・通常ログイン確認は、いずれも未承認・未実施である。

以上。
