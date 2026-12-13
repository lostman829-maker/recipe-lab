# レシピ研究所 E4 関数 EXECUTE 権限 設計変更案 v0.1

- 状態: 設計変更案（未承認）。ChatGPT の技術レビューとユーザーの承認を待つ。本書の作成時点では修正を実施していない。
- 作成日: 2026-12-14
- 契機: E4-0 実施（実装準備計画 v1.7、コミット `2783fbe` 基準）で SEC-E4-03 が保留となったこと。作成系 RPC 3本すべてに anon の EXECUTE 権限が残っており、計画書の条件「実行権限が残っている、または実行不可を証明できない場合は東京プロジェクトで RPC を呼び出さず保留とする」に従い、RPC を呼び出さず保留とした。E4-0 は未完了、E4-1 以降には進んでいない。
- 基準文書: 承認済み詳細設計 v1.5.1、承認済み E4-0 変更計画 v1.6、承認済み認証設計変更 v1.0、実装準備計画 v1.7、マイグレーション 0001（`0001_p01_e2.sql`）・0002（`0002_e2_review_fixes.sql`）および NOTES。
- 対象プロジェクト: 東京プロジェクト（ref `wpwezlcdspmowfznlyvf`、ap-northeast-1）。
- 調査方法: すべて読み取り専用。Management API 経由の読み取り専用 SQL（`pg_proc`、`pg_default_acl`、`pg_event_trigger`、`has_function_privilege`）、マイグレーション原文の読み取り、ローカルコード（`src/`、`scripts/`）の読み取り。RPC の実行、GRANT / REVOKE の実行、設定変更、データ操作は行っていない。
- 本書に機密情報・認証情報・実際の個人情報は含まない。

## 1. 現在の権限状態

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
- `rls_auto_enable` は本プロジェクトのマイグレーションで作成した関数ではなく、Supabase プラットフォーム側の関数である（イベントトリガー `ensure_rls`、ddl_command_end で発火、新規テーブルへの RLS 自動有効化用と見られる）。本変更案の対象外とする（第4章）。
- 既定権限（`pg_default_acl`）の読み取り結果: `postgres` が public スキーマに作成する関数には、作成時点で anon / authenticated / service_role へ EXECUTE が自動付与される設定になっている。テーブル・シーケンスについても同様に anon 等へ全権限が自動付与される設定である（テーブル側は RLS ポリシーで遮断されていることを E4-0 の SEC-E4-01・02 で確認済み。本書の対象は関数のみ）。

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
   - 事実: `pg_default_acl` により、`postgres` が public スキーマに作成する関数には anon / authenticated / service_role へ EXECUTE が自動付与される。
   - 推測: 関数作成時点で既定権限により anon 等へ EXECUTE が付与され、PUBLIC への REVOKE では消えなかったため残ったものと見られる。service_role の EXECUTE も同じ経路と見られる。
3. **現時点の実害評価**: API 関数5本は関数内で `auth.uid()` を検査し、未認証なら例外を送出する設計であるため、anon 実行でデータが作成・取得できる可能性は低いと見られる。ただしこれは未実測であり、防御が関数内チェックのみに依存している状態は、設計意図（権限でも遮断する二重防御）から外れている。内部関数・トリガー関数への anon EXECUTE は、直接呼べても戻り値型や用途の制約から実害は限定的と見られるが、不要な公開面である。
4. **再発要因**: 既定権限が現状のままでは、今後追加する関数にも同じ付与が自動で付く。関数ごとの REVOKE だけでは再発防止にならない。

## 4. 変更後に期待する権限状態

対象は本プロジェクトのマイグレーションで作成した16本とし、`rls_auto_enable`（プラットフォーム関数）は変更しない。プラットフォーム側のオブジェクトを変更すると、Supabase 側の更新で戻る・不整合になる可能性があるためである。`rls_auto_enable` に PUBLIC EXECUTE が残る点は記録に留め、必要なら別途扱う。

