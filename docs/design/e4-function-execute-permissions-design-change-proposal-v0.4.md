# レシピ研究所 E4 関数 EXECUTE 権限 設計変更案 v0.4

- 状態: 設計変更案（未承認）。ChatGPT の再レビューとユーザーの承認を待つ。本書の作成時点では修正を実施していない。
- 作成日: 2026-12-14
- 改訂履歴:
  - v0.1（コミット `0d369b6`）: 初版。調査方針と変更対象の整理は技術レビューで概ね妥当とされたが、SQL 案に修正が必要と指摘された。
  - v0.2（コミット `aa7ce01`）: 技術レビュー指摘への対応。(1) 既定権限（`pg_default_acl`）のグローバル設定とスキーマ固有設定を追加調査し、再発防止 SQL を修正した。(2) service_role の扱いを anon 対策とは分けて整理し、未決事項として明示した。(3) 変更前の `pg_default_acl` の状態を記録し、正確に復元できるロールバック SQL 案に修正した。v0.1 は履歴として残す。
  - v0.3（コミット `2dc7e21`）: 技術レビュー指摘への対応。(1) 第5.1〜5.3節の SQL について、マイグレーション全体を単一トランザクションとして扱うことを明記し、BEGIN は全体の先頭に1回、COMMIT は全処理の最後に1回となるよう整理した。(2) 第4.1節の権限表に service_role 列を追加し、未決事項であることと確定範囲では現状維持することを明示し、「所有者のみ」という表現との矛盾を修正した。(3) 関数作成ロールの運用ルールを補足した。v0.2 は履歴として残す。
  - v0.4（本書）: v0.3 再レビューでの追加調査依頼への対応。第5.3節のグローバル既定権限変更が public スキーマ以外へ与える影響を追加調査し（追加調査報告 `e4-function-execute-permissions-global-default-privileges-investigation-v0.1.md`）、影響範囲の記述（第4.3節・第6章）、拡張機能作成時の運用ルール（第4.4節）、検証項目（第7章）、未確認事項（第10章）を補足した。SQL 案（第5章）、確定範囲、service_role の未決事項としての扱い、ロールバック方法は v0.3 から変更していない。v0.3 は履歴として残す。
- 契機: E4-0 実施（実装準備計画 v1.7、コミット `2783fbe` 基準）で SEC-E4-03 が保留となったこと。作成系 RPC 3本すべてに anon の EXECUTE 権限が残っており、計画書の条件「実行権限が残っている、または実行不可を証明できない場合は東京プロジェクトで RPC を呼び出さず保留とする」に従い、RPC を呼び出さず保留とした。E4-0 は未完了、E4-1 以降には進んでいない。
- 基準文書: 承認済み詳細設計 v1.5.1、承認済み E4-0 変更計画 v1.6、承認済み認証設計変更 v1.0、実装準備計画 v1.7、マイグレーション 0001（`0001_p01_e2.sql`）・0002（`0002_e2_review_fixes.sql`）および NOTES。
- 対象プロジェクト: 東京プロジェクト（ref `wpwezlcdspmowfznlyvf`、ap-northeast-1）。
- 調査方法: すべて読み取り専用。Management API 経由の読み取り専用 SQL（`pg_proc`、`pg_default_acl`、`pg_roles`、`pg_auth_members`、`pg_event_trigger`、`has_function_privilege`、`auth.uid()` の定義読み取り）、マイグレーション原文の読み取り、ローカルコード（`src/`、`scripts/`）の読み取り、PostgreSQL 公式文書の確認。RPC の実行、GRANT / REVOKE の実行、設定変更、データ操作は行っていない。
- 本書に機密情報・認証情報・実際の個人情報は含まない。

## 1. 現在の権限状態

### 1.1 既存関数の EXECUTE 権限

public スキーマの全関数は17本で、全関数に anon / authenticated / service_role の EXECUTE 権限が付与されている。PUBLIC の EXECUTE が残っているのは `rls_auto_enable` の1本のみである（2026-12-14 読み取り確認）。

| 関数 | 戻り値 | SECURITY | search_path | トリガー数 | anon | PUBLIC | authenticated | service_role |
|---|---|---|---|---|---|---|---|---|
| `create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)` | jsonb | DEFINER | `''` | 0 | あり | なし | あり | あり |
| `create_recipe_version(text, uuid, text, jsonb, jsonb)` | jsonb | DEFINER | `''` | 0 | あり | なし | あり | あり |
| `create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)` | jsonb | DEFINER | `''` | 0 | あり | なし | あり | あり |
| `set_current_version(uuid, uuid)` | jsonb | DEFINER | `''` | 0 | あり | なし | あり | あり |
| `get_sync_changes(bigint, bigint, integer)` | jsonb | DEFINER | `''` | 0 | あり | なし | あり | あり |
| `fn_request_hash(text, jsonb)` | text | DEFINER | `''` | 0 | あり | なし | あり | あり |
| `canonicalize_jsonb(jsonb)` | jsonb | INVOKER | 未設定 | 0 | あり | なし | あり | あり |
| `fn_assign_sync_revision()` | trigger | DEFINER | `''` | 9 | あり | なし | あり | あり |
| `fn_record_deletion()` | trigger | DEFINER | `''` | 2 | あり | なし | あり | あり |
| `fn_touch_parent_recipe()` | trigger | DEFINER | `''` | 2 | あり | なし | あり | あり |
| `fn_handle_new_user()` | trigger | DEFINER | `''` | 1（auth.users） | あり | なし | あり | あり |
| `fn_recipes_maintain()` | trigger | INVOKER | 未設定 | 1 | あり | なし | あり | あり |
| `fn_cooking_records_maintain()` | trigger | INVOKER | 未設定 | 1 | あり | なし | あり | あり |
| `fn_tags_maintain()` | trigger | INVOKER | 未設定 | 1 | あり | なし | あり | あり |
| `fn_touch_updated_at()` | trigger | INVOKER | 未設定 | 1 | あり | なし | あり | あり |
| `fn_forbid_version_change()` | trigger | INVOKER | 未設定 | 3 | あり | なし | あり | あり |
| `rls_auto_enable()` | event_trigger | DEFINER | `pg_catalog` | 0（イベントトリガー `ensure_rls`） | あり | **あり** | あり | あり |

