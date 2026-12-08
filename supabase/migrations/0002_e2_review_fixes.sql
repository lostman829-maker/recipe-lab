-- ============================================================================
-- レシピ研究所 (Recipe Lab) — P0-1 / E2 review fixes
-- File: 0002_e2_review_fixes.sql
--
-- Source: ChatGPT review of E1+E2 (2026-12-08). This file does NOT rewrite
-- the applied migration 0001; it only adds / replaces objects on top of it.
--
-- Contents:
--   (a) cooking_records.id / tags.id direct change is rejected by the
--       existing BEFORE UPDATE maintenance triggers (id added to the
--       immutable-column checks).
--   (b) Sync index on tags: (owner_id, sync_revision, id).
--   (c) create_recipe / create_recipe_version now require at least one
--       ingredient AND at least one step on the DB side (empty array,
--       JSON null and non-array are errors), matching the UI rule.
--   (d) create_cooking_record validates p_actuals format and types on the
--       DB side: it must be a JSON object; the known keys, when present
--       and not JSON null, must be schema_version = positive integer,
--       notes = string, temperature_c = number,
--       duration_sec = non-negative integer.
--   (e) Design item A is confirmed (NOTES §1.A): the JSON argument shapes
--       of 0001 are formally adopted, with these clarifications now made
--       explicit in the function specs and enforced where noted:
--         * p_recipe.note is the change memo of the first version (v1).
--         * sort_order is 1-based: the fallback for a missing sort_order
--           now starts at 1 (0001 started at 0), and an explicitly given
--           sort_order < 1 is an error.
--         * p_ratings.overall_manual is the manual overall rating.
--       Design item C is also confirmed (NOTES §1.C): a freshly created
--       recipe has revision = 1 + (#methods) + (#tags) + 1 (the final +1
--       is the initial current_version_id setting). No DB change is
--       needed for C; clients must not assume the initial revision is 1.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- (a) ID immutability for cooking_records / tags.
--     The checks are added to the existing maintenance trigger functions,
--     so no new triggers are created and the trigger design (trg_10
--     maintain before trg_20 numbering) is unchanged.
-- ---------------------------------------------------------------------------

-- cooking_records: same body as 0001 §11.3 plus the id check on UPDATE.
create or replace function public.fn_cooking_records_maintain()
returns trigger
language plpgsql
as $func$
begin
  new.rating_overall_auto := (
    select round(avg(x)::numeric, 2)
      from (values (new.rating_taste), (new.rating_texture), (new.rating_aroma),
                   (new.rating_look), (new.rating_ease)) as t(x)
     where x is not null
  );

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id then
      raise exception 'cooking_records.id cannot be changed';
    end if;
    if new.owner_id is distinct from old.owner_id then
      raise exception 'cooking_records.owner_id cannot be changed';
    end if;
    if new.recipe_id is distinct from old.recipe_id
       or new.recipe_version_id is distinct from old.recipe_version_id
       or new.snapshot is distinct from old.snapshot
       or new.cooked_at is distinct from old.cooked_at then
      raise exception 'cooking_records snapshot, recipe, version and cooked_at are immutable';
    end if;
    new.updated_at := now();
    new.revision := old.revision + 1;
  end if;
  return new;
end;
$func$;

-- tags: same body as 0001 §11.4 plus the id check.
create or replace function public.fn_tags_maintain()
returns trigger
language plpgsql
as $func$
begin
  if new.id is distinct from old.id then
    raise exception 'tags.id cannot be changed';
  end if;
  if new.owner_id is distinct from old.owner_id then
    raise exception 'tags.owner_id cannot be changed';
  end if;
  new.updated_at := now();
  new.revision := old.revision + 1;
  return new;
end;
$func$;

-- ---------------------------------------------------------------------------
-- (b) Sync index for tags, mirroring the other owner-scoped sync indexes
--     of 0001 §9 (recipes / cooking_records).
-- ---------------------------------------------------------------------------
create index if not exists idx_tags_owner_sync
  on public.tags (owner_id, sync_revision, id);