| 区分 | 関数 | anon | PUBLIC | authenticated | service_role |
|---|---|---|---|---|---|
| API 関数5本 | `create_recipe`、`create_recipe_version`、`create_cooking_record`、`set_current_version`、`get_sync_changes` | 剥奪 | 剥奪（現状なし、明示） | **維持** | 剥奪（案。下記注記） |
| 内部関数2本 | `fn_request_hash`、`canonicalize_jsonb` | 剥奪 | 剥奪（現状なし、明示） | 剥奪 | 剥奪 |
| トリガー関数9本 | 第2.3節の9本 | 剥奪 | 剥奪（現状なし、明示） | 剥奪 | 剥奪 |

- 所有者 `postgres` の EXECUTE は維持される（所有者権限は剥奪対象にしない）。
- service_role について: 現状、service_role キーは未取得・未登録であり、service_role 経由の正規利用経路は存在しない。設計意図「authenticated のみ」に厳密に合わせるなら剥奪が妥当である。将来 Admin API 等で service_role 利用が必要になった場合は、別途承認のうえで必要な関数にのみ再付与する。レビューで「service_role は維持」と判断される場合は、API 関数5本についてのみ維持する形に読み替える（内部・トリガー関数は剥奪のまま）。
- 再発防止として、既定権限の変更をあわせて提案する: `postgres` が public スキーマに今後作成する関数について、anon / authenticated / service_role への自動 EXECUTE 付与を止める。これにより、新規関数は作成後に明示 GRANT したロールだけが実行できるようになる。影響範囲は今後作成する関数のみで、既存関数には影響しない。ただし、Supabase のダッシュボードや他ツールが「作成直後に anon/authenticated から呼べる」前提で動く可能性は未確認である（第10章）。

## 5. 必要な GRANT / REVOKE の SQL 案

実行はしない。承認後に、新規マイグレーション（例: `0003_function_execute_permissions.sql`）として適用する想定の案である。REVOKE / GRANT は冪等であり、再実行しても結果は変わらない。適用順序は、既存関数への REVOKE を先に行い、既定権限の変更を後に行う（順序自体に依存関係はないが、検証を分かりやすくするため）。

```sql
-- 0003_function_execute_permissions.sql（案・未承認）
-- 目的: 設計意図「EXECUTE は authenticated のみ（API関数）」に合わせ、
--       anon / PUBLIC / 不要なロールの EXECUTE を剥奪する。

begin;

-- 5.1 API 関数5本: anon / PUBLIC / service_role を剥奪し、authenticated のみ残す
revoke all on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)
  from public, anon, service_role;
revoke all on function public.create_recipe_version(text, uuid, text, jsonb, jsonb)
  from public, anon, service_role;
revoke all on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)
  from public, anon, service_role;
revoke all on function public.set_current_version(uuid, uuid)
  from public, anon, service_role;
revoke all on function public.get_sync_changes(bigint, bigint, integer)
  from public, anon, service_role;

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

-- 5.2 内部関数2本: 所有者以外すべて剥奪
revoke all on function public.fn_request_hash(text, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.canonicalize_jsonb(jsonb)
  from public, anon, authenticated, service_role;

-- 5.3 トリガー関数9本: 所有者以外すべて剥奪
revoke all on function public.fn_assign_sync_revision()
  from public, anon, authenticated, service_role;
revoke all on function public.fn_record_deletion()
  from public, anon, authenticated, service_role;
revoke all on function public.fn_touch_parent_recipe()
  from public, anon, authenticated, service_role;
revoke all on function public.fn_handle_new_user()
  from public, anon, authenticated, service_role;
revoke all on function public.fn_recipes_maintain()
  from public, anon, authenticated, service_role;
revoke all on function public.fn_cooking_records_maintain()
  from public, anon, authenticated, service_role;
revoke all on function public.fn_tags_maintain()
  from public, anon, authenticated, service_role;
revoke all on function public.fn_touch_updated_at()
  from public, anon, authenticated, service_role;
revoke all on function public.fn_forbid_version_change()
  from public, anon, authenticated, service_role;

-- 5.4 再発防止: 今後 postgres が public に作成する関数への自動付与を止める
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated, service_role;

commit;
```