- 全関数の所有者は `postgres` である。
- 対象16本（`rls_auto_enable` を除く）の `proacl` はすべて同一で、`{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}` である（2026-12-14 読み取り確認。第8章のロールバックで復元すべき変更前状態として記録する）。
- `rls_auto_enable` の `proacl` は `{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}`（先頭の `=X` が PUBLIC）である。本プロジェクトのマイグレーションで作成した関数ではなく、Supabase プラットフォーム側の関数である（イベントトリガー `ensure_rls`、ddl_command_end で発火、新規テーブルへの RLS 自動有効化用と見られる）。本変更案の対象外とする（第4章）。

### 1.2 既定権限（pg_default_acl）の現在の状態

v0.2 で追加調査した結果は次のとおりである（2026-12-14 読み取り確認）。

**グローバル既定権限**: `defaclnamespace = 0` のエントリは、どのロールについても**存在しない**（0件）。したがってグローバル設定は PostgreSQL の組み込み既定（hard-wired default）のままであり、関数については**作成時点で PUBLIC に EXECUTE が自動付与される**。

**スキーマ固有の既定権限**（関数 `defaclobjtype = 'f'` のうち、本件に関係するもの）:

| 作成ロール | スキーマ | defaclacl |
|---|---|---|
| `postgres` | public | `{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}` |
| `supabase_admin` | public | `{postgres=X/supabase_admin,anon=X/supabase_admin,authenticated=X/supabase_admin,service_role=X/supabase_admin}` |
| `postgres` | storage | `{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}` |

このほか、`supabase_admin` の graphql / graphql_public スキーマに同様のエントリ、`supabase_admin` の extensions / realtime スキーマ、`supabase_auth_admin` の auth スキーマに別のエントリがある（全件は第8.1節に記録する）。型（`'T'`）とスキーマ（`'n'`）のエントリはない。テーブル（`'r'`）・シーケンス（`'S'`）についても public 等に anon 等への全権限の自動付与設定があるが、本書の対象は関数のみである（テーブル側は RLS ポリシーで遮断されていることを E4-0 の SEC-E4-01・02 で確認済み）。

**グローバル設定とスキーマ固有設定の合成規則**（PostgreSQL 公式文書で確認）:

- グローバルエントリが存在すれば、それが組み込み既定を**置き換える**。
- スキーマ固有エントリは、グローバル（または組み込み）既定に**追加される**ものであり、グローバル側で付与された権限をスキーマ固有の REVOKE で打ち消すことはできない。スキーマ固有の REVOKE が有効なのは、対応するスキーマ固有の GRANT を取り消す場合のみである。
- 既定権限を変更できるのは、自分自身または自分がメンバーであるロールが作成するオブジェクトについてのみである。

**実効的な既定権限**（関数を作成した直後、明示的な GRANT / REVOKE を行う前の初期 ACL）:

| 作成ロール / スキーマ | 実効的な初期 EXECUTE 付与先 | 内訳 |
|---|---|---|
| `postgres` / public | PUBLIC、postgres、anon、authenticated、service_role | 組み込み既定（PUBLIC＋所有者）＋スキーマ固有の追加（anon / authenticated / service_role） |
| `supabase_admin` / public | PUBLIC、supabase_admin、postgres、anon、authenticated、service_role | 同上 |
| `postgres` / storage | PUBLIC、postgres、anon、authenticated、service_role | 同上 |
| `postgres` / エントリのないスキーマ | PUBLIC、postgres（所有者） | 組み込み既定のみ |
| その他のロール / 任意のスキーマ | PUBLIC、所有者 | 組み込み既定のみ（グローバルエントリがないため） |

なお、Management API 経由の SQL 実行ロールは `postgres` であることを読み取り確認した（`current_user` / `session_user` とも `postgres`）。マイグレーション適用経路はこのロールである。ダッシュボードの SQL エディタ等、他の経路で関数を作成した場合の作成ロールは未確認である（第10章）。

**ロール属性の確認結果**（読み取り確認）: `postgres` はスーパーユーザーではなく、`supabase_admin` のメンバーでもない（メンバーであるのは anon / authenticated / authenticator / service_role 等）。`supabase_admin` はスーパーユーザーである。したがって `postgres` から `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin …` は実行できない（自分自身またはメンバーであるロールのみ変更可能という規則による）。`service_role` は `rolbypassrls = true`（RLS を迂回する）、`rolcanlogin = false`（直接ログイン不可）である。

## 2. 関数ごとの用途と呼び出し元

### 2.1 アプリから RPC で呼ぶ関数（5本）

| 関数 | 用途 | 呼び出し元 | 関数内の認証チェック |
|---|---|---|---|
| `create_recipe` | レシピ・初版・材料・手順・調理法・タグを原子的に作成 | アプリ（E6 で配線予定。現行コードに呼び出しはまだない） | 先頭で `auth.uid()` を取得し、NULL なら例外 `not authenticated`。所有者はクライアント入力から取らない |
| `create_recipe_version` | 新バージョン作成 | アプリ（同上） | 同上。対象レシピの所有者確認あり |
| `create_cooking_record` | 調理記録とスナップショット作成 | アプリ（同上） | 同上。対象バージョンの所有者確認あり |
| `set_current_version` | 正式バージョン切替（`current_version_id` 変更の唯一の経路） | アプリ（E7 で配線予定） | 同上。レシピ所有者とバージョン所属の確認あり |
| `get_sync_changes` | 同期差分取得 | アプリ同期処理（現行コード `src/data/sync.ts` が `client.rpc('get_sync_changes', …)` で呼ぶ。認証付き実同期は E4 以降） | 同上。`user_sync_state` への初期行挿入（副作用）を含む |

5本とも SECURITY DEFINER、`search_path = ''`、完全修飾参照であり、認証チェックはマイグレーション原文で確認した。ただし、anon で実際に呼んだ場合に例外で拒否されることは、RPC 実行なしには実測証明できない（E4-0 で保留とした理由そのもの）。

