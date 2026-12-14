# レシピ研究所 E4 EXECUTE 権限設計変更案 v0.3 追加調査報告 v0.1

- 状態: 追加調査報告（設計変更案 v0.3 への補足資料）。実際の権限変更は実施していない。ChatGPT の再レビューとユーザーの承認を待つ。
- 作成日: 2026-12-14
- 対象: 設計変更案 v0.3（コミット `2dc7e21f0955f3db67fa7650677e05e1fb6abb9e`、ファイル `docs/design/e4-function-execute-permissions-design-change-proposal-v0.3.md`）の第5.3節（グローバル既定権限変更）。
- 契機: v0.3 の再レビューで、前回指摘3点（トランザクション境界の統一、service_role の権限状態の明確化、関数作成ロールの運用ルール）は適切に修正されており設計の方向性は妥当とされた。ただし第5.3節のグローバル既定権限変更（`alter default privileges for role postgres revoke execute on functions from public;`）は、public スキーマに限らず `postgres` が今後作成する全スキーマの関数に影響するため、追加調査を依頼された。
- 対象プロジェクト: 東京プロジェクト（ref `wpwezlcdspmowfznlyvf`、ap-northeast-1、PostgreSQL 17）。
- 調査方法: すべて読み取り専用。Management API 経由の読み取り専用 SQL（`pg_namespace`、`pg_proc`、`pg_extension`、`pg_depend`、`pg_default_acl`、`pg_event_trigger`、`pg_policies`、`pg_attrdef`、`has_schema_privilege`、`has_database_privilege`、`has_function_privilege`）、マイグレーション 0001・0002 原文の読み取り、PostgreSQL / Supabase 公式文書の確認。ALTER DEFAULT PRIVILEGES、GRANT / REVOKE、RPC の実行、設定変更、データ操作は行っていない。
- 本書に機密情報・認証情報・実際の個人情報は含まない。確認できたこと（事実）と推測・未確認事項は区別して記載する。

## 結論（要約）

1. 現時点で `postgres` が関数を作成できる既存スキーマは、実環境の権限上 **public と extensions の2つだけ**である。その他の既存スキーマ（auth、storage、realtime、vault、graphql、graphql_public、pgbouncer、pg_catalog、information_schema）では `postgres` に CREATE 権限がない。ただし `postgres` にはデータベースへの CREATE 権限（スキーマ作成権限）があるため、将来新規スキーマを作成してそこに関数を作る可能性自体は残る。
2. public 以外の `postgres` 所有関数は **extensions スキーマの49本のみ**で、全て拡張機能（pgcrypto 36本、uuid-ossp 10本、pg_stat_statements 3本）のメンバー関数である。アプリ固有の関数は public 以外に存在しない。
3. 既存オブジェクトの権限は既定権限の変更では変わらない（PostgreSQL 公式文書で確認）。したがって第5.3節の変更を実施しても、既存の extensions 49本や auth / storage / realtime 等のプラットフォーム関数の EXECUTE 権限は一切変わらない。影響するのは「変更後に `postgres` が新規作成する関数」の初期 ACL のみである。
4. public 以外で PUBLIC の EXECUTE が現に使われている処理は存在する（auth.uid() 等、storage のヘルパー関数、realtime 関数、extensions の拡張機能関数等）。ただしそれらの作成ロールは `supabase_auth_admin`、`supabase_storage_admin`、`supabase_realtime_admin`、`supabase_admin` であり、`postgres` のグローバル既定権限変更の影響を受けない。`postgres` 作成分で PUBLIC EXECUTE に依存しうるのは、将来 `postgres` が拡張機能を新規作成・更新した場合の拡張機能関数である（第4章）。
5. グローバル既定権限の変更を public スキーマだけに限定することは、PostgreSQL の仕様上できない（スキーマ固有の REVOKE ではグローバル側の付与を打ち消せない）。代替案は「関数ごとの REVOKE を運用で徹底する」等に限られ、再発防止の確実性と引き換えになる（第5章）。
6. 本調査を踏まえ、設計変更案 v0.4 の作成が必要と判断した。理由は第6章に記載する。v0.4 では SQL 案自体は変更せず、影響範囲の記述、拡張機能作成時の運用ルール、検証項目を補足する。