-- ---------------------------------------------------------------------------
-- (c) + (e) create_recipe: full replacement of the 0001 body with
--     - at-least-one ingredient / step validation (before the key claim),
--     - sort_order treated as 1-based (explicit values < 1 are errors;
--       the missing-value fallback now starts at 1),
--     - header spec clarified (p_recipe.note = v1 change memo).
--     Everything else is identical to 0001.
-- ---------------------------------------------------------------------------
create or replace function public.create_recipe(
  p_key text,
  p_recipe jsonb,
  p_ingredients jsonb,
  p_steps jsonb,
  p_methods jsonb,
  p_tag_ids jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid         uuid;
  v_hash        text;
  v_claimed     text;
  v_old_fn      text;
  v_old_hash    text;
  v_old_result  jsonb;
  v_recipe_id   uuid;
  v_version_id  uuid;
  v_result      jsonb;
  v_ing         jsonb;
  v_step        jsonb;
  v_sort_order  integer;
  v_method      text;
  v_tag_id      uuid;
  v_kind        text;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if p_key is null or btrim(p_key) = '' then
    raise exception 'idempotency key is required';
  end if;
  if p_recipe is null then
    raise exception 'p_recipe is required';
  end if;

  v_kind := coalesce(p_recipe ->> 'kind', 'single');
  if v_kind <> 'single' then
    raise exception 'only kind ''single'' can be created in P0-1';
  end if;

  -- At least one ingredient and one step are required (DB side, matching
  -- the UI rule). JSON null and non-array values are rejected as well.
  if p_ingredients is null or jsonb_typeof(p_ingredients) <> 'array'
     or jsonb_array_length(p_ingredients) = 0 then
    raise exception 'at least one ingredient is required';
  end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array'
     or jsonb_array_length(p_steps) = 0 then
    raise exception 'at least one step is required';
  end if;

  -- Idempotency hash over function name + arguments (v2.4 §6, v2.5 §2.3).
  v_hash := public.fn_request_hash('create_recipe', jsonb_build_object(
    'recipe', p_recipe,
    'ingredients', p_ingredients,
    'steps', p_steps,
    'methods', p_methods,
    'tag_ids', p_tag_ids));

  -- 1. Claim the key (v2.3 §1.8). ON CONFLICT DO NOTHING waits for a
  -- competing uncommitted claim, so this never errors on a race.
  insert into public.request_keys (owner_id, idempotency_key, function_name, request_hash)
  values (v_uid, p_key, 'create_recipe', v_hash)
  on conflict (owner_id, idempotency_key) do nothing
  returning idempotency_key into v_claimed;

  -- 2b. Replay: key already exists — verify function + content, return the
  -- stored result, or raise if anything differs.
  if v_claimed is null then
    select rk.function_name, rk.request_hash, rk.result_data
      into v_old_fn, v_old_hash, v_old_result
      from public.request_keys rk
     where rk.owner_id = v_uid and rk.idempotency_key = p_key;
    if v_old_fn is null then
      raise exception 'idempotency key % could not be claimed', p_key;
    end if;
    if v_old_fn <> 'create_recipe' or v_old_hash <> v_hash then
      raise exception 'idempotency key % was used with a different function or content; use a new key', p_key;
    end if;
    if v_old_result is null then
      raise exception 'idempotency key % has no recorded result yet', p_key;
    end if;
    return v_old_result;
  end if;

  -- 2a. First time: create everything in this same transaction.
  -- p_recipe.note is stored as the change memo of the first version (v1).
  insert into public.recipes (owner_id, title, kind, genre_code, dish_type_code,
                               research_status, is_favorite, memo)
  values (v_uid,
          p_recipe ->> 'title',
          'single',
          nullif(p_recipe ->> 'genre_code', ''),
          nullif(p_recipe ->> 'dish_type_code', ''),
          coalesce(nullif(p_recipe ->> 'research_status', ''), 'researching'),
          coalesce((p_recipe ->> 'is_favorite')::boolean, false),
          p_recipe ->> 'memo')
  returning id into v_recipe_id;

  insert into public.recipe_versions (recipe_id, version_no, note)
  values (v_recipe_id, 1, p_recipe ->> 'note')
  returning id into v_version_id;

  -- Ingredients (A/B-form and range CHECKs enforce validity).
  -- sort_order is 1-based: an explicit value must be >= 1; a missing
  -- value falls back to the next free position starting from 1.
  for v_ing in select value from jsonb_array_elements(p_ingredients) loop
    v_sort_order := (v_ing ->> 'sort_order')::integer;
    if v_sort_order is not null and v_sort_order < 1 then
      raise exception 'ingredient sort_order must be >= 1 (1-based)';
    end if;
    insert into public.recipe_version_ingredients
      (version_id, name, amount, unit, amount_text, group_name, sort_order)
    values (
      v_version_id,
      v_ing ->> 'name',
      (v_ing ->> 'amount')::numeric,
      v_ing ->> 'unit',
      v_ing ->> 'amount_text',
      v_ing ->> 'group_name',
      coalesce(v_sort_order,
               (select coalesce(max(sort_order), 0) + 1
                  from public.recipe_version_ingredients
                 where version_id = v_version_id))
    );
  end loop;

  -- Steps (same sort_order rule as ingredients).
  for v_step in select value from jsonb_array_elements(p_steps) loop
    v_sort_order := (v_step ->> 'sort_order')::integer;
    if v_sort_order is not null and v_sort_order < 1 then
      raise exception 'step sort_order must be >= 1 (1-based)';
    end if;
    insert into public.recipe_version_steps
      (version_id, body, heat, duration_sec, sort_order)
    values (
      v_version_id,
      v_step ->> 'body',
      v_step ->> 'heat',
      (v_step ->> 'duration_sec')::integer,
      coalesce(v_sort_order,
               (select coalesce(max(sort_order), 0) + 1
                  from public.recipe_version_steps
                 where version_id = v_version_id))
    );
  end loop;

  -- Cooking methods (multiple selection). FK validates the codes.
  -- Each insert touches the parent recipe via trigger (revision +1 each);
  -- see NOTES.md §1.C for the confirmed revision of a freshly created
  -- recipe: 1 + (#methods) + (#tags) + 1.
  if p_methods is not null and p_methods <> 'null'::jsonb then
    for v_method in select value from jsonb_array_elements_text(p_methods) loop
      insert into public.recipe_methods (recipe_id, method_code)
      values (v_recipe_id, v_method);
    end loop;
  end if;

  -- Tags: caller must own each tag (functions bypass RLS, so the check is
  -- done here explicitly, mirroring the recipe_tags INSERT policy).
  if p_tag_ids is not null and p_tag_ids <> 'null'::jsonb then
    for v_tag_id in select value::uuid from jsonb_array_elements_text(p_tag_ids) loop
      if not exists (select 1 from public.tags t
                      where t.id = v_tag_id and t.owner_id = v_uid) then
        raise exception 'tag % does not exist or is not owned by the caller', v_tag_id;
      end if;
      insert into public.recipe_tags (recipe_id, tag_id)
      values (v_recipe_id, v_tag_id);
    end loop;
  end if;

  -- Initial formal version. This is an UPDATE, so the recipes maintain
  -- trigger would block it; the transaction-local flag is the sanctioned
  -- exception (v2.4 §5.1). The flag dies with the transaction.
  perform set_config('app.allow_current_version_change', 'on', true);
  update public.recipes set current_version_id = v_version_id
   where id = v_recipe_id;

  v_result := jsonb_build_object('recipe_id', v_recipe_id, 'version_id', v_version_id);
  update public.request_keys set result_data = v_result
   where owner_id = v_uid and idempotency_key = p_key;
  return v_result;
end;
$func$;

-- ---------------------------------------------------------------------------
-- (c) + (e) create_recipe_version: full replacement of the 0001 body with
--     the same at-least-one validation and 1-based sort_order handling.
--     Everything else is identical to 0001.
-- ---------------------------------------------------------------------------
create or replace function public.create_recipe_version(
  p_key text,
  p_recipe_id uuid,
  p_note text,
  p_ingredients jsonb,
  p_steps jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid         uuid;
  v_hash        text;
  v_claimed     text;
  v_old_fn      text;
  v_old_hash    text;
  v_old_result  jsonb;
  v_version_id  uuid;
  v_version_no  integer;
  v_result      jsonb;
  v_ing         jsonb;
  v_step        jsonb;
  v_sort_order  integer;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if p_key is null or btrim(p_key) = '' then
    raise exception 'idempotency key is required';
  end if;
  if p_recipe_id is null then
    raise exception 'p_recipe_id is required';
  end if;

  -- At least one ingredient and one step are required (same rule as
  -- create_recipe).
  if p_ingredients is null or jsonb_typeof(p_ingredients) <> 'array'
     or jsonb_array_length(p_ingredients) = 0 then
    raise exception 'at least one ingredient is required';
  end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array'
     or jsonb_array_length(p_steps) = 0 then
    raise exception 'at least one step is required';
  end if;

  v_hash := public.fn_request_hash('create_recipe_version', jsonb_build_object(
    'recipe_id', p_recipe_id,
    'note', p_note,
    'ingredients', p_ingredients,
    'steps', p_steps));

  insert into public.request_keys (owner_id, idempotency_key, function_name, request_hash)
  values (v_uid, p_key, 'create_recipe_version', v_hash)
  on conflict (owner_id, idempotency_key) do nothing
  returning idempotency_key into v_claimed;

  if v_claimed is null then
    select rk.function_name, rk.request_hash, rk.result_data
      into v_old_fn, v_old_hash, v_old_result
      from public.request_keys rk
     where rk.owner_id = v_uid and rk.idempotency_key = p_key;
    if v_old_fn is null then
      raise exception 'idempotency key % could not be claimed', p_key;
    end if;
    if v_old_fn <> 'create_recipe_version' or v_old_hash <> v_hash then
      raise exception 'idempotency key % was used with a different function or content; use a new key', p_key;
    end if;
    if v_old_result is null then
      raise exception 'idempotency key % has no recorded result yet', p_key;
    end if;
    return v_old_result;
  end if;

  -- Lock the parent row first: ownership check + version_no serialisation.
  perform 1
    from public.recipes r
   where r.id = p_recipe_id and r.owner_id = v_uid
     for update;
  if not found then
    raise exception 'recipe % does not exist or is not owned by the caller', p_recipe_id;
  end if;

  select coalesce(max(version_no), 0) + 1 into v_version_no
    from public.recipe_versions where recipe_id = p_recipe_id;

  insert into public.recipe_versions (recipe_id, version_no, note)
  values (p_recipe_id, v_version_no, p_note)
  returning id into v_version_id;

  -- sort_order is 1-based (same rule as create_recipe).
  for v_ing in select value from jsonb_array_elements(p_ingredients) loop
    v_sort_order := (v_ing ->> 'sort_order')::integer;
    if v_sort_order is not null and v_sort_order < 1 then
      raise exception 'ingredient sort_order must be >= 1 (1-based)';
    end if;
    insert into public.recipe_version_ingredients
      (version_id, name, amount, unit, amount_text, group_name, sort_order)
    values (
      v_version_id,
      v_ing ->> 'name',
      (v_ing ->> 'amount')::numeric,
      v_ing ->> 'unit',
      v_ing ->> 'amount_text',
      v_ing ->> 'group_name',
      coalesce(v_sort_order,
               (select coalesce(max(sort_order), 0) + 1
                  from public.recipe_version_ingredients
                 where version_id = v_version_id))
    );
  end loop;

  for v_step in select value from jsonb_array_elements(p_steps) loop
    v_sort_order := (v_step ->> 'sort_order')::integer;
    if v_sort_order is not null and v_sort_order < 1 then
      raise exception 'step sort_order must be >= 1 (1-based)';
    end if;
    insert into public.recipe_version_steps
      (version_id, body, heat, duration_sec, sort_order)
    values (
      v_version_id,
      v_step ->> 'body',
      v_step ->> 'heat',
      (v_step ->> 'duration_sec')::integer,
      coalesce(v_sort_order,
               (select coalesce(max(sort_order), 0) + 1
                  from public.recipe_version_steps
                 where version_id = v_version_id))
    );
  end loop;

  -- Touch the parent: revision +1 and updated_at via the normal trigger
  -- path; current_version_id is NOT changed (v2.3 §1.4, REV-03).
  update public.recipes set updated_at = now() where id = p_recipe_id;

  v_result := jsonb_build_object('version_id', v_version_id, 'version_no', v_version_no);
  update public.request_keys set result_data = v_result
   where owner_id = v_uid and idempotency_key = p_key;
  return v_result;
end;
$func$;

-- ---------------------------------------------------------------------------
-- (d) + (e) create_cooking_record: full replacement of the 0001 body with
--     p_actuals format/type validation added before the key claim.
--     p_ratings.overall_manual is the manual overall rating (stored in
--     rating_overall_manual). Everything else is identical to 0001.
-- ---------------------------------------------------------------------------
create or replace function public.create_cooking_record(
  p_key text,
  p_recipe_version_id uuid,
  p_cooked_at timestamptz,
  p_ratings jsonb,
  p_memo text,
  p_actuals jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid         uuid;
  v_hash        text;
  v_claimed     text;
  v_old_fn      text;
  v_old_hash    text;
  v_old_result  jsonb;
  v_recipe_id   uuid;
  v_recipe      public.recipes%rowtype;
  v_version     public.recipe_versions%rowtype;
  v_snapshot    jsonb;
  v_record_id   uuid;
  v_result      jsonb;
  v_actuals     jsonb;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if p_key is null or btrim(p_key) = '' then
    raise exception 'idempotency key is required';
  end if;
  if p_recipe_version_id is null then
    raise exception 'p_recipe_version_id is required';
  end if;
  if p_cooked_at is null then
    raise exception 'p_cooked_at is required';
  end if;

  -- p_actuals validation (v2.3 §3.2 shape): when given, it must be a JSON
  -- object, and each known key that is present and not JSON null must
  -- have the correct type:
  --   schema_version : positive integer
  --   notes          : string
  --   temperature_c  : number
  --   duration_sec   : non-negative integer
  if p_actuals is not null then
    if jsonb_typeof(p_actuals) <> 'object' then
      raise exception 'p_actuals must be a JSON object';
    end if;
    if p_actuals ? 'schema_version'
       and p_actuals -> 'schema_version' <> 'null'::jsonb then
      if jsonb_typeof(p_actuals -> 'schema_version') <> 'number'
         or (p_actuals ->> 'schema_version')::numeric % 1 <> 0
         or (p_actuals ->> 'schema_version')::numeric < 1 then
        raise exception 'p_actuals.schema_version must be a positive integer';
      end if;
    end if;
    if p_actuals ? 'notes'
       and p_actuals -> 'notes' <> 'null'::jsonb
       and jsonb_typeof(p_actuals -> 'notes') <> 'string' then
      raise exception 'p_actuals.notes must be a string';
    end if;
    if p_actuals ? 'temperature_c'
       and p_actuals -> 'temperature_c' <> 'null'::jsonb
       and jsonb_typeof(p_actuals -> 'temperature_c') <> 'number' then
      raise exception 'p_actuals.temperature_c must be a number';
    end if;
    if p_actuals ? 'duration_sec'
       and p_actuals -> 'duration_sec' <> 'null'::jsonb then
      if jsonb_typeof(p_actuals -> 'duration_sec') <> 'number'
         or (p_actuals ->> 'duration_sec')::numeric % 1 <> 0
         or (p_actuals ->> 'duration_sec')::numeric < 0 then
        raise exception 'p_actuals.duration_sec must be a non-negative integer';
      end if;
    end if;
  end if;

  -- cooked_at is normalised to UTC text inside the hash so that the same
  -- instant sent with a different timezone offset still hashes identically.
  v_hash := public.fn_request_hash('create_cooking_record', jsonb_build_object(
    'recipe_version_id', p_recipe_version_id,
    'cooked_at', to_char(p_cooked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'ratings', p_ratings,
    'memo', p_memo,
    'actuals', p_actuals));

  insert into public.request_keys (owner_id, idempotency_key, function_name, request_hash)
  values (v_uid, p_key, 'create_cooking_record', v_hash)
  on conflict (owner_id, idempotency_key) do nothing
  returning idempotency_key into v_claimed;

  if v_claimed is null then
    select rk.function_name, rk.request_hash, rk.result_data
      into v_old_fn, v_old_hash, v_old_result
      from public.request_keys rk
     where rk.owner_id = v_uid and rk.idempotency_key = p_key;
    if v_old_fn is null then
      raise exception 'idempotency key % could not be claimed', p_key;
    end if;
    if v_old_fn <> 'create_cooking_record' or v_old_hash <> v_hash then
      raise exception 'idempotency key % was used with a different function or content; use a new key', p_key;
    end if;
    if v_old_result is null then
      raise exception 'idempotency key % has no recorded result yet', p_key;
    end if;
    return v_old_result;
  end if;

  -- Ownership: version -> recipe -> owner (v2.3 §1.7).
  select v.* into v_version
    from public.recipe_versions v
   where v.id = p_recipe_version_id;
  if not found then
    raise exception 'recipe version % does not exist', p_recipe_version_id;
  end if;
  select r.* into v_recipe
    from public.recipes r where r.id = v_version.recipe_id;
  if v_recipe.owner_id <> v_uid then
    raise exception 'recipe version % is not owned by the caller', p_recipe_version_id;
  end if;
  v_recipe_id := v_recipe.id;

  -- Snapshot (v2.3 §3.1): classification with code + label AT CREATION TIME,
  -- so later master-label or recipe-classification changes never rewrite
  -- past records. component / components are P1 reservations (null / []).
  select jsonb_build_object(
    'schema_version', 1,
    'captured_at', now(),
    'recipe', jsonb_build_object(
      'id', v_recipe.id,
      'title', v_recipe.title,
      'kind', v_recipe.kind,
      'version_id', v_version.id,
      'version_no', v_version.version_no,
      'version_note', v_version.note),
    'classification', jsonb_build_object(
      'genre', (select jsonb_build_object('code', g.code, 'label', g.label)
                  from public.genres g where g.code = v_recipe.genre_code),
      'dish_type', (select jsonb_build_object('code', dt.code, 'label', dt.label)
                      from public.dish_types dt where dt.code = v_recipe.dish_type_code),
      'methods', coalesce((
        select jsonb_agg(jsonb_build_object('code', cm.code, 'label', cm.label)
                         order by cm.code)
          from public.recipe_methods rm
          join public.cooking_methods cm on cm.code = rm.method_code
         where rm.recipe_id = v_recipe.id), '[]'::jsonb)),
    'ingredients', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', i.name, 'amount', i.amount, 'unit', i.unit,
               'amount_text', i.amount_text, 'group_name', i.group_name,
               'component', null)
               order by i.sort_order)
        from public.recipe_version_ingredients i
       where i.version_id = v_version.id), '[]'::jsonb),
    'steps', coalesce((
      select jsonb_agg(jsonb_build_object(
               'body', s.body, 'heat', s.heat, 'duration_sec', s.duration_sec)
               order by s.sort_order)
        from public.recipe_version_steps s
       where s.version_id = v_version.id), '[]'::jsonb),
    'components', '[]'::jsonb)
    into v_snapshot;

  -- actuals: client-supplied value as-is, else the §3.2 skeleton.
  v_actuals := coalesce(p_actuals,
    '{"schema_version": 1, "notes": null, "temperature_c": null, "duration_sec": null}'::jsonb);

  insert into public.cooking_records (
    owner_id, recipe_id, recipe_version_id, snapshot, cooked_at,
    rating_taste, rating_texture, rating_aroma, rating_look, rating_ease,
    rating_overall_manual, memo, actuals)
  values (
    v_uid, v_recipe_id, p_recipe_version_id, v_snapshot, p_cooked_at,
    (p_ratings ->> 'taste')::integer,
    (p_ratings ->> 'texture')::integer,
    (p_ratings ->> 'aroma')::integer,
    (p_ratings ->> 'look')::integer,
    (p_ratings ->> 'ease')::integer,
    (p_ratings ->> 'overall_manual')::integer,
    p_memo, v_actuals)
  returning id into v_record_id;

  v_result := jsonb_build_object('record_id', v_record_id);
  update public.request_keys set result_data = v_result
   where owner_id = v_uid and idempotency_key = p_key;
  return v_result;
end;
$func$;

-- ============================================================================
-- End of migration 0002_e2_review_fixes.
-- ============================================================================