### 2.2 内部関数（2本）

| 関数 | 用途 | 呼び出し元 |
|---|---|---|
| `fn_request_hash(text, jsonb)` | 冪等性リクエストハッシュ（SHA-256）計算 | `create_recipe` / `create_recipe_version` / `create_cooking_record` の内部からのみ |
| `canonicalize_jsonb(jsonb)` | ハッシュ前の JSON 正規化（再帰） | `fn_request_hash` の内部と自己再帰のみ。アプリ側には同等のクライアント実装（`src/data/canonical.ts`）があり、RPC では呼ばない |

外部（アプリ・anon・authenticated）から直接呼ぶ必要はない。`fn_request_hash` は SECURITY DEFINER のため、その内部から呼ばれる `canonicalize_jsonb` は所有者権限の文脈で実行される。

### 2.3 トリガー関数（9本）

`fn_assign_sync_revision`、`fn_record_deletion`、`fn_touch_parent_recipe`、`fn_handle_new_user`、`fn_recipes_maintain`、`fn_cooking_records_maintain`、`fn_tags_maintain`、`fn_touch_updated_at`、`fn_forbid_version_change`。

呼び出し元はテーブルトリガー（合計21本、うち `fn_handle_new_user` は auth.users 上の1本）のみであり、アプリから RPC で呼ぶことはない。戻り値型が `trigger` の関数は PostgREST の RPC としても公開されない。PostgreSQL では、トリガー発火時に実行ユーザーの EXECUTE 権限は検査されない（EXECUTE 権限が必要なのはトリガー作成時）。したがって EXECUTE を剥奪してもトリガー動作は止まらない（第6章の検証で裏付ける）。

### 2.4 プラットフォーム関数（1本）

`rls_auto_enable` は Supabase 側のイベントトリガー関数であり、本アプリの用途・呼び出し元はない。戻り値型が `event_trigger` のため RPC としては呼べない。

## 3. 現在の権限設定の問題点

1. **設計意図との不一致（事実）**: 承認済み設計およびマイグレーション 0001 のコメントは「EXECUTE は PUBLIC から剥奪し、authenticated のみに付与する」としているが、実際には全関数に anon の EXECUTE が残っている。作成系 RPC について SEC-E4-03 の期待結果「anon キーだけで作成系 RPC を実行できないこと」を権限情報では証明できず、E4-0 が未完了となっている。
2. **原因（事実と推測の区別）**:
   - 事実: マイグレーション 0001 は全関数について `revoke all … from public` のみを行い、API 関数5本に `grant execute … to authenticated` を行っている。anon への明示的な REVOKE はない。
   - 事実: グローバル既定権限のエントリはなく、組み込み既定により作成時点で PUBLIC に EXECUTE が付与される。あわせて、public スキーマ固有の既定権限により anon / authenticated / service_role へも EXECUTE が追加付与される（第1.2節）。
   - 推測: 関数作成時点で上記の初期 ACL（PUBLIC＋anon＋authenticated＋service_role）が付き、マイグレーションの `revoke … from public` で PUBLIC のみが消え、anon 等が残ったものと見られる。service_role の EXECUTE も同じ経路と見られる。
3. **v0.1 の再発防止 SQL の不足（事実）**: v0.1 は `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated, service_role;` のみを提案していた。これはスキーマ固有の追加付与（anon 等）を取り消すだけで、組み込み既定による PUBLIC への自動付与は残る。スキーマ固有の REVOKE ではグローバル（組み込み）既定の付与を打ち消せないため、この SQL だけでは将来作成される関数が PUBLIC（すなわち anon を含む全ロール）から実行可能になってしまう。再発防止には、グローバル既定権限に対する `REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`（`IN SCHEMA` を付けない形）が別途必要である（第5.3節）。
4. **現時点の実害評価**: API 関数5本は関数内で `auth.uid()` を検査し、未認証なら例外を送出する設計であるため、anon 実行でデータが作成・取得できる可能性は低いと見られる。ただしこれは未実測であり、防御が関数内チェックのみに依存している状態は、設計意図（権限でも遮断する二重防御）から外れている。内部関数・トリガー関数への anon EXECUTE は、直接呼べても戻り値型や用途の制約から実害は限定的と見られるが、不要な公開面である。
5. **再発要因**: 既定権限が現状のままでは、今後追加する関数にも同じ付与が自動で付く。関数ごとの REVOKE だけでは再発防止にならない。あわせて、`supabase_admin` が public スキーマに関数を作成した場合は、その既定権限（PUBLIC＋anon 等の追加）を `postgres` から変更できないため、同じ問題が再発しうる（第4.3節）。

## 4. 変更後に期待する権限状態

対象は本プロジェクトのマイグレーションで作成した16本とし、`rls_auto_enable`（プラットフォーム関数）は変更しない。プラットフォーム側のオブジェクトを変更すると、Supabase 側の更新で戻る・不整合になる可能性があるためである。`rls_auto_enable` に PUBLIC EXECUTE が残る点は記録に留め、必要なら別途扱う。

### 4.1 確定範囲（anon / PUBLIC 対策）

| 区分 | 関数 | anon | PUBLIC | authenticated | service_role |
|---|---|---|---|---|---|
| API 関数5本 | `create_recipe`、`create_recipe_version`、`create_cooking_record`、`set_current_version`、`get_sync_changes` | 剥奪 | 剥奪（現状なし、明示） | **維持** | 現状維持（未決事項。第4.2節） |
| 内部関数2本 | `fn_request_hash`、`canonicalize_jsonb` | 剥奪 | 剥奪（現状なし、明示） | 剥奪 | 現状維持（未決事項。第4.2節） |
| トリガー関数9本 | 第2.3節の9本 | 剥奪 | 剥奪（現状なし、明示） | 剥奪 | 現状維持（未決事項。第4.2節） |

所有者 `postgres` の EXECUTE は維持される（所有者権限は剥奪対象にしない）。service_role の EXECUTE は、API 関数5本・内部関数2本・トリガー関数9本のいずれについても未決事項であり、確定範囲では現状維持する（第4.2節）。

