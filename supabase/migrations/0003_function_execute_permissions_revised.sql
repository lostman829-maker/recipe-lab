-- ============================================================================
-- レシピ研究所 (Recipe Lab) — E4 function EXECUTE permissions
-- File: 0003_function_execute_permissions_revised.sql
--
-- Revision note:
--   This is the revised version of 0003_function_execute_permissions.sql
--   (commit 5df9a3c0c57f9bc37f03212cb9220e57db2dd665), created in
--   response to the commit-pinned technical review of that file. The
--   original 0003 file is kept unchanged as review history only.
--   IMPORTANT: apply ONLY this revised file. Never apply both files;
--   they are two versions of the same migration 0003, not two separate
--   migrations. (The strict precondition check would also abort the
--   second one, but they must not be treated as a pair to run.)
--   Changes from the original 0003 are limited to two review points:
--   (1) the service_role impact explanation in the Scope comment below,
--   and (2) the global default-privilege post-check, which now requires
--   exact ACL equality with {postgres=X/postgres} instead of a semantic
--   presence/absence check. The target functions and the privilege
--   policy are unchanged.
--
-- Purpose:
--   Remove the unnecessary anon / PUBLIC EXECUTE privileges that remain on
--   the application functions (found in E4-0, SEC-E4-03 on hold), and stop
--   the default-privilege auto-grants that would re-create the same state
--   for functions created in the future.
--
-- Basis:
--   docs/design/e4-function-execute-permissions-design-change-proposal-v0.4.md
--   (commit 160f665be488a5da92b033536af643a7e4a4236f), sections 4.1 and
--   5.1-5.3 (the confirmed scope). The design policy was approved by the
--   user, accepting that future extension installs may need explicit
--   GRANTs, in favour of preventing recurrence of unnecessary EXECUTE
--   privileges. That policy approval is NOT approval to execute this
--   migration; applying it to the production database requires a separate
--   decision after technical review.
--
-- Scope (v0.4 confirmed scope only):
--   * API functions (5): revoke EXECUTE from PUBLIC and anon;
--     authenticated is kept (re-granted explicitly, idempotent).
--   * Internal functions (2) and trigger functions (9): revoke EXECUTE
--     from PUBLIC, anon and authenticated.
--   * Default privileges: stop the global PUBLIC auto-grant for functions
--     created by role postgres, and stop the anon / authenticated
--     auto-grants in the public schema. Both are required; the
--     schema-specific REVOKE alone cannot cancel the built-in global
--     PUBLIC grant (v0.4 section 5.3).
--   * service_role: whether to revoke its EXECUTE privileges is an
--     undecided matter (v0.4 section 4.2; the conditional SQL in
--     section 5.4 is intentionally not included), and this migration
--     does not change them directly:
--       - The direct EXECUTE privileges of service_role on the existing
--         functions are not changed.
--       - The public-schema-specific default privileges for service_role
--         are not changed either (the section 5.3 (b) statement below
--         revokes only anon / authenticated).
--       - However, stopping the global PUBLIC auto-grant (section 5.3
--         (a) below) can change the effective access of service_role to
--         functions created in the future: for a function postgres
--         creates later in a schema other than public (where no
--         schema-specific service_role auto-grant applies), service_role
--         will no longer be able to execute it via PUBLIC.
--       - If such future functions need to be callable by service_role,
--         an explicit GRANT must be decided and applied separately.
--     The design policy itself is unchanged by this clarification.
--   * public.rls_auto_enable() (Supabase platform event-trigger function)
--     is out of scope and is not modified.
--   * Table / sequence privileges and RLS policies are not modified.
--   * Migrations 0001 and 0002 are not rewritten.
--
-- Preconditions (checked inside the transaction, before any change):
--   The current state must match the state recorded in v0.4 sections 1
--   and 8.1 exactly: execution role postgres; the 16 target functions
--   exist with owner postgres and proacl
--   {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,
--    service_role=X/postgres};
--   public schema holds exactly 17 functions (16 targets plus
--   rls_auto_enable); no global default-privilege entry exists for
--   postgres functions; the postgres/public function default-privilege
--   entry equals the same acl set. If anything differs, an exception is
--   raised and the whole transaction rolls back. Unexpected owners or
--   privilege states are never "fixed" silently by this migration.
--   Note: because of this strict precondition, re-running this file after
--   a successful application aborts at the precondition check (the state
--   no longer matches the recorded pre-state) instead of re-applying.
--
-- Transaction: the whole migration is a single transaction. BEGIN appears
-- once at the top, COMMIT once at the end; any failure rolls back all of
-- it, leaving no partial application.
--
-- Verification after application: v0.4 section 7 (read-only privilege
-- checks; SEC-E4-03 is then judged from privilege information without
-- calling the RPCs). A post-check inside this transaction also verifies
-- the expected end state before COMMIT and rolls back on mismatch.
--
-- Rollback: v0.4 section 8.2 (separate approval required). Both the
-- existing-function GRANTs and the default-privilege GRANTs must be run;
-- either one alone does not fully restore the pre-state.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- Precondition check (v0.4 sections 1, 5.5, 8.1, 9.2).
-- Raises an exception (rolling back the whole transaction) if the current
-- state differs from the recorded pre-state in any way.
-- ----------------------------------------------------------------------------
do $precheck$
declare
  v_expected_pre constant aclitem[] := array[
    'postgres=X/postgres',
    'anon=X/postgres',
    'authenticated=X/postgres',
    'service_role=X/postgres'
  ]::aclitem[];
  v_signatures constant text[] := array[
    -- API functions (5)
    'public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)',
    'public.create_recipe_version(text, uuid, text, jsonb, jsonb)',
    'public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)',
    'public.set_current_version(uuid, uuid)',
    'public.get_sync_changes(bigint, bigint, integer)',
    -- Internal functions (2)
    'public.fn_request_hash(text, jsonb)',
    'public.canonicalize_jsonb(jsonb)',
    -- Trigger functions (9)
    'public.fn_assign_sync_revision()',
    'public.fn_record_deletion()',
    'public.fn_touch_parent_recipe()',
    'public.fn_handle_new_user()',
    'public.fn_recipes_maintain()',
    'public.fn_cooking_records_maintain()',
    'public.fn_tags_maintain()',
    'public.fn_touch_updated_at()',
    'public.fn_forbid_version_change()'
  ];
  v_sig   text;
  v_oid   oid;
  v_owner text;
  v_acl   aclitem[];
  v_count integer;