- `revoke all` は EXECUTE 以外の権限（関数では EXECUTE のみが対象）も含むが、関数に対する権限は EXECUTE のみであるため問題ない。
- 関数シグネチャは現在の定義と一致させている。適用前に読み取り確認でシグネチャが変わっていないことを再確認する。
- マイグレーションとしての扱い: 0001・0002 は書き換えず、新規ファイルとして追加する。適用は Management API 経由を想定するが、適用自体が別途承認事項である。

## 6. 既存機能への影響

- **authenticated の正規利用**: API 関数5本の authenticated EXECUTE は維持するため、ログイン済みユーザーの RPC 呼び出し（同期の `get_sync_changes` を含む）は従来どおり実行できる。内部関数 `fn_request_hash` / `canonicalize_jsonb` は SECURITY DEFINER 関数（作成系 RPC）の内部から所有者権限の文脈で呼ばれるため、authenticated の EXECUTE がなくても作成系 RPC の動作は変わらない。
- **トリガー動作**: トリガー発火時に EXECUTE 権限は検査されないため、21本のトリガー（同期リビジョン採番、削除記録、親レシピ touch、不変性チェック、`fn_handle_new_user` による profiles / user_sync_state 初期化等）は従来どおり発火する。
- **anon 利用**: アプリに anon で RPC を呼ぶ経路はない（現行コードの読み取り確認でも、RPC 呼び出しは `get_sync_changes` のみで、認証付き利用が前提）。anon からの関数実行が遮断されても既存機能への影響はない。
- **service_role 利用**: 現状の利用経路はないため影響はない（第4章注記のとおり、維持判断となった場合は API 関数5本のみ読み替える）。
- **既定権限の変更**: 今後作成する関数のみに影響する。新規関数を追加する際は、必要なロールへの明示 GRANT をマイグレーションに含める運用が必要になる。この運用ルールを NOTES 等に記録することを提案する。
- **テーブル権限**: 本変更は関数のみが対象であり、テーブルの SELECT 等の権限（anon にも付与され RLS で遮断されている現状）は変更しない。その扱いは本書の範囲外とし、必要なら別途設計変更として扱う。

## 7. 修正後の検証方法

既存の安全条件（実データ本文を取得しない、危険性が排除できない RPC を実行しない、検証のためのデータ作成・変更・削除を行わない）を維持する。

1. **権限情報の読み取り確認（主検証）**: 適用後、読み取り専用 SQL で public スキーマ全関数の `has_function_privilege`（anon / authenticated / service_role）と PUBLIC 付与の有無を確認し、第4章の期待状態と一致することを確認する。あわせて `pg_default_acl` で既定権限の変更を確認する。
2. **SEC-E4-03 の判定**: 作成系 RPC 3本について anon EXECUTE が存在しないことを権限情報で証明できれば、実装準備計画 v1.7 の条件「権限情報等の読み取り確認で実行不可を十分に証明できる場合は、その根拠を記録し、RPC を呼び出さずに判定する」に従い、RPC を呼び出さずに PASS と判定できる。anon キーでの実アクセス試行は行わない（行う場合も、権限で遮断されることが証明済みの状態でのみ、別途判断する）。
3. **回帰確認**: トリガー21本の存在と有効状態を読み取り確認する。authenticated での実 RPC 動作（作成系・同期）およびトリガー発火の実測は、テストユーザーでの認証付き確認が必要なため、E4-7 / E4-8 の実環境確認の範囲で扱うか、別途承認のうえで E2 挙動テスト相当を実施する。本変更の適用直後に、データ操作を伴う検証は行わない。
4. **記録**: 適用した SQL、適用前後の権限状態、検証結果を記録し、報告する。

## 8. ロールバック方法