再発防止として既定権限もあわせて変更する（第5.3節）。変更後の実効的な初期 ACL は、`postgres` が public スキーマに作成する関数について所有者と service_role のみ（PUBLIC・anon・authenticated への自動付与なし。service_role は未決事項のため確定範囲では現状維持であり、第5.3節の期待値 `{postgres=X/postgres,service_role=X/postgres}` と一致する）となることを期待する。あわせてグローバル既定の PUBLIC 付与を止めるため、`postgres` が他のスキーマに作成する関数についても PUBLIC への自動付与はなくなる（ただし storage 等、スキーマ固有の追加付与が残るスキーマでは、その追加分は残る。第4.3節）。

### 4.2 service_role の扱い（未決事項）

service_role の EXECUTE 剥奪は、anon 対策とは分けて判断する。今回の SEC-E4-03 を PASS にするために必要なのは「anon から実行できないこと」の証明であり、service_role の剥奪はその条件に含まれない。したがって本書では service_role の扱いを**未決事項**として明示し、確定範囲の SQL には含めない（判断後に追加する条件付き SQL として第5.4節に分けて示す）。

判断材料は次のとおりである。

- **現在の利用経路**: 存在しない。service_role キーは未取得・未登録であり、service_role 経由の正規利用経路はない（事実）。また `service_role` ロールは直接ログイン不可（`rolcanlogin = false`）であり、到達経路は PostgREST 経由（service_role キー使用時）か、`postgres` 等からの SET ROLE に限られる。
- **現状の EXECUTE が実際に使えるか**: API 関数5本は `auth.uid()`（JWT の `sub` クレーム。定義を読み取り確認済み）が NULL なら例外を送出する。service_role キーの JWT には通常 `sub` が含まれないため、PostgREST 経由で service_role として呼んでも `not authenticated` で拒否される見込みである（推測。未実測）。つまり現状の service_role EXECUTE は、API 関数については実質的に利用できない権限である可能性が高い。
- **剥奪することで得られる効果**: 設計意図「authenticated のみ」との一致、最小権限の徹底。ただし下記のとおり、実質的な防御効果は限定的と見られる。
- **剥奪しない場合のセキュリティ上の影響**: service_role キーを保持する者は、もともと RLS を迂回でき（`rolbypassrls = true`）、テーブルへの全権限も付与されているため、関数 EXECUTE の有無で到達できるデータの範囲は実質変わらない。残るのは設計意図との不一致と、将来関数内チェックの前提が変わった場合の公開面である。
- **Supabase 内部処理・将来の管理処理への影響**: 対象16本は本アプリ固有の関数であり、プラットフォーム側の内部処理がこれらを呼ぶことは考えにくい（推測。未確認）。将来、Admin API 等の管理処理からこれらの関数を呼ぶ必要が生じた場合は、別途承認のうえで必要な関数にのみ再付与すればよい。ただし上記のとおり、その場合も `auth.uid()` チェックの扱いをあわせて設計する必要がある。
- **既定権限への波及**: service_role を剥奪する判断となった場合は、既存関数だけでなく、public スキーマ固有の既定権限の service_role 自動付与もあわせて止めるのが整合的である（第5.4節）。維持する判断となった場合は、既存・既定とも現状維持とする。

内部関数2本・トリガー関数9本の service_role についても、同じ判断に揃える形で条件付き SQL に含めた。これらには service_role からの正規の呼び出し経路がなく、トリガー発火時に EXECUTE は検査されないため、剥奪しても既存動作への影響はない見込みである。

### 4.3 変更できない範囲・残る範囲

- **`supabase_admin` の既定権限**: `postgres` はスーパーユーザーではなく `supabase_admin` のメンバーでもないため、`supabase_admin` が public スキーマに関数を作成した場合の初期 ACL（PUBLIC＋anon / authenticated / service_role の追加）は変更できない。プラットフォーム側の操作で public スキーマに関数が作成された場合は、作成後に権限状態を確認し、必要なら関数ごとに REVOKE する運用が必要になる（所有者が `postgres` でない場合は REVOKE 自体が可能かも未確認。第10章）。
- **public 以外のスキーマへの影響**: グローバル既定の PUBLIC 付与停止は、`postgres` が今後作成する全スキーマの関数に効く。これはスキーマ固有の REVOKE ではグローバル側の付与を打ち消せないという PostgreSQL の仕様上、public スキーマだけに限定できない不可分な影響である（追加調査報告 第5章）。実環境では、現時点で `postgres` が関数を作成できる既存スキーマは public と extensions の2つのみであり（auth、storage、realtime、vault、graphql、graphql_public、pgbouncer、pg_catalog、information_schema では CREATE 権限がない）、public 以外の `postgres` 所有関数は extensions の拡張機能メンバー関数49本（pgcrypto、uuid-ossp、pg_stat_statements）のみである。既存関数の権限は既定権限の変更では変わらないため、既存の extensions 49本やプラットフォーム関数は不変である。影響を受けるのは、変更後に `postgres` が extensions 等に新規作成する関数（拡張機能の新規有効化・更新を含む）であり、初期 ACL が所有者のみとなるため、利用者文脈で呼ぶ関数には明示 GRANT が必要になる（第4.4節の運用ルール）。storage スキーマ等、スキーマ固有の追加付与（anon 等）のエントリ自体は本変更の対象外とし、現状維持とする（現時点で `postgres` は storage に CREATE できない）。本アプリの関数は public スキーマにのみ作成する前提である。
- **テーブル・シーケンスの既定権限と権限**: 本変更は関数のみが対象であり、テーブルの SELECT 等の権限（anon にも付与され RLS で遮断されている現状）は変更しない。その扱いは本書の範囲外とし、必要なら別途設計変更として扱う。

### 4.4 関数作成ロールの運用ルール

`supabase_admin` 等、`postgres` 以外のロールで関数が作成された場合は、そのロールの既定権限（第1.2節）により同じ問題（anon / PUBLIC 等への EXECUTE 自動付与）が再発しうる。再発防止のため、次の運用ルールを定める。