begin
  -- The migration must run as postgres (the function owner and the role
  -- whose default privileges are changed; v0.4 sections 4.4, 5.5).
  if current_user <> 'postgres' then
    raise exception '0003 precondition failed: execution role is %, expected postgres; aborting without changes', current_user;
  end if;

  -- Each target function: exists, owner postgres, proacl exactly the
  -- recorded pre-state (compared as a set, order-insensitive).
  foreach v_sig in array v_signatures loop
    v_oid := to_regprocedure(v_sig);
    if v_oid is null then
      raise exception '0003 precondition failed: function % not found; aborting without changes', v_sig;
    end if;
    select r.rolname, p.proacl
      into v_owner, v_acl
      from pg_catalog.pg_proc p
      join pg_catalog.pg_roles r on r.oid = p.proowner
     where p.oid = v_oid;
    if v_owner <> 'postgres' then
      raise exception '0003 precondition failed: function % owner is %, expected postgres; aborting without changes', v_sig, v_owner;
    end if;
    if v_acl is null
       or (select array_agg(x::text order by x::text) from unnest(v_acl) as x)
          is distinct from
          (select array_agg(x::text order by x::text) from unnest(v_expected_pre) as x) then
      raise exception '0003 precondition failed: function % proacl is %, expected {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}; aborting without changes', v_sig, v_acl;
    end if;
  end loop;

  -- No unexpected functions in public: exactly the 16 targets plus the
  -- platform function rls_auto_enable (out of scope, left untouched).
  select count(*)
    into v_count
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public';
  if v_count <> 17 then
    raise exception '0003 precondition failed: public schema has % functions, expected 17 (16 targets + rls_auto_enable); aborting without changes', v_count;
  end if;
  v_oid := to_regprocedure('public.rls_auto_enable()');
  if v_oid is null then
    raise exception '0003 precondition failed: public.rls_auto_enable() not found; aborting without changes';
  end if;
  select r.rolname
    into v_owner
    from pg_catalog.pg_proc p
    join pg_catalog.pg_roles r on r.oid = p.proowner
   where p.oid = v_oid;
  if v_owner <> 'postgres' then
    raise exception '0003 precondition failed: public.rls_auto_enable() owner is %, expected postgres; aborting without changes', v_owner;
  end if;

  -- Default privileges: no global entry for postgres functions yet
  -- (built-in default still in effect, PUBLIC auto-grant active).
  if exists (
    select 1
      from pg_catalog.pg_default_acl d
      join pg_catalog.pg_roles r on r.oid = d.defaclrole
     where r.rolname = 'postgres'
       and d.defaclnamespace = 0
       and d.defaclobjtype = 'f'
  ) then
    raise exception '0003 precondition failed: a global default-privilege entry for postgres functions already exists; aborting without changes';
  end if;

  -- Default privileges: postgres/public function entry equals the
  -- recorded pre-state.
  select d.defaclacl
    into v_acl
    from pg_catalog.pg_default_acl d
    join pg_catalog.pg_roles r on r.oid = d.defaclrole
    join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
   where r.rolname = 'postgres'
     and n.nspname = 'public'
     and d.defaclobjtype = 'f';
  if not found
     or v_acl is null
     or (select array_agg(x::text order by x::text) from unnest(v_acl) as x)
        is distinct from
        (select array_agg(x::text order by x::text) from unnest(v_expected_pre) as x) then
    raise exception '0003 precondition failed: postgres/public function default privileges are %, expected {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}; aborting without changes', v_acl;
  end if;