## 1. postgres が関数を作成する可能性のあるスキーマ一覧

実環境のスキーマ一覧（pg_toast 系を除く）と、`postgres` の CREATE 権限、関数数を確認した（2026-12-14 読み取り確認）。

| スキーマ | 所有者 | postgres の CREATE | 関数数 | うち postgres 所有 | 区分・用途 |
|---|---|---|---|---|---|
| public | pg_database_owner | **あり** | 17 | 17 | アプリ用（本アプリのテーブル15・関数17） |
| extensions | postgres | **あり** | 55 | 49 | 拡張機能用（pgcrypto、uuid-ossp、pg_stat_statements 等） |
| auth | supabase_auth_admin 相当（所有者は supabase_admin） | なし | 4 | 0 | Supabase プラットフォーム用（認証） |
| storage | supabase_admin | なし | 24 | 0 | Supabase プラットフォーム用（ストレージ） |
| realtime | supabase_admin | なし | 19 | 0 | Supabase プラットフォーム用（リアルタイム） |
| vault | supabase_admin | なし | 5 | 0 | Supabase プラットフォーム用（シークレット管理、supabase_vault 拡張） |
| graphql | supabase_admin | なし | 0 | 0 | Supabase プラットフォーム用（pg_graphql） |
| graphql_public | supabase_admin | なし | 1 | 0 | Supabase プラットフォーム用（GraphQL エントリポイント） |
| pgbouncer | pgbouncer | なし | 1 | 0 | Supabase プラットフォーム用（接続プール認証） |
| pg_catalog | supabase_admin | なし | 3320 | 0 | PostgreSQL システムカタログ |
| information_schema | supabase_admin | なし | 11 | 0 | PostgreSQL 標準情報スキーマ |

補足事項:

- `postgres` は anon / authenticated / authenticator / service_role / supabase_privileged_role 等のメンバーであるが、supabase_admin のメンバーではなく、スーパーユーザーでもない（v0.3 第1.2節の確認結果と一致）。上記の CREATE 可否は実効権限（`has_schema_privilege`）で確認したものである。
- `postgres` にはデータベース `postgres` への CREATE 権限がある（`has_database_privilege('postgres', 'postgres', 'CREATE') = true`）。したがって新規スキーマを作成し、そこに関数を作成する経路自体は存在する。現時点でアプリ用スキーマを public 以外に作る計画はないが、将来作成した場合は、そのスキーマ固有の既定権限エントリがなければ、初期 ACL はグローバル既定（変更後は所有者のみ）で決まる。
- extensions スキーマの所有者は `postgres` であり、anon / authenticated / service_role に USAGE が付与されている。Supabase 公式文書でも、拡張機能は原則 extensions スキーマにインストールする運用が示されている（uuid-ossp の公式ドキュメント等）。マイグレーション 0001 も `create extension if not exists "pgcrypto" with schema extensions;` を `postgres` ロールで実行している。
- storage スキーマについては、`postgres` / storage の既定権限エントリ（関数・テーブル・シーケンスとも anon 等への自動付与）が存在するが、現時点で `postgres` に storage への CREATE 権限はないため、このエントリが実際に使われる経路は現状では確認できない（プラットフォーム側が将来権限を変更した場合は別）。

## 2. public 以外のスキーマに存在する postgres 所有関数の一覧と用途

public 以外の `postgres` 所有関数は extensions スキーマの49本のみで、全て拡張機能のメンバー関数である（`pg_depend` の deptype = 'e' で確認）。アプリ固有の関数は存在しない。