- アプリ用関数の作成ロールは原則 `postgres` に統一する。マイグレーション適用経路（Management API、実行ロール `postgres`）以外でアプリ用関数を作成しない。
- マイグレーション適用後は、関数の所有者と EXECUTE 権限を読み取り確認する（第7章の検証に含める）。
- 想定外の作成ロールや権限状態があれば、追加の変更を行わず停止して報告する。
- 独断で追加 REVOKE 等を実行しない。対処が必要な場合は、別途承認を得てから行う。
- 拡張機能を `postgres` ロールで新規有効化・更新した場合、その拡張機能の関数は変更後のグローバル既定により PUBLIC へ自動付与されず、初期 ACL が所有者のみとなる（extensions スキーマには `postgres` のスキーマ固有エントリがないため）。有効化・更新後は、作成された関数の所有者と EXECUTE 権限を読み取り確認し、利用者文脈（anon / authenticated）で呼ぶ必要がある関数については、明示 GRANT の要否を判断して別途承認を得てから付与する。想定外の権限状態があれば、追加の変更を行わず停止して報告する。
- 新規スキーマを作成して関数を置く場合も同様に、初期 ACL は所有者のみとなる前提で、必要なロールへの明示 GRANT をマイグレーションに含める。

## 5. 必要な GRANT / REVOKE の SQL 案

実行はしない。承認後に、新規マイグレーション（例: `0003_function_execute_permissions.sql`）として適用する想定の案である。REVOKE / GRANT は冪等であり、再実行しても結果は変わらない。適用順序は、既存関数への REVOKE を先に行い、既定権限の変更を後に行う（順序自体に依存関係はないが、検証を分かりやすくするため）。service_role に関する SQL は確定範囲に含めず、第5.4節に条件付きとして分ける。

**トランザクション境界**: 第5.1〜5.3節の SQL は、マイグレーション全体を単一トランザクションとして扱う。`BEGIN` は全体の先頭（第5.1節の冒頭）に1回だけ置き、第5.1〜5.3節の処理をすべて同一トランザクションに含め、`COMMIT` は全処理の最後（第5.3節の末尾）に1回だけ置く。途中で失敗した場合は全体をロールバックし、部分適用の状態を残さない。第5.2節・第5.3節の SQL には `BEGIN` / `COMMIT` を置かない（第5.1節の `BEGIN` が先行して単独でコミットされることはない）。

### 5.1 API 関数5本（確定範囲）

```sql
-- マイグレーション全体（第5.1〜5.3節）の単一トランザクション開始。
-- BEGIN はここ（全体の先頭）の1回のみ。COMMIT は第5.3節の末尾の1回のみ。
begin;

-- anon / PUBLIC を剥奪し、authenticated のみ残す
-- （service_role は未決事項のためここでは触れない。第5.4節）
revoke all on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)
  from public, anon;
revoke all on function public.create_recipe_version(text, uuid, text, jsonb, jsonb)
  from public, anon;
revoke all on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)
  from public, anon;
revoke all on function public.set_current_version(uuid, uuid)
  from public, anon;
revoke all on function public.get_sync_changes(bigint, bigint, integer)
  from public, anon;

-- authenticated への付与を明示的に再確認する（冪等）
grant execute on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)
  to authenticated;
grant execute on function public.create_recipe_version(text, uuid, text, jsonb, jsonb)
  to authenticated;
grant execute on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)
  to authenticated;
grant execute on function public.set_current_version(uuid, uuid)
  to authenticated;
grant execute on function public.get_sync_changes(bigint, bigint, integer)
  to authenticated;
```

### 5.2 内部関数2本・トリガー関数9本（確定範囲）

```sql
-- 第5.1節で開始した同一トランザクション内の処理（BEGIN / COMMIT は置かない）
-- 内部関数2本: anon / PUBLIC / authenticated を剥奪
revoke all on function public.fn_request_hash(text, jsonb)
  from public, anon, authenticated;
revoke all on function public.canonicalize_jsonb(jsonb)
  from public, anon, authenticated;

-- トリガー関数9本: anon / PUBLIC / authenticated を剥奪
revoke all on function public.fn_assign_sync_revision()
  from public, anon, authenticated;
revoke all on function public.fn_record_deletion()
  from public, anon, authenticated;
revoke all on function public.fn_touch_parent_recipe()
  from public, anon, authenticated;
revoke all on function public.fn_handle_new_user()
  from public, anon, authenticated;
revoke all on function public.fn_recipes_maintain()
  from public, anon, authenticated;
revoke all on function public.fn_cooking_records_maintain()
  from public, anon, authenticated;
revoke all on function public.fn_tags_maintain()
  from public, anon, authenticated;
revoke all on function public.fn_touch_updated_at()
  from public, anon, authenticated;
revoke all on function public.fn_forbid_version_change()
  from public, anon, authenticated;
```

### 5.3 再発防止: 既定権限の変更（確定範囲）

グローバルとスキーマ固有の**両方**が必要である。どちらか一方だけでは不十分である。

- スキーマ固有の REVOKE だけでは、組み込み既定による PUBLIC への自動付与が残る（v0.1 の不足点）。
- グローバルの REVOKE（PUBLIC 停止）だけでは、public スキーマ固有の追加付与（anon / authenticated）が残る。

```sql
-- 第5.1節で開始した同一トランザクション内の処理（BEGIN は置かない）
-- (a) グローバル既定権限: 組み込み既定の PUBLIC への EXECUTE 自動付与を止める
--     IN SCHEMA を付けない形でなければならない（公式文書の例示どおり）。
--     これにより postgres のグローバルエントリが新規作成される見込みである。
alter default privileges for role postgres
  revoke execute on functions from public;

-- (b) public スキーマ固有の既定権限: anon / authenticated への追加付与を取り消す
--     （service_role は未決事項のためここでは触れない。第5.4節）
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;

-- マイグレーション全体（第5.1〜5.3節）の単一トランザクション終了。
-- COMMIT はここ（全処理の最後）の1回のみ。途中で失敗した場合は全体をロールバックする。
commit;
```

変更後の `pg_default_acl` の期待状態（適用後に読み取り確認し、一致しなければ停止して報告する。期待値は未実測である）:

| 作成ロール / スキーマ / 種別 | 変更前 | 変更後の期待値 |
|---|---|---|
| `postgres` / グローバル / 関数 | エントリなし | `{postgres=X/postgres}` のエントリが新規作成される見込み |
| `postgres` / public / 関数 | `{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}` | `{postgres=X/postgres,service_role=X/postgres}`（service_role 剥奪判断の場合は `{postgres=X/postgres}`） |
| `supabase_admin` / public / 関数 | `{postgres=X/supabase_admin,anon=X/supabase_admin,authenticated=X/supabase_admin,service_role=X/supabase_admin}` | 変更なし（変更不可。第4.3節） |
| その他のエントリ | 第8.1節のとおり | 変更なし |

### 5.4 service_role に関する条件付き SQL（未決事項・判断後にのみ追加）

service_role を剥奪する判断となった場合にのみ、以下を追加する。維持する判断となった場合は実行しない。

```sql
begin;

-- 既存16本から service_role を剥奪
revoke all on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)
  from service_role;
revoke all on function public.create_recipe_version(text, uuid, text, jsonb, jsonb)
  from service_role;
revoke all on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)
  from service_role;
revoke all on function public.set_current_version(uuid, uuid)
  from service_role;
revoke all on function public.get_sync_changes(bigint, bigint, integer)
  from service_role;
revoke all on function public.fn_request_hash(text, jsonb)
  from service_role;
revoke all on function public.canonicalize_jsonb(jsonb)
  from service_role;
revoke all on function public.fn_assign_sync_revision()
  from service_role;
revoke all on function public.fn_record_deletion()
  from service_role;
revoke all on function public.fn_touch_parent_recipe()
  from service_role;
revoke all on function public.fn_handle_new_user()
  from service_role;
revoke all on function public.fn_recipes_maintain()
  from service_role;
revoke all on function public.fn_cooking_records_maintain()
  from service_role;
revoke all on function public.fn_tags_maintain()
  from service_role;
revoke all on function public.fn_touch_updated_at()
  from service_role;
revoke all on function public.fn_forbid_version_change()
  from service_role;

-- public スキーマ固有の既定権限の service_role 自動付与も止める
alter default privileges for role postgres in schema public
  revoke execute on functions from service_role;

commit;
```

### 5.5 補足

- `revoke all` は EXECUTE 以外の権限も含むが、関数に対する権限は EXECUTE のみであるため問題ない。
- 関数シグネチャは現在の定義と一致させている。適用前に読み取り確認でシグネチャと変更前状態（第8.1節）が変わっていないことを再確認し、変わっていれば停止して報告する。
- マイグレーションとしての扱い: 0001・0002 は書き換えず、新規ファイルとして追加する。適用は Management API 経由（実行ロール `postgres`）を想定するが、適用自体が別途承認事項である。

## 6. 既存機能への影響

- **authenticated の正規利用**: API 関数5本の authenticated EXECUTE は維持するため、ログイン済みユーザーの RPC 呼び出し（同期の `get_sync_changes` を含む）は従来どおり実行できる。内部関数 `fn_request_hash` / `canonicalize_jsonb` は SECURITY DEFINER 関数（作成系 RPC）の内部から所有者権限の文脈で呼ばれるため、authenticated の EXECUTE がなくても作成系 RPC の動作は変わらない。
- **トリガー動作**: トリガー発火時に EXECUTE 権限は検査されないため、21本のトリガー（同期リビジョン採番、削除記録、親レシピ touch、不変性チェック、`fn_handle_new_user` による profiles / user_sync_state 初期化等）は従来どおり発火する。
- **anon 利用**: アプリに anon で RPC を呼ぶ経路はない（現行コードの読み取り確認でも、RPC 呼び出しは `get_sync_changes` のみで、認証付き利用が前提）。anon からの関数実行が遮断されても既存機能への影響はない。
- **service_role 利用**: 未決事項として第4.2節に整理した。現状の利用経路はなく、API 関数については `auth.uid()` チェックにより実質利用できない見込みであるため、剥奪・維持のいずれでも既存機能への影響はない見込みである。
- **既定権限の変更**: 今後作成する関数のみに影響し、既存関数には影響しない（既存の extensions 49本、auth / storage / realtime 等のプラットフォーム関数を含む。追加調査報告 第3章）。ただし影響範囲は public スキーマに限らない点に注意する。グローバル既定の PUBLIC 付与停止により、`postgres` がどのスキーマに作成する関数も PUBLIC へ自動付与されなくなる。現時点で `postgres` が作成可能な既存スキーマは public と extensions のみであり、実質的な副作用は「将来 `postgres` が拡張機能を新規有効化・更新した場合、その関数に明示 GRANT が必要になりうる」点と「新規スキーマに関数を置く場合に明示 GRANT が必要になる」点に限定される。新規関数を追加する際は、必要なロールへの明示 GRANT をマイグレーションに含める運用が必要になる。この運用ルールを NOTES 等に記録することを提案する。Supabase のダッシュボードや他ツールが「作成直後に anon/authenticated/PUBLIC から呼べる」前提で動く可能性は未確認である（第10章）。
- **テーブル権限**: 本変更は関数のみが対象であり、テーブルの権限は変更しない。

## 7. 修正後の検証方法

既存の安全条件（実データ本文を取得しない、危険性が排除できない RPC を実行しない、検証のためのデータ作成・変更・削除を行わない）を維持する。