end
$precheck$;

-- ----------------------------------------------------------------------------
-- API functions (5): revoke PUBLIC / anon, keep authenticated.
-- service_role is undecided and intentionally not touched (v0.4 4.2/5.4).
-- ----------------------------------------------------------------------------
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

-- Re-confirm the authenticated grant explicitly (idempotent).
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

-- ----------------------------------------------------------------------------
-- Internal functions (2) and trigger functions (9):
-- revoke PUBLIC / anon / authenticated. service_role stays as is.
-- Trigger firing does not check EXECUTE, and the internal functions are
-- only called from SECURITY DEFINER functions in the owner context, so
-- existing behaviour is unchanged (v0.4 sections 2.2, 2.3, 6).
-- ----------------------------------------------------------------------------
revoke all on function public.fn_request_hash(text, jsonb)
  from public, anon, authenticated;
revoke all on function public.canonicalize_jsonb(jsonb)
  from public, anon, authenticated;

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

-- ----------------------------------------------------------------------------
-- Default privileges (recurrence prevention). Both statements are
-- required; neither alone is sufficient (v0.4 section 5.3).
-- ----------------------------------------------------------------------------
-- (a) Global: stop the built-in PUBLIC EXECUTE auto-grant for functions
--     created by postgres. Must be written without IN SCHEMA. This
--     creates a global pg_default_acl entry for postgres functions.
--     It affects every schema postgres creates functions in (currently
--     public and extensions); existing functions are not changed.
alter default privileges for role postgres
  revoke execute on functions from public;

-- (b) public schema: cancel the anon / authenticated auto-grants.
--     The public-schema-specific service_role default privilege is not
--     changed (undecided, v0.4 section 4.2). Note that statement (a)
--     above can still change service_role's effective access, via
--     PUBLIC, to functions postgres creates later in other schemas;
--     see the Scope comment at the top of this file.
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;