| 拡張機能 | 本数 | 主な関数 | 用途 | SECURITY | 現在の EXECUTE 権限 |
|---|---|---|---|---|---|
| pgcrypto 1.3 | 36 | `digest`、`hmac`、`crypt`、`gen_salt`、`gen_random_bytes`、`gen_random_uuid`、`encrypt` / `decrypt` 系、`pgp_*` 系、`armor` / `dearmor` 等 | 暗号・ハッシュ・乱数。アプリは `fn_request_hash`（SECURITY DEFINER）内部から `extensions.digest` を使用 | 全て INVOKER | 36本とも PUBLIC あり（明示付与は dashboard_user のみ。anon / authenticated / service_role は PUBLIC 経由で実行可能） |
| uuid-ossp 1.1 | 10 | `uuid_generate_v1`、`uuid_generate_v4`、`uuid_nil`、`uuid_ns_*` 等 | UUID 生成 | 全て INVOKER | 10本とも PUBLIC あり（同上） |
| pg_stat_statements 1.11 | 3 | `pg_stat_statements`、`pg_stat_statements_info`、`pg_stat_statements_reset` | クエリ統計の参照・リセット（運用・監視用） | 全て INVOKER | 前2本は PUBLIC あり。`pg_stat_statements_reset` のみ PUBLIC なし（postgres と dashboard_user のみ） |

- 49本の `proacl` は、`pg_stat_statements_reset` を除く48本が `{=X/postgres,postgres=X*/postgres,dashboard_user=X/postgres}` で同一である。anon / authenticated / service_role への明示付与はなく、これらのロールが実行できるのは PUBLIC 経由である。
- dashboard_user への明示付与が誰の操作によるものか（プラットフォームの初期構築か、拡張機能インストール時の付随処理か）は、実環境の読み取りだけでは確認できなかった（未確認事項）。
- アプリ側の利用実態（マイグレーション原文の読み取り確認）: `extensions.digest` は SECURITY DEFINER 関数の内部から所有者権限の文脈で呼ばれるため、authenticated / anon の EXECUTE は不要である。テーブルの `gen_random_uuid()` デフォルト（7箇所）は無修飾であり、pg_catalog の組み込み関数を指すものと見られる（extensions の同名関数ではない）。したがって現行アプリが extensions 関数の PUBLIC EXECUTE に依存している箇所は確認されなかった。
- 参考として、extensions には `supabase_admin` 所有の関数も6本ある（`grant_pg_cron_access`、`grant_pg_graphql_access`、`grant_pg_net_access`、`pgrst_ddl_watch`、`pgrst_drop_watch`、`set_graphql_placeholder`）。いずれも PUBLIC EXECUTE あり。うち4本はイベントトリガー関数（pg_cron / pg_graphql / pg_net の有効化時にアクセス権を付与する処理、PostgREST の DDL 監視）である。これらは `postgres` 所有ではないため、本変更の影響を受けない。

## 3. public 以外のスキーマで PUBLIC の EXECUTE を必要とする既存処理

現に PUBLIC の EXECUTE が付与されている（または `proacl` が NULL で組み込み既定により PUBLIC 実行可能な）関数は、public 以外にも多数存在する。ただし第5.3節の変更は既存関数の権限を変えないため、これらが直ちに壊れることはない。ここでは「将来同じ経路で関数が作り直された場合に PUBLIC 前提が崩れるか」という観点で、作成ロールごとに整理する。