1. **権限情報の読み取り確認（主検証）**: 適用後、読み取り専用 SQL で public スキーマ全関数の `proacl` および `has_function_privilege`（anon / authenticated / service_role）と PUBLIC 付与の有無を確認し、第4章の期待状態と一致することを確認する。あわせて `pg_default_acl` を全件読み取り、第5.3節の期待状態（グローバルエントリの新規作成、public スキーマ固有エントリの変更、`supabase_admin` のエントリが不変であること）と一致することを確認する。あわせて、public 以外の `postgres` 所有関数（extensions の49本）の `proacl` が適用前後で不変であることを読み取り確認し、既存関数に影響が及んでいないことを裏付ける。期待値と異なる場合は、追加の変更を行わず停止して報告する。
2. **SEC-E4-03 の判定**: 作成系 RPC 3本について anon EXECUTE（および PUBLIC 経由の実行可能性）が存在しないことを権限情報で証明できれば、実装準備計画 v1.7 の条件「権限情報等の読み取り確認で実行不可を十分に証明できる場合は、その根拠を記録し、RPC を呼び出さずに判定する」に従い、RPC を呼び出さずに PASS と判定できる。service_role の扱いが未決・維持のいずれであっても、この判定には影響しない。anon キーでの実アクセス試行は行わない（行う場合も、権限で遮断されることが証明済みの状態でのみ、別途判断する）。
3. **回帰確認**: トリガー21本の存在と有効状態を読み取り確認する。authenticated での実 RPC 動作（作成系・同期）およびトリガー発火の実測は、テストユーザーでの認証付き確認が必要なため、E4-7 / E4-8 の実環境確認の範囲で扱うか、別途承認のうえで E2 挙動テスト相当を実施する。本変更の適用直後に、データ操作を伴う検証は行わない。
4. **記録**: 適用した SQL（条件付き SQL を含めたかどうかと、その判断根拠）、適用前後の権限状態（関数の `proacl` と `pg_default_acl` 全件）、検証結果を記録し、報告する。

## 8. ロールバック方法

権限変更のみであり、データ変更を伴わない。ただし、関数の EXECUTE 権限と既定権限は別物であり、**片方だけを戻しても完全復元にはならない**。既存関数への再 GRANT だけでは既定権限（将来作成される関数の初期 ACL）は戻らず、既定権限の再 GRANT だけでは既存関数の権限は戻らない。両方を実施し、変更前状態と一致することを読み取り確認する。

### 8.1 変更前状態の記録（2026-12-14 読み取り確認）

**関数の `proacl`**: 対象16本すべて `{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}`。`rls_auto_enable` は `{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}`（本変更では触れない）。

**`pg_default_acl` 全件**:

| 作成ロール | スキーマ | 種別 | defaclacl |
|---|---|---|---|
| （グローバル） | — | — | エントリなし（全ロール・全種別） |
| `postgres` | public | 関数 `f` | `{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}` |
| `postgres` | public | テーブル `r` | `{postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}` |
| `postgres` | public | シーケンス `S` | `{postgres=rwU/postgres,anon=rwU/postgres,authenticated=rwU/postgres,service_role=rwU/postgres}` |
| `postgres` | storage | 関数 `f` | `{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}` |
| `postgres` | storage | テーブル `r` | `{postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}` |
| `postgres` | storage | シーケンス `S` | `{postgres=rwU/postgres,anon=rwU/postgres,authenticated=rwU/postgres,service_role=rwU/postgres}` |
| `supabase_admin` | public | 関数 `f` | `{postgres=X/supabase_admin,anon=X/supabase_admin,authenticated=X/supabase_admin,service_role=X/supabase_admin}` |
| `supabase_admin` | public | テーブル `r` | `{postgres=arwdDxtm/supabase_admin,anon=arwdDxtm/supabase_admin,authenticated=arwdDxtm/supabase_admin,service_role=arwdDxtm/supabase_admin}` |
| `supabase_admin` | public | シーケンス `S` | `{postgres=rwU/supabase_admin,anon=rwU/supabase_admin,authenticated=rwU/supabase_admin,service_role=rwU/supabase_admin}` |
| `supabase_admin` | graphql / graphql_public | 関数・テーブル・シーケンス | public と同型（付与先 postgres / anon / authenticated / service_role、付与者 supabase_admin） |
| `supabase_admin` | extensions | 関数・テーブル・シーケンス | `{postgres=X*/supabase_admin}` 等（postgres のみに GRANT OPTION 付き） |
| `supabase_admin` | realtime | 関数・テーブル・シーケンス | 付与先 postgres / dashboard_user |
| `supabase_auth_admin` | auth | 関数・テーブル・シーケンス | 付与先 postgres / dashboard_user |

本変更で触れるのは、`postgres` のグローバル関数エントリ（新規作成）と `postgres` / public / 関数のエントリのみである。他のエントリは変更前後で不変であることを検証で確認する。

### 8.2 ロールバック SQL 案（実行は別途承認）

```sql
begin;

-- (1) 既存関数の EXECUTE 権限を戻す
--     実行ロールが postgres であれば付与者も元どおり postgres となり、
--     proacl は変更前と一致する見込みである。
grant execute on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)
  to anon;
grant execute on function public.create_recipe_version(text, uuid, text, jsonb, jsonb)
  to anon;
grant execute on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)
  to anon;
grant execute on function public.set_current_version(uuid, uuid)
  to anon;
grant execute on function public.get_sync_changes(bigint, bigint, integer)
  to anon;
grant execute on function public.fn_request_hash(text, jsonb)
  to anon, authenticated;
grant execute on function public.canonicalize_jsonb(jsonb)
  to anon, authenticated;
grant execute on function public.fn_assign_sync_revision()
  to anon, authenticated;
grant execute on function public.fn_record_deletion()
  to anon, authenticated;
grant execute on function public.fn_touch_parent_recipe()
  to anon, authenticated;
grant execute on function public.fn_handle_new_user()
  to anon, authenticated;
grant execute on function public.fn_recipes_maintain()
  to anon, authenticated;
grant execute on function public.fn_cooking_records_maintain()
  to anon, authenticated;
grant execute on function public.fn_tags_maintain()
  to anon, authenticated;
grant execute on function public.fn_touch_updated_at()
  to anon, authenticated;
grant execute on function public.fn_forbid_version_change()
  to anon, authenticated;

-- (2) public スキーマ固有の既定権限を戻す
alter default privileges for role postgres in schema public
  grant execute on functions to anon, authenticated;

-- (3) グローバル既定権限を戻す
--     PUBLIC へ再付与することで組み込み既定と同値に戻る見込みである。
--     エントリ自体が削除され「エントリなし」の変更前状態に戻るかは未実測であり、
--     実施後に pg_default_acl を読み取り、第8.1節と照合すること。
alter default privileges for role postgres
  grant execute on functions to public;

commit;
```

service_role の条件付き SQL（第5.4節）を適用していた場合は、あわせて以下も実施する。