権限変更のみであり、データ変更を伴わないため、再付与で完全に元に戻せる。ロールバック用 SQL 案（実行は別途承認）:

```sql
begin;
-- API 関数5本と内部・トリガー関数へ、従来の付与を戻す
grant execute on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)
  to anon, service_role;
grant execute on function public.create_recipe_version(text, uuid, text, jsonb, jsonb)
  to anon, service_role;
grant execute on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)
  to anon, service_role;
grant execute on function public.set_current_version(uuid, uuid)
  to anon, service_role;
grant execute on function public.get_sync_changes(bigint, bigint, integer)
  to anon, service_role;
grant execute on function public.fn_request_hash(text, jsonb)
  to anon, authenticated, service_role;
grant execute on function public.canonicalize_jsonb(jsonb)
  to anon, authenticated, service_role;
grant execute on function public.fn_assign_sync_revision()
  to anon, authenticated, service_role;
grant execute on function public.fn_record_deletion()
  to anon, authenticated, service_role;
grant execute on function public.fn_touch_parent_recipe()
  to anon, authenticated, service_role;
grant execute on function public.fn_handle_new_user()
  to anon, authenticated, service_role;
grant execute on function public.fn_recipes_maintain()
  to anon, authenticated, service_role;
grant execute on function public.fn_cooking_records_maintain()
  to anon, authenticated, service_role;
grant execute on function public.fn_tags_maintain()
  to anon, authenticated, service_role;
grant execute on function public.fn_touch_updated_at()
  to anon, authenticated, service_role;
grant execute on function public.fn_forbid_version_change()
  to anon, authenticated, service_role;
-- 既定権限も戻す
alter default privileges for role postgres in schema public
  grant execute on functions to anon, authenticated, service_role;
commit;
```

ロールバック後は SEC-E4-03 が再び保留状態に戻る点に注意する。

## 9. E4-0 の SEC-E4-03 を再実施する条件

1. 本設計変更案について ChatGPT の技術レビューを受け、ユーザーの承認を得ること。承認なしに GRANT / REVOKE を実行しない。
2. 承認後、実施範囲を明示した実施指示を得て、新規マイグレーションとして適用すること。適用は Supabase 設定変更にあたるため、個別承認事項（B）として扱う。
3. 適用後、第7章の検証（権限情報の読み取り確認）を行い、結果を記録すること。
4. SEC-E4-03 の再実施は、権限情報による実行不可の証明をもって判定する（RPC は呼び出さない）。PASS となれば、E4-0 の残項目は GitHub Variables 登録有無の直接確認（API 権限不足で未実施）の扱いのみとなり、その判定を仰いだうえで E4-0 完了判定を行う。
5. E4-0 の全完了条件を満たすまでは E4-1 以降のコード実装を開始しない（実装準備計画 v1.7 §12.1 の条件を維持）。

## 10. 未確認事項

- anon で作成系 RPC を実際に呼んだ場合の挙動（関数内認証チェックで拒否されるか）は未実測である。安全条件により実測していない。
- service_role の EXECUTE を剥奪した場合に、Supabase プラットフォーム側の内部処理（ダッシュボード、内部ツール等）が影響を受けるかは未確認である。現状のアプリ利用経路への影響はない。
- 既定権限（`alter default privileges`）の変更が、Supabase ダッシュボードや今後のマイグレーション運用に与える影響は未確認である。特に、ダッシュボードから関数を作成した場合の所有者ロールと既定権限の適用関係は確認していない。
- `rls_auto_enable` の PUBLIC EXECUTE を剥奪してよいかは未確認であり、本案では対象外とした。
- テーブルレベルの権限が anon にも付与されている現状（RLS で遮断）への対処要否は、本書の範囲外として未判定である。
- トリガー発火時に EXECUTE 権限が検査されないことは PostgreSQL の仕様に基づく判断であり、本プロジェクトでの実測は行っていない。適用後の回帰確認（第7章3）で裏付ける想定である。