| スキーマ | 作成（所有）ロール | PUBLIC EXECUTE の状態 | PUBLIC が必要と見られる根拠 | postgres のグローバル変更の影響 |
|---|---|---|---|---|
| auth | supabase_auth_admin | 4本とも PUBLIC あり（`uid`、`role`、`email`、`jwt`） | RLS ポリシー内から anon / authenticated の文脈で呼ばれる。本プロジェクトでも public のポリシー23件中20件が `auth.uid()` を使用している（読み取り確認）。PUBLIC（または各ロールへの明示付与）がなければポリシー評価が失敗する | なし（作成ロールが異なる） |
| storage | supabase_storage_admin | 24本中20本は `proacl` NULL（組み込み既定で PUBLIC 実行可能）、4本は明示的に制限済み | `foldername`、`filename`、`extension` 等はストレージの RLS ポリシーから利用者文脈で呼ばれる想定のヘルパー関数である（用途からの見立て）。制限済みの4本（`delete_lifecycle_objects` 等）はプラットフォームが必要に応じて個別に制限している実例である | なし（作成ロールが異なる。`postgres` は storage に CREATE 不可） |
| realtime | supabase_realtime_admin | 19本とも PUBLIC あり（一部は anon / authenticated / service_role への明示付与も併記） | Realtime の認可・ブロードキャスト処理から利用者文脈で呼ばれる関数（`authorize`、`topic`、`send` 等）を含む | なし（作成ロールが異なる） |
| graphql_public | supabase_admin | 1本（`graphql`）に PUBLIC＋anon / authenticated / service_role 明示付与 | GraphQL エントリポイントとして API ロールから呼ばれる | なし（作成ロールが異なる） |
| extensions（supabase_admin 所有6本） | supabase_admin | 6本とも PUBLIC あり | イベントトリガー関数等。発火時に EXECUTE は検査されないため、PUBLIC が必須かどうかは確認できない | なし（作成ロールが異なる） |
| extensions（postgres 所有49本） | postgres | 48本 PUBLIC あり、1本なし | 現行アプリの依存は確認されなかった（第2章）。ただし拡張機能の一般的な利用形態（利用者文脈での `gen_random_uuid` 等の呼び出し、列デフォルト、RLS ポリシー内での利用）では PUBLIC（または明示付与）が必要になる | **既存49本は不変。将来 postgres が拡張機能を新規作成・更新した場合にのみ影響**（第4章） |
| vault | supabase_admin | 5本とも PUBLIC なし（制限済み） | シークレット管理のため意図的に制限されている | なし |
| pgbouncer | supabase_admin | 1本（`get_auth`）PUBLIC なし（制限済み、SECURITY DEFINER） | 接続プール認証用に意図的に制限されている | なし |

整理すると、PUBLIC EXECUTE を前提とする既存処理は確かに存在するが、その作成ロールはほぼ全てプラットフォーム側の専用ロールであり、`postgres` のグローバル既定権限変更では影響を受けない。例外は `postgres` 所有の拡張機能関数であり、既存分は不変、将来分のみが論点になる。

## 4. Supabase の管理機能や今後のマイグレーションが PUBLIC EXECUTE 自動付与を前提としている可能性

確認できたことと推測を分けて整理する。

### 4.1 確認できたこと（事実）

- **既存オブジェクトは不変**: PostgreSQL 公式文書（ALTER DEFAULT PRIVILEGES）は、既定権限の変更は将来作成されるオブジェクトにのみ適用され、既存オブジェクトの権限には影響しないと明記している。
- **プラットフォーム関数の作成ロール分離**: auth / storage / realtime / vault / graphql_public / pgbouncer の関数は専用ロール所有であり、`postgres` の既定権限変更の影響を受けない（第3章）。
- **Supabase 公式の既定権限見直し**: Supabase は公式に、public スキーマの新規テーブル等への自動付与（anon / authenticated / service_role）を廃止し、明示 GRANT を必須とする方向へプラットフォーム既定を変更している（公式 changelog、2026-04-28 公表、既存プロジェクトへの適用は 2026-10-30 と案内）。公式の API セキュリティガイドでも、既定権限の自動付与を止める SQL が案内されている。ただし公式案内の対象は主に public スキーマのテーブル・シーケンスであり、関数の PUBLIC EXECUTE（PostgreSQL 組み込み既定）をグローバルに止めることへの公式見解は、今回の調査では確認できなかった。
- **本プロジェクトのマイグレーション実態**: 0001 は `postgres` ロールで pgcrypto 拡張を extensions スキーマに作成し、public に関数16本を作成している。関数の権限については `revoke all … from public` と API 関数への `grant execute … to authenticated` を明示しており、PUBLIC 自動付与に依存する書き方にはなっていない。0002 も同様である。
- **イベントトリガー**: プラットフォームのイベントトリガー（`pgrst_ddl_watch`、`issue_pg_cron_access` 等7本）が有効であり、DDL 実行時にプラットフォーム側の付随処理が走る。ただしこれらが「`postgres` 作成関数の PUBLIC EXECUTE」を前提とする処理かどうかは、定義の読み取りだけでは確認していない。

### 4.2 推測・未確認事項