-- ----------------------------------------------------------------------------
-- Post-check inside the same transaction: verify the expected end state
-- (v0.4 section 4.1 and the section 5.3 expectation table) before COMMIT.
-- Any mismatch raises an exception and rolls back the whole migration.
-- The global default-privilege ACL must equal the v0.4 section 5.3
-- expected value {postgres=X/postgres} exactly (compared as a set,
-- order-insensitive), so that no unexpected grant to any other role
-- can pass unnoticed. The exact form of the new global entry is
-- unmeasured (v0.4 section 10); if it differs from the expected value,
-- this check raises and the whole transaction rolls back instead of
-- silently accepting an unexpected state.
-- ----------------------------------------------------------------------------
do $postcheck$
declare
  v_expected_api constant aclitem[] := array[
    'postgres=X/postgres',
    'authenticated=X/postgres',
    'service_role=X/postgres'
  ]::aclitem[];
  v_expected_internal constant aclitem[] := array[
    'postgres=X/postgres',
    'service_role=X/postgres'
  ]::aclitem[];
  v_expected_global constant aclitem[] := array[
    'postgres=X/postgres'
  ]::aclitem[];
  v_api_signatures constant text[] := array[
    'public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb)',
    'public.create_recipe_version(text, uuid, text, jsonb, jsonb)',
    'public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb)',
    'public.set_current_version(uuid, uuid)',
    'public.get_sync_changes(bigint, bigint, integer)'
  ];
  v_internal_signatures constant text[] := array[
    'public.fn_request_hash(text, jsonb)',
    'public.canonicalize_jsonb(jsonb)',
    'public.fn_assign_sync_revision()',
    'public.fn_record_deletion()',
    'public.fn_touch_parent_recipe()',
    'public.fn_handle_new_user()',
    'public.fn_recipes_maintain()',
    'public.fn_cooking_records_maintain()',
    'public.fn_tags_maintain()',
    'public.fn_touch_updated_at()',
    'public.fn_forbid_version_change()'
  ];
  v_sig text;
  v_acl aclitem[];
begin
  foreach v_sig in array v_api_signatures loop
    select p.proacl
      into v_acl
      from pg_catalog.pg_proc p
     where p.oid = to_regprocedure(v_sig);
    if v_acl is null
       or (select array_agg(x::text order by x::text) from unnest(v_acl) as x)
          is distinct from
          (select array_agg(x::text order by x::text) from unnest(v_expected_api) as x) then
      raise exception '0003 post-check failed: function % proacl is %, expected {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}; rolling back', v_sig, v_acl;
    end if;
  end loop;

  foreach v_sig in array v_internal_signatures loop
    select p.proacl
      into v_acl
      from pg_catalog.pg_proc p
     where p.oid = to_regprocedure(v_sig);
    if v_acl is null
       or (select array_agg(x::text order by x::text) from unnest(v_acl) as x)
          is distinct from
          (select array_agg(x::text order by x::text) from unnest(v_expected_internal) as x) then
      raise exception '0003 post-check failed: function % proacl is %, expected {postgres=X/postgres,service_role=X/postgres}; rolling back', v_sig, v_acl;
    end if;
  end loop;

  -- public-schema default privileges for postgres functions must now be
  -- owner + service_role only (service_role unchanged, undecided).
  select d.defaclacl
    into v_acl
    from pg_catalog.pg_default_acl d
    join pg_catalog.pg_roles r on r.oid = d.defaclrole
    join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
   where r.rolname = 'postgres'
     and n.nspname = 'public'
     and d.defaclobjtype = 'f';
  if not found
     or v_acl is null
     or (select array_agg(x::text order by x::text) from unnest(v_acl) as x)
        is distinct from
        (select array_agg(x::text order by x::text) from unnest(v_expected_internal) as x) then
    raise exception '0003 post-check failed: postgres/public function default privileges are %, expected {postgres=X/postgres,service_role=X/postgres}; rolling back', v_acl;
  end if;

  -- Global default privileges for postgres functions: the ACL must
  -- equal the v0.4 section 5.3 expected value {postgres=X/postgres}
  -- exactly (compared as a set, order-insensitive), so that an
  -- unexpected grant to any other role also fails this check.
  select d.defaclacl
    into v_acl
    from pg_catalog.pg_default_acl d
    join pg_catalog.pg_roles r on r.oid = d.defaclrole
   where r.rolname = 'postgres'
     and d.defaclnamespace = 0
     and d.defaclobjtype = 'f';
  if not found
     or v_acl is null
     or (select array_agg(x::text order by x::text) from unnest(v_acl) as x)
        is distinct from
        (select array_agg(x::text order by x::text) from unnest(v_expected_global) as x) then
    raise exception '0003 post-check failed: postgres global function default privileges are %, expected {postgres=X/postgres}; rolling back', v_acl;
  end if;
end
$postcheck$;

commit;