```sql
begin;
-- 既存16本へ service_role を戻す（関数一覧は第5.4節と同じ16本）
grant execute on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)
  to service_role;
grant execute on function public.create_recipe_version(text, uuid, text, jsonb, jsonb)
  to service_role;
grant execute on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)
  to service_role;
grant execute on function public.set_current_version(uuid, uuid)
  to service_role;
grant execute on function public.get_sync_changes(bigint, bigint, integer)
  to service_role;
grant execute on function public.fn_request_hash(text, jsonb)
  to service_role;
grant execute on function public.canonicalize_jsonb(jsonb)
  to service_role;
grant execute on function public.fn_assign_sync_revision()
  to service_role;
grant execute on function public.fn_record_deletion()
  to service_role;
grant execute on function public.fn_touch_parent_recipe()
  to service_role;
grant execute on function public.fn_handle_new_user()
  to service_role;
grant execute on function public.fn_recipes_maintain()
  to service_role;
grant execute on function public.fn_cooking_records_maintain()
  to service_role;
grant execute on function public.fn_tags_maintain()
  to service_role;
grant execute on function public.fn_touch_updated_at()
  to service_role;
grant execute on function public.fn_forbid_version_change()
  to service_role;
-- public スキーマ固有の既定権限の service_role 自動付与も戻す
alter default privileges for role postgres in schema public
  grant execute on functions to service_role;
commit;
```

### 8.3 ロールバックの完全性に関する注意

- 単に GRANT を再実行するだけで完全復元できるとは判断しない。ロールバック後は、関数の `proacl` 全件と `pg_default_acl` 全件を読み取り、第8.1節の変更前状態と照合すること。
- 特にグローバル既定権限は、変更前が「エントリなし」である。PUBLIC への再付与で実効的な初期 ACL は組み込み既定と同値に戻る見込みだが、エントリ行自体が削除されて「エントリなし」に戻るかは未実測である。行が残る場合（例: `{postgres=X/postgres,=X/postgres}`）は、実効権限は変更前と同等でもカタログ状態は完全には一致しないため、その差異を記録して報告すること。行の削除を試みる追加操作は、別途判断なしに行わない。
- ロールバック後は SEC-E4-03 が再び保留状態に戻る点に注意する。

## 9. E4-0 の SEC-E4-03 を再実施する条件

1. 本設計変更案について ChatGPT の再レビューを受け、ユーザーの承認を得ること。承認なしに GRANT / REVOKE を実行しない。あわせて、service_role の扱い（剥奪するか維持するか）を判断すること。この判断は SEC-E4-03 の PASS 条件には含まれないが、適用する SQL の範囲（第5.4節を含めるか）を決めるために必要である。
2. 承認後、実施範囲を明示した実施指示を得て、新規マイグレーションとして適用すること。適用は Supabase 設定変更にあたるため、個別承認事項（B）として扱う。適用前に、変更前状態が第8.1節の記録と一致することを読み取り確認し、一致しなければ停止して報告する。
3. 適用後、第7章の検証（権限情報の読み取り確認）を行い、結果を記録すること。
4. SEC-E4-03 の再実施は、権限情報による実行不可の証明をもって判定する（RPC は呼び出さない）。PASS となれば、E4-0 の残項目は GitHub Variables 登録有無の直接確認（API 権限不足で未実施）の扱いのみとなり、その判定を仰いだうえで E4-0 完了判定を行う。
5. E4-0 の全完了条件を満たすまでは E4-1 以降のコード実装を開始しない（実装準備計画 v1.7 §12.1 の条件を維持）。

## 10. 未確認事項

- anon で作成系 RPC を実際に呼んだ場合の挙動（関数内認証チェックで拒否されるか）は未実測である。安全条件により実測していない。
- service_role の扱いは未決事項である（第4.2節）。service_role の EXECUTE を剥奪した場合に、Supabase プラットフォーム側の内部処理（ダッシュボード、内部ツール等）が影響を受けるかは未確認である。現状のアプリ利用経路への影響はない見込みである。また、service_role として API 関数を呼んだ場合に `auth.uid()` チェックで拒否されることは推測であり、未実測である。
- グローバル既定権限への `REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` 適用後に作成されるエントリの正確な `defaclacl`（`{postgres=X/postgres}` と見込む）は未実測であり、適用後の読み取り確認で裏付ける想定である。
- ロールバック時にグローバルエントリの行自体が削除され「エントリなし」に戻るかは未実測である（第8.3節）。
- `supabase_admin` が public スキーマに関数を作成した場合の初期 ACL は変更できず、作成後に `postgres` から REVOKE できるか（所有者が異なる場合）も未確認である。ダッシュボードの SQL エディタ等、Management API 以外の経路で関数を作成した場合の作成ロールも未確認である。
- 既定権限の変更（特にグローバル既定の PUBLIC 付与停止）が、Supabase ダッシュボードや今後のマイグレーション運用に与える影響は未確認である。追加調査（追加調査報告）により、既存関数・既存のプラットフォーム処理への影響はないこと、現時点で `postgres` が作成可能な既存スキーマは public と extensions のみであることは確認したが、以下は未確認のままである。ダッシュボードから拡張機能を有効化した場合の作成ロール（`postgres` か `supabase_admin` か）、拡張機能のインストールスクリプトが関数への明示 GRANT を含むかどうか、extensions 49本の dashboard_user への明示付与がどの操作・処理によるものか、Supabase プラットフォームの将来の更新で `postgres` ロールにより PUBLIC EXECUTE 前提の関数が作成される可能性、関数の PUBLIC EXECUTE 自動付与をグローバルに止めることへの Supabase 公式の見解。
- `rls_auto_enable` の PUBLIC EXECUTE を剥奪してよいかは未確認であり、本案では対象外とした。
- テーブルレベルの権限が anon にも付与されている現状（RLS で遮断）への対処要否は、本書の範囲外として未判定である。
- トリガー発火時に EXECUTE 権限が検査されないことは PostgreSQL の仕様に基づく判断であり、本プロジェクトでの実測は行っていない。適用後の回帰確認（第7章3）で裏付ける想定である。