- **将来の拡張機能作成・更新**: ダッシュボードやマイグレーションで `postgres` ロールにより拡張機能を新規有効化した場合、その拡張機能の関数は変更後のグローバル既定（所有者のみ）＋対象スキーマ固有の追加付与で初期 ACL が決まる。extensions スキーマには `postgres` のスキーマ固有エントリがないため、新規拡張機能関数は所有者と dashboard_user 等の明示付与がなければ、anon / authenticated から実行できない状態になる見込みである。拡張機能のインストールスクリプトが明示 GRANT を含むかどうかは拡張機能ごとに異なり、未確認である。利用者文脈で呼ぶ必要がある関数については、作成後に明示 GRANT する運用が必要になる。
- **ダッシュボード経由の拡張機能有効化の実行ロール**: ダッシュボードから拡張機能を有効化した場合に、どのロールで作成されるか（`postgres` か `supabase_admin` か）は未確認である。`supabase_admin` で作成される場合は本変更の影響を受けない。
- **プラットフォームの将来マイグレーション**: Supabase 側の更新で `postgres` ロールにより関数が作成され、それが PUBLIC EXECUTE を前提とする可能性は、公式文書では確認できなかった。現行のプラットフォーム関数は専用ロール所有に分離されているため、可能性は低いと見られるが、断定はできない（推測）。
- **pg_dump / db pull 等の移行経路**: 既定権限はダンプに含まれるため、将来プロジェクトを再構築する場合は変更後の既定権限も引き継がれる見込みである。ただし再構築手順の詳細は未確認である。

## 5. グローバル既定権限を変更した場合の影響と、public スキーマだけに限定できない理由

### 5.1 public スキーマだけに限定できない理由

PostgreSQL の既定権限は、グローバル設定（組み込み既定を含む）にスキーマ固有設定が**追加**される合成規則であり、スキーマ固有の REVOKE でグローバル側の付与を打ち消すことはできない（PostgreSQL 公式文書で確認。公式文書には「単一スキーマに限定したコマンドでは PUBLIC EXECUTE の自動付与を止められない」旨の例示もある）。現在のグローバル設定はエントリなし（組み込み既定）で、関数作成時に PUBLIC へ EXECUTE が自動付与される。したがって、public スキーマで新規作成される関数に PUBLIC が付かないようにするには、グローバル既定権限そのものを変更するしかない。その副作用として、`postgres` が他のスキーマ（extensions、新規作成スキーマ等）に将来作成する関数にも PUBLIC が付かなくなる。これは仕様上の不可分な影響である。

なお、Supabase 公式ガイドが案内する `alter default privileges for role postgres in schema public revoke execute on functions from public;` という形は、上記の合成規則により、対応するスキーマ固有 GRANT が存在しない現状では PUBLIC 自動付与を止める効果を持たない見込みである（公式文書の記述と実環境の `pg_default_acl` からの判断。未実測）。

### 5.2 変更した場合の影響範囲

| 対象 | 影響 |
|---|---|
| 既存の全関数（public 17本、extensions 55本、プラットフォーム関数等） | なし（既定権限は将来の作成分にのみ適用） |
| 変更後に `postgres` が public に作成する関数 | 初期 ACL は所有者＋service_role（未決事項のため現状維持）のみ。PUBLIC / anon / authenticated への自動付与なし。必要なロールへは明示 GRANT が必須になる（v0.3 の想定どおり） |
| 変更後に `postgres` が extensions に作成する関数（拡張機能の新規有効化・更新を含む） | 初期 ACL は所有者のみ（extensions には `postgres` のスキーマ固有エントリがないため）。利用者文脈で呼ぶ関数には明示 GRANT が必要になる |
| 変更後に `postgres` が新規スキーマに作成する関数 | 初期 ACL は所有者のみ。スキーマ固有エントリを別途設定しない限り、明示 GRANT が必要になる |
| 変更後に `postgres` が storage 等に作成する関数 | 現状 CREATE 権限がないため該当なし。将来 CREATE 可能になった場合、storage のスキーマ固有エントリ（anon / authenticated / service_role への追加付与）が残っているため、PUBLIC は付かないが anon 等への明示的自動付与は残る |
| `supabase_admin` 等、他ロールが作成する関数 | なし（既定権限は作成ロールごとに独立） |
| テーブル・シーケンス・型の既定権限 | なし（本変更は関数のみが対象） |

### 5.3 代替案の整理

グローバル変更を行わない場合の代替案は、次のとおりである。いずれも再発防止の確実性ではグローバル変更に劣る。

1. **関数ごとの REVOKE の徹底（運用のみ）**: 新規関数を作成するマイグレーションごとに `revoke all … from public, anon;` 等を明記し、適用後に権限状態を読み取り確認する。v0.3 第4.4節の運用ルールと組み合わせれば実効性はあるが、書き忘れ・作成経路の逸脱（ダッシュボード等）で再発しうる。SEC-E4-03 の PASS 判定自体は既存関数への REVOKE（第5.1・5.2節）で成立するため、この代替案でも E4-0 の完了は可能である。
2. **public スキーマ固有の REVOKE のみ（v0.1 案）**: anon / authenticated への追加付与は止まるが、PUBLIC 経由で anon から実行可能な状態が残るため、再発防止としては不十分であることが v0.2 で確認済みである。
3. **グローバル変更＋拡張機能作成時の明示 GRANT 運用（v0.3 案＋本報告の補足）**: 再発防止は最も確実であり、副作用は「将来 `postgres` が作成する関数（拡張機能を含む）に明示 GRANT が必要になる」という運用負担に限定される。既存機能への影響はない。

本報告としては、影響範囲が上記のとおり限定的であり、既存のプラットフォーム処理・アプリ機能を壊す経路が確認されなかったことから、v0.3 案（代替案3）を維持することが妥当と整理する。ただし最終判断は ChatGPT の再レビューとユーザーの承認による。

## 6. 設計変更案 v0.4 作成の要否判断

**必要と判断し、v0.4 を作成した**（`docs/design/e4-function-execute-permissions-design-change-proposal-v0.4.md`）。

理由:

- v0.3 第4.3節の「public 以外のスキーマの既定権限は対象外・現状維持」という記述は、グローバル変更が extensions 等にも効く事実と並べると誤解を招く。影響範囲を正確に記述し直す必要がある。
- 拡張機能を `postgres` ロールで新規作成・更新した場合の運用（明示 GRANT の要否確認、作成後の権限読み取り確認、想定外の状態では停止して報告）が v0.3 の運用ルールに含まれていない。
- 検証方法（v0.3 第7章）に、public 以外の `postgres` 所有関数（extensions 49本）の権限が不変であることの確認が含まれていない。
- 未確認事項（ダッシュボード経由の拡張機能有効化の実行ロール等）を追記する必要がある。

v0.4 での変更は上記の記述補足に限定し、SQL 案（第5章）、確定範囲、service_role の未決事項としての扱い、ロールバック方法は変更しない。

## 7. 未確認事項

- ダッシュボードから拡張機能を有効化した場合の作成ロール（`postgres` か `supabase_admin` か）。
- 拡張機能のインストールスクリプトが関数への明示 GRANT を含むかどうか（拡張機能ごとに異なる）。
- extensions 49本の dashboard_user への明示付与が、どの操作・処理によるものか。
- Supabase プラットフォームの将来の更新で、`postgres` ロールにより PUBLIC EXECUTE 前提の関数が作成される可能性。
- 関数の PUBLIC EXECUTE 自動付与をグローバルに止めることへの Supabase 公式の見解（公式案内は主に public スキーマのテーブル・シーケンスが対象であり、関数のグローバル変更への言及は確認できなかった）。
- 既定権限変更後に pg_dump / プロジェクト再構築を行った場合の再現性。

## 8. 作業制限の遵守

本調査では、ALTER DEFAULT PRIVILEGES、GRANT / REVOKE、Supabase 設定・データの変更、RPC の実行、データ操作、コード変更、Admin API の実行、ユーザー・パスワード操作、service_role / secret key の取得・登録・使用、GitHub Variables / Actions の変更、メール送信、既存設計書・計画書の変更、main へのマージはいずれも実施していない。調査は読み取り専用 SQL、マイグレーション原文の読み取り、公式文書の確認のみである。実際の権限変更には進まず、ChatGPT の再レビューとユーザーの承認を待つ。
