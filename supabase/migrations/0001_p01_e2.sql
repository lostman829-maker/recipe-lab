-- ============================================================================
-- レシピ研究所 (Recipe Lab) — P0-1 / E2 Supabase migration
-- File: 0001_p01_e2.sql
--
-- Source of truth (approved design docs only):
--   * p0-1-detailed-design-v2.3.md  (full text: tables, RLS, functions,
--     triggers, revision rules)
--   * p0-1-detailed-design-v2.4.md  (delta: get_sync_changes input validation,
--     sync_deletions single numbering path, \S string CHECKs with length
--     limits, current_version_id / kind trigger protection, 15 tables)
--   * p0-1-detailed-design-v2.5.md  (delta: get_sync_changes first-sync with
--     p_upper NULL fixing upper bound R server-side and p_cursor must be 0;
--     request_hash numeric normalization via canonicalize_jsonb before
--     hashing)
--
-- Precedence on conflict: v2.5 > v2.4 > v2.3.
-- This file only CREATES database objects. It does not connect to, or apply
-- anything to, any Supabase project. Apply it with `supabase db push` (or
-- the Supabase SQL editor) after review.
-- Companion notes (ambiguities, assumptions, test checklist):
--   0001_p01_e2_NOTES.md
-- ============================================================================

-- pgcrypto (for extensions.digest / SHA-256). Supabase keeps extensions in
-- the `extensions` schema; create the schema if this runs elsewhere.
create schema if not exists extensions;
create extension if not exists "pgcrypto" with schema extensions;

-- ============================================================================
-- 1. Fixed classification masters (D. system masters, read-only for clients)
--    v2.3 §1.2. sort_order follows the order listed in the design.
-- ============================================================================

create table if not exists public.genres (
  code       text primary key,
  label      text not null,
  sort_order integer not null
);

create table if not exists public.dish_types (
  code       text primary key,
  label      text not null,
  sort_order integer not null
);

create table if not exists public.cooking_methods (
  code       text primary key,
  label      text not null,
  sort_order integer not null
);

insert into public.genres (code, label, sort_order) values
  ('washoku',      '和食',             1),
  ('yoshoku',      '洋食',             2),
  ('italian',      'イタリアン',       3),
  ('french',       'フレンチ',         4),
  ('chuka',        '中華',             5),
  ('asian_ethnic', 'アジア・エスニック', 6),
  ('korean',       '韓国料理',         7),
  ('other',        'その他',           8)
on conflict (code) do nothing;

insert into public.dish_types (code, label, sort_order) values
  ('main',      '主菜',               1),
  ('side',      '副菜',               2),
  ('staple',    '主食',               3),
  ('soup',      'スープ・汁物',       4),
  ('sauce',     'ソース・ドレッシング', 5),
  ('appetizer', '前菜',               6),
  ('dessert',   'デザート',           7),
  ('snack',     '軽食・おつまみ',     8),
  ('other',     'その他',             9)
on conflict (code) do nothing;

insert into public.cooking_methods (code, label, sort_order) values
  ('grill',     '焼く',           1),
  ('oven',      'オーブン調理',   2),
  ('stir_fry',  '炒める',         3),
  ('simmer',    '煮る',           4),
  ('boil',      '茹でる',         5),
  ('deep_fry',  '揚げる',         6),
  ('pan_fry',   '揚げ焼き',       7),
  ('steam',     '蒸す',           8),
  ('microwave', '電子レンジ調理', 9),
  ('no_heat',   '非加熱',        10),
  ('other',     'その他',        11)
on conflict (code) do nothing;

-- ============================================================================
-- 2. Profiles / sync infrastructure / idempotency / deletion events
-- ============================================================================

create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- v2.4 §4.2: display_name 50 chars max; if given, must contain a
  -- non-whitespace character (\S covers tab / newline / full-width space).
  check (display_name is null
         or (char_length(display_name) <= 50 and display_name ~ '\S'))
);

create table if not exists public.user_sync_state (
  owner_id         uuid primary key references auth.users (id) on delete cascade,
  current_revision bigint not null default 0
);

create table if not exists public.request_keys (
  owner_id        uuid not null references auth.users (id) on delete cascade,
  idempotency_key text not null,
  function_name   text not null,
  request_hash    text not null,
  result_data     jsonb,  -- full return value, recorded on completion (v2.3 §1.8)
  created_at      timestamptz not null default now(),
  primary key (owner_id, idempotency_key)
);

create table if not exists public.sync_deletions (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references auth.users (id) on delete cascade,
  table_name     text not null check (table_name in ('recipe_methods', 'recipe_tags')),
  -- Full primary key of the deleted row, e.g.
  -- {"recipe_id":"...","method_code":"grill"} (v2.3 §1.3 / v2.4 §3).
  row_key        jsonb not null,
  -- Numbered by this table's own BEFORE INSERT trigger only (v2.4 §3.1).
  sync_revision  bigint not null,
  created_at     timestamptz not null default now()
);
-- Retained indefinitely in P0-1 (v2.3 §1.3). No expiry / cleanup here.

-- ============================================================================
-- 3. Recipes (A. normal business data)
--    NOTE: the composite FK (id, current_version_id) -> recipe_versions
--    is added AFTER recipe_versions is created (circular reference).
-- ============================================================================

create table if not exists public.recipes (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null references auth.users (id),
  title              text not null,
  kind               text not null default 'single'
                     check (kind in ('single', 'part', 'composite')),
  genre_code         text references public.genres (code),
  dish_type_code     text references public.dish_types (code),
  research_status    text not null default 'researching'
                     check (research_status in ('researching', 'established', 'paused')),
  current_version_id uuid,
  is_favorite        boolean not null default false,
  memo               text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  revision           integer not null default 1,  -- trigger-managed (v2.3 §1.4)
  deleted_at         timestamptz,                  -- logical delete, kept indefinitely
  sync_revision      bigint not null,              -- trigger-assigned (v2.3 §1.5)
  -- v2.4 §4.2: title 1-100 chars, must contain \S; memo max 2000 chars.
  check (char_length(title) between 1 and 100 and title ~ '\S'),
  check (memo is null or char_length(memo) <= 2000),
  -- Composite unique key so cooking_records can guarantee
  -- (recipe_id, owner_id) consistency (v2.3 §1.3).
  unique (id, owner_id)
);

-- ============================================================================
-- 4. Recipe methods (B. child table, owned via parent recipe)
-- ============================================================================

create table if not exists public.recipe_methods (
  recipe_id     uuid not null references public.recipes (id),
  method_code   text not null references public.cooking_methods (code),
  created_at    timestamptz not null default now(),
  sync_revision bigint not null,  -- trigger-assigned
  primary key (recipe_id, method_code)
);

-- ============================================================================
-- 5. Recipe versions (C. immutable data)
-- ============================================================================

create table if not exists public.recipe_versions (
  id                        uuid primary key default gen_random_uuid(),
  recipe_id                 uuid not null references public.recipes (id) on delete restrict,
  version_no                integer not null,
  note                      text,  -- change memo, max 500 chars (v2.4 §4.2)
  created_by_ai_proposal_id uuid,   -- P1 AI lineage column; always NULL in P0-1
  created_at                timestamptz not null default now(),
  sync_revision             bigint not null,  -- trigger-assigned
  check (note is null or char_length(note) <= 500),
  unique (recipe_id, version_no),
  unique (recipe_id, id)
);

-- Composite FK from recipes to its current (formal) version (v2.3 §1.3).
-- Added here because recipe_versions did not exist when recipes was created.
alter table public.recipes
  add constraint recipes_current_version_fk
  foreign key (id, current_version_id)
  references public.recipe_versions (recipe_id, id);

-- ============================================================================
-- 6. Version ingredients / steps (C. immutable data)
-- ============================================================================

create table if not exists public.recipe_version_ingredients (
  id           uuid primary key default gen_random_uuid(),
  version_id   uuid not null references public.recipe_versions (id) on delete cascade,
  name         text not null,
  amount       numeric(10,3),
  unit         text,
  amount_text  text,
  group_name   text,
  sort_order   integer not null,
  sync_revision bigint not null,  -- trigger-assigned
  unique (version_id, sort_order),
  -- v2.4 §4.2: name 1-100 chars with \S; unit 1-20 chars with \S (A-form);
  -- amount_text 1-100 chars with \S (B-form); group_name max 50, \S if given.
  check (char_length(name) between 1 and 100 and name ~ '\S'),
  check (unit is null or (char_length(unit) between 1 and 20 and unit ~ '\S')),
  check (amount_text is null
         or (char_length(amount_text) between 1 and 100 and amount_text ~ '\S')),
  check (group_name is null
         or (char_length(group_name) <= 50 and group_name ~ '\S')),
  -- v2.3 §1.3 (M4), \S wording unified per v2.4 §4.1:
  -- A-form (amount + unit, amount_text NULL) XOR B-form (amount_text only).
  check (
    (amount is not null and unit is not null and unit ~ '\S' and amount_text is null)
    or
    (amount is null and unit is null and amount_text is not null and amount_text ~ '\S')
  ),
  check (amount is null or (amount > 0 and amount <= 100000))
);

create table if not exists public.recipe_version_steps (
  id            uuid primary key default gen_random_uuid(),
  version_id    uuid not null references public.recipe_versions (id) on delete cascade,
  body          text not null,
  heat          text,
  duration_sec  integer,
  sort_order    integer not null,
  sync_revision bigint not null,  -- trigger-assigned
  unique (version_id, sort_order),
  -- v2.4 §4.2: body 1-2000 chars with \S; heat max 50, \S if given.
  check (char_length(body) between 1 and 2000 and body ~ '\S'),
  check (heat is null or (char_length(heat) <= 50 and heat ~ '\S')),
  check (duration_sec is null or duration_sec >= 0)
);

-- ============================================================================
-- 7. Cooking records (A. normal business data, snapshot immutable)
-- ============================================================================

create table if not exists public.cooking_records (
  id                    uuid primary key default gen_random_uuid(),
  owner_id              uuid not null references auth.users (id),
  recipe_id             uuid not null,
  recipe_version_id     uuid not null,
  snapshot              jsonb not null,  -- server-generated, immutable (v2.3 §3.1)
  cooked_at             timestamptz not null,  -- immutable
  rating_taste          integer check (rating_taste is null or rating_taste between 1 and 5),
  rating_texture        integer check (rating_texture is null or rating_texture between 1 and 5),
  rating_aroma          integer check (rating_aroma is null or rating_aroma between 1 and 5),
  rating_look           integer check (rating_look is null or rating_look between 1 and 5),
  rating_ease           integer check (rating_ease is null or rating_ease between 1 and 5),
  -- Average of the entered ratings only, 2 decimal places, trigger-computed.
  rating_overall_auto   numeric(3,2),
  rating_overall_manual integer check (rating_overall_manual is null or rating_overall_manual between 1 and 5),
  -- Effective overall rating (v2.3 §3.3): manual wins, else rounded auto.
  -- Provided as a generated column (the design allows a view or a generated
  -- column); see NOTES.md.
  rating_overall_effective integer generated always as (
    coalesce(rating_overall_manual, round(rating_overall_auto)::integer)
  ) stored,
  memo                  text,
  actuals               jsonb,  -- v2.3 §3.2
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  revision              integer not null default 1,  -- trigger-managed
  deleted_at            timestamptz,                  -- logical delete
  sync_revision         bigint not null,              -- trigger-assigned
  check (memo is null or char_length(memo) <= 5000),
  -- Referential integrity (v2.3 §1.3): version must belong to the recipe,
  -- and the recipe's owner must match the record's owner.
  foreign key (recipe_id, recipe_version_id)
    references public.recipe_versions (recipe_id, id),
  foreign key (recipe_id, owner_id)
    references public.recipes (id, owner_id)
);

-- ============================================================================
-- 8. Tags (A) / recipe_tags (B)
--    Tags use logical deletion in P0-1 (v2.3 §1.3): deleting a tag keeps the
--    recipe_tags link rows; display hides deleted tags, restore revives them.
-- ============================================================================

create table if not exists public.tags (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references auth.users (id),
  name          text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  revision      integer not null default 1,  -- trigger-managed
  deleted_at    timestamptz,                  -- logical delete
  sync_revision bigint not null,              -- trigger-assigned
  -- v2.4 §4.2: name 1-30 chars with \S; unique per owner.
  check (char_length(name) between 1 and 30 and name ~ '\S'),
  unique (owner_id, name)
);

create table if not exists public.recipe_tags (
  recipe_id     uuid not null references public.recipes (id),
  tag_id        uuid not null references public.tags (id),
  created_at    timestamptz not null default now(),
  sync_revision bigint not null,  -- trigger-assigned
  primary key (recipe_id, tag_id)
);

-- ============================================================================
-- 9. Indexes (v2.3 §1.6)
-- ============================================================================

create index if not exists idx_recipes_owner_deleted_updated
  on public.recipes (owner_id, deleted_at, updated_at desc);
create index if not exists idx_recipes_owner_status
  on public.recipes (owner_id, research_status);
create index if not exists idx_recipes_owner_genre
  on public.recipes (owner_id, genre_code);
create index if not exists idx_recipes_owner_dish_type
  on public.recipes (owner_id, dish_type_code);
create index if not exists idx_recipes_owner_sync
  on public.recipes (owner_id, sync_revision, id);

create index if not exists idx_recipe_versions_sync
  on public.recipe_versions (sync_revision, id);

create index if not exists idx_ingredients_version_sort
  on public.recipe_version_ingredients (version_id, sort_order);
create index if not exists idx_ingredients_sync
  on public.recipe_version_ingredients (sync_revision, id);
create index if not exists idx_steps_version_sort
  on public.recipe_version_steps (version_id, sort_order);
create index if not exists idx_steps_sync
  on public.recipe_version_steps (sync_revision, id);

create index if not exists idx_cooking_records_owner_cooked
  on public.cooking_records (owner_id, cooked_at desc);
create index if not exists idx_cooking_records_recipe_cooked
  on public.cooking_records (recipe_id, cooked_at desc);
create index if not exists idx_cooking_records_owner_sync
  on public.cooking_records (owner_id, sync_revision, id);

create index if not exists idx_recipe_methods_recipe
  on public.recipe_methods (recipe_id);
create index if not exists idx_recipe_methods_sync
  on public.recipe_methods (sync_revision, recipe_id, method_code);
create index if not exists idx_recipe_tags_recipe
  on public.recipe_tags (recipe_id);
create index if not exists idx_recipe_tags_sync
  on public.recipe_tags (sync_revision, recipe_id, tag_id);

create index if not exists idx_sync_deletions_owner_sync
  on public.sync_deletions (owner_id, sync_revision, id);

-- ============================================================================
-- 10. Row Level Security (v2.3 §②)
--     No INSERT policy on recipes / recipe_versions / ingredients / steps /
--     cooking_records: creation is via SECURITY DEFINER functions only.
--     No DELETE policy anywhere: deletion is logical (deleted_at) or, for
--     recipe_methods / recipe_tags, physical via RLS DELETE + sync_deletions.
--     Unauthenticated users match nothing (auth.uid() is NULL).
-- ============================================================================

alter table public.profiles                    enable row level security;
alter table public.recipes                     enable row level security;
alter table public.recipe_methods              enable row level security;
alter table public.recipe_versions             enable row level security;
alter table public.recipe_version_ingredients  enable row level security;
alter table public.recipe_version_steps        enable row level security;
alter table public.cooking_records             enable row level security;
alter table public.tags                        enable row level security;
alter table public.recipe_tags                 enable row level security;
alter table public.genres                      enable row level security;
alter table public.dish_types                  enable row level security;
alter table public.cooking_methods             enable row level security;
alter table public.user_sync_state             enable row level security;
alter table public.request_keys                enable row level security;
alter table public.sync_deletions              enable row level security;

-- profiles: own row only; created by trigger, never deleted by clients.
create policy profiles_select on public.profiles
  for select to authenticated using (id = auth.uid());
create policy profiles_update on public.profiles
  for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- recipes: no INSERT policy (create_recipe only). UPDATE covers metadata,
-- logical delete and restore; owner_id change is also blocked by trigger.
create policy recipes_select on public.recipes
  for select to authenticated using (owner_id = auth.uid());
create policy recipes_update on public.recipes
  for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- recipe_versions: readable only via an owned parent recipe. No write policies.
create policy recipe_versions_select on public.recipe_versions
  for select to authenticated using (
    exists (select 1 from public.recipes r
            where r.id = recipe_versions.recipe_id
              and r.owner_id = auth.uid())
  );

-- ingredients / steps: readable only via version -> owned parent recipe.
create policy recipe_version_ingredients_select on public.recipe_version_ingredients
  for select to authenticated using (
    exists (select 1
            from public.recipe_versions v
            join public.recipes r on r.id = v.recipe_id
            where v.id = recipe_version_ingredients.version_id
              and r.owner_id = auth.uid())
  );
create policy recipe_version_steps_select on public.recipe_version_steps
  for select to authenticated using (
    exists (select 1
            from public.recipe_versions v
            join public.recipes r on r.id = v.recipe_id
            where v.id = recipe_version_steps.version_id
              and r.owner_id = auth.uid())
  );

-- cooking_records: no INSERT policy (create_cooking_record only).
-- UPDATE covers ratings / memo / actuals / logical delete; immutable columns
-- are also blocked by trigger.
create policy cooking_records_select on public.cooking_records
  for select to authenticated using (owner_id = auth.uid());
create policy cooking_records_update on public.cooking_records
  for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- tags: direct INSERT/UPDATE allowed for own rows; logical delete only.
create policy tags_select on public.tags
  for select to authenticated using (owner_id = auth.uid());
create policy tags_insert on public.tags
  for insert to authenticated with check (owner_id = auth.uid());
create policy tags_update on public.tags
  for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- recipe_tags: both the recipe and the tag must be owned by the caller.
create policy recipe_tags_select on public.recipe_tags
  for select to authenticated using (
    exists (select 1 from public.recipes r
            where r.id = recipe_tags.recipe_id
              and r.owner_id = auth.uid())
  );
create policy recipe_tags_insert on public.recipe_tags
  for insert to authenticated with check (
    exists (select 1 from public.recipes r
            where r.id = recipe_tags.recipe_id
              and r.owner_id = auth.uid())
    and
    exists (select 1 from public.tags t
            where t.id = recipe_tags.tag_id
              and t.owner_id = auth.uid())
  );
create policy recipe_tags_delete on public.recipe_tags
  for delete to authenticated using (
    exists (select 1 from public.recipes r
            where r.id = recipe_tags.recipe_id
              and r.owner_id = auth.uid())
  );

-- recipe_methods: owned parent recipe only. No UPDATE policy (re-link =
-- DELETE + INSERT).
create policy recipe_methods_select on public.recipe_methods
  for select to authenticated using (
    exists (select 1 from public.recipes r
            where r.id = recipe_methods.recipe_id
              and r.owner_id = auth.uid())
  );
create policy recipe_methods_insert on public.recipe_methods
  for insert to authenticated with check (
    exists (select 1 from public.recipes r
            where r.id = recipe_methods.recipe_id
              and r.owner_id = auth.uid())
  );
create policy recipe_methods_delete on public.recipe_methods
  for delete to authenticated using (
    exists (select 1 from public.recipes r
            where r.id = recipe_methods.recipe_id
              and r.owner_id = auth.uid())
  );

-- request_keys: own rows, SELECT only (writes happen inside functions).
create policy request_keys_select on public.request_keys
  for select to authenticated using (owner_id = auth.uid());

-- user_sync_state: NO policies at all — accessible only via functions /
-- triggers (v2.3 §②).

-- sync_deletions: own rows, SELECT only (writes happen inside triggers).
-- Actual consumption is via get_sync_changes (v2.4 §3.4).
create policy sync_deletions_select on public.sync_deletions
  for select to authenticated using (owner_id = auth.uid());

-- Classification masters: readable by any authenticated user, never writable.
create policy genres_select on public.genres
  for select to authenticated using (true);
create policy dish_types_select on public.dish_types
  for select to authenticated using (true);
create policy cooking_methods_select on public.cooking_methods
  for select to authenticated using (true);

-- Table privileges for the authenticated role, matching what the policies
-- allow (RLS still decides per row). No grants to anon: unauthenticated
-- users get nothing. user_sync_state gets no grant (function/trigger only).
grant select on public.genres, public.dish_types, public.cooking_methods
  to authenticated;
grant select, update on public.profiles to authenticated;
grant select, update on public.recipes to authenticated;
grant select on public.recipe_versions to authenticated;
grant select on public.recipe_version_ingredients, public.recipe_version_steps
  to authenticated;
grant select, update on public.cooking_records to authenticated;
grant select, insert, update on public.tags to authenticated;
grant select, insert, delete on public.recipe_tags to authenticated;
grant select, insert, delete on public.recipe_methods to authenticated;
grant select on public.request_keys to authenticated;
grant select on public.sync_deletions to authenticated;

-- ============================================================================
-- 11. Trigger functions
--     Common safety: SECURITY DEFINER + search_path = '' + fully qualified
--     references, wherever a trigger touches other tables or RLS-protected
--     infrastructure tables (v2.3 §1.7, v2.4 §3.2). Plain row-only triggers
--     (updated_at / revision / immutability guards) need no extra privilege.
--     Trigger names carry numeric prefixes so execution order among BEFORE
--     triggers on the same table/event follows the design (v2.4 §3.3).
-- ============================================================================

-- 11.1 Sync-revision numbering (v2.3 §1.5, v2.4 §3.1).
--      Single numbering path: this BEFORE INSERT/UPDATE trigger is the ONLY
--      place that assigns sync_revision. It resolves the owner per table,
--      lazily creates the user's user_sync_state row, locks it FOR UPDATE,
--      increments current_revision, and stamps the new value on the row.
--      Because the lock is held until commit, revision order = commit order.
--      Client-supplied sync_revision values are always overwritten.
--      Attached to: all 8 sync tables (INSERT/UPDATE) + sync_deletions
--      (INSERT only, owner taken from NEW.owner_id directly). It is NOT
--      attached to DELETE on recipe_methods/recipe_tags: a deleted row gets
--      no number; its deletion event (sync_deletions row) gets exactly one.
create or replace function public.fn_assign_sync_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_owner   uuid;
  v_new_rev bigint;
begin
  if tg_table_name = 'sync_deletions' then
    -- Own BEFORE INSERT trigger; owner comes straight from the row (v2.4 §3.1).
    v_owner := new.owner_id;
  elsif tg_table_name in ('recipes', 'cooking_records', 'tags') then
    v_owner := new.owner_id;
  elsif tg_table_name = 'recipe_versions' then
    select r.owner_id into v_owner
      from public.recipes r where r.id = new.recipe_id;
  elsif tg_table_name in ('recipe_version_ingredients', 'recipe_version_steps') then
    select r.owner_id into v_owner
      from public.recipe_versions v
      join public.recipes r on r.id = v.recipe_id
     where v.id = new.version_id;
  elsif tg_table_name in ('recipe_methods', 'recipe_tags') then
    select r.owner_id into v_owner
      from public.recipes r where r.id = new.recipe_id;
  else
    raise exception 'fn_assign_sync_revision: unexpected table %', tg_table_name;
  end if;

  if v_owner is null then
    raise exception 'sync owner could not be resolved for table %', tg_table_name;
  end if;

  -- Lazy initialisation (second line of defence besides the auth trigger).
  insert into public.user_sync_state (owner_id, current_revision)
  values (v_owner, 0)
  on conflict (owner_id) do nothing;

  -- Lock the user's row and take the next revision (serialises this user's
  -- writes; the lock is held until the transaction commits).
  select current_revision into v_new_rev
    from public.user_sync_state where owner_id = v_owner for update;
  v_new_rev := v_new_rev + 1;
  update public.user_sync_state set current_revision = v_new_rev
   where owner_id = v_owner;

  new.sync_revision := v_new_rev;
  return new;
end;
$func$;

-- 11.2 recipes maintenance (v2.3 §1.4, v2.4 §5).
--      BEFORE UPDATE: updated_at refresh, revision forced to OLD + 1
--      (client values ignored), owner_id immutable, kind immutable, and
--      current_version_id changeable ONLY while set_current_version (or
--      create_recipe for its initial setting) holds the transaction-local
--      flag app.allow_current_version_change = 'on'.
create or replace function public.fn_recipes_maintain()
returns trigger
language plpgsql
as $func$
begin
  if new.owner_id is distinct from old.owner_id then
    raise exception 'recipes.owner_id cannot be changed';
  end if;
  if new.kind is distinct from old.kind then
    raise exception 'recipes.kind cannot be changed after creation';
  end if;
  if new.current_version_id is distinct from old.current_version_id
     and coalesce(current_setting('app.allow_current_version_change', true), '') <> 'on' then
    raise exception 'recipes.current_version_id can only be changed via set_current_version';
  end if;
  new.updated_at := now();
  new.revision := old.revision + 1;
  return new;
end;
$func$;

-- 11.3 cooking_records maintenance (v2.3 §1.3, §1.4, §3.3).
--      BEFORE INSERT OR UPDATE: rating_overall_auto is always recomputed
--      from the entered ratings (average, 2 decimals, NULL if none entered).
--      On UPDATE additionally: immutable columns (snapshot, recipe_id,
--      recipe_version_id, cooked_at, owner_id) cannot change; updated_at
--      refresh and revision forced to OLD + 1. Parent recipe is NOT touched
--      (record edits are not recipe changes).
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

-- 11.4 tags maintenance (v2.3 §1.4): owner immutable, revision +1, updated_at.
create or replace function public.fn_tags_maintain()
returns trigger
language plpgsql
as $func$
begin
  if new.owner_id is distinct from old.owner_id then
    raise exception 'tags.owner_id cannot be changed';
  end if;
  new.updated_at := now();
  new.revision := old.revision + 1;
  return new;
end;
$func$;

-- 11.5 profiles updated_at (v2.3 §1.1 common rule: updated_at via trigger).
create or replace function public.fn_touch_updated_at()
returns trigger
language plpgsql
as $func$
begin
  new.updated_at := now();
  return new;
end;
$func$;

-- 11.6 Immutability guard for C tables (v2.3 §1.1, §1.3):
--      versions, ingredients and steps can never be updated or deleted.
create or replace function public.fn_forbid_version_change()
returns trigger
language plpgsql
as $func$
begin
  raise exception 'immutable table % cannot be modified', tg_table_name;
  return null;
end;
$func$;

-- 11.7 Deletion-event recording (v2.3 §1.3, v2.4 §3.2/§3.3).
--      BEFORE DELETE on recipe_methods / recipe_tags. SECURITY DEFINER so
--      the event is always recorded regardless of the caller's RLS.
--      Inserts ONLY owner_id / table_name / row_key into sync_deletions and
--      NEVER sets sync_revision: the sync_deletions numbering trigger is the
--      single numbering path (no double numbering). If the owner cannot be
--      resolved, the delete itself fails (no event-less delete).
create or replace function public.fn_record_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_owner uuid;
begin
  select r.owner_id into v_owner
    from public.recipes r where r.id = old.recipe_id;
  if v_owner is null then
    raise exception 'deletion owner could not be resolved for table %', tg_table_name;
  end if;

  if tg_table_name = 'recipe_methods' then
    insert into public.sync_deletions (owner_id, table_name, row_key)
    values (v_owner, 'recipe_methods',
            jsonb_build_object('recipe_id', old.recipe_id,
                               'method_code', old.method_code));
  elsif tg_table_name = 'recipe_tags' then
    insert into public.sync_deletions (owner_id, table_name, row_key)
    values (v_owner, 'recipe_tags',
            jsonb_build_object('recipe_id', old.recipe_id,
                               'tag_id', old.tag_id));
  else
    raise exception 'fn_record_deletion: unexpected table %', tg_table_name;
  end if;
  return old;
end;
$func$;

-- 11.8 Parent touch (v2.3 §1.4, v2.4 §3.3 step 3).
--      AFTER INSERT OR DELETE on recipe_methods / recipe_tags: UPDATE the
--      parent recipe once. The recipes BEFORE UPDATE triggers then do the
--      rest (revision +1 exactly once, updated_at refresh, new
--      sync_revision). The touch never writes revision itself, so there is
--      no double counting.
create or replace function public.fn_touch_parent_recipe()
returns trigger
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_recipe_id uuid;
begin
  if tg_op = 'DELETE' then
    v_recipe_id := old.recipe_id;
  else
    v_recipe_id := new.recipe_id;
  end if;
  update public.recipes set updated_at = now() where id = v_recipe_id;
  return null;  -- AFTER trigger: return value is ignored.
end;
$func$;

-- 11.9 New-user initialisation (v2.3 §1.3 profiles, §1.5).
--      AFTER INSERT on auth.users: create profiles row + user_sync_state
--      row (0). Same safety measures as the other server-side functions.
create or replace function public.fn_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $func$
begin
  insert into public.profiles (id) values (new.id)
  on conflict (id) do nothing;
  insert into public.user_sync_state (owner_id, current_revision)
  values (new.id, 0)
  on conflict (owner_id) do nothing;
  return new;
end;
$func$;

-- ============================================================================
-- 12. Triggers
-- ============================================================================

-- New auth user -> profiles + user_sync_state.
create trigger trg_on_auth_user_created
  after insert on auth.users
  for each row execute function public.fn_handle_new_user();

-- profiles: updated_at only.
create trigger trg_10_profiles_updated_at
  before update on public.profiles
  for each row execute function public.fn_touch_updated_at();

-- recipes: maintain (revision/updated_at/guards) runs before numbering;
-- numbering only stamps sync_revision, so the order between them does not
-- affect the result. Prefixes keep the order explicit anyway.
create trigger trg_10_recipes_maintain
  before update on public.recipes
  for each row execute function public.fn_recipes_maintain();
create trigger trg_20_recipes_sync_revision
  before insert or update on public.recipes
  for each row execute function public.fn_assign_sync_revision();

-- cooking_records: maintain (auto rating + guards + revision) before numbering.
create trigger trg_10_cooking_records_maintain
  before insert or update on public.cooking_records
  for each row execute function public.fn_cooking_records_maintain();
create trigger trg_20_cooking_records_sync_revision
  before insert or update on public.cooking_records
  for each row execute function public.fn_assign_sync_revision();

-- tags: maintain before numbering.
create trigger trg_10_tags_maintain
  before update on public.tags
  for each row execute function public.fn_tags_maintain();
create trigger trg_20_tags_sync_revision
  before insert or update on public.tags
  for each row execute function public.fn_assign_sync_revision();

-- Versions / ingredients / steps: immutable + numbering (INSERT only for
-- numbering purposes; UPDATE/DELETE are rejected by the guard first — the
-- guard trigger is ordered before numbering by its lower prefix).
create trigger trg_10_recipe_versions_immutable
  before update or delete on public.recipe_versions
  for each row execute function public.fn_forbid_version_change();
create trigger trg_20_recipe_versions_sync_revision
  before insert or update on public.recipe_versions
  for each row execute function public.fn_assign_sync_revision();
create trigger trg_10_ingredients_immutable
  before update or delete on public.recipe_version_ingredients
  for each row execute function public.fn_forbid_version_change();
create trigger trg_20_ingredients_sync_revision
  before insert or update on public.recipe_version_ingredients
  for each row execute function public.fn_assign_sync_revision();
create trigger trg_10_steps_immutable
  before update or delete on public.recipe_version_steps
  for each row execute function public.fn_forbid_version_change();
create trigger trg_20_steps_sync_revision
  before insert or update on public.recipe_version_steps
  for each row execute function public.fn_assign_sync_revision();

-- recipe_methods / recipe_tags:
--   BEFORE DELETE: record the deletion event (trg_10).
--   INSERT/UPDATE: numbering only (DELETE is deliberately NOT numbered —
--   the deletion event carries the propagation, v2.4 §3.3).
--   AFTER INSERT/DELETE: touch the parent recipe once (trg_30).
create trigger trg_10_recipe_methods_record_deletion
  before delete on public.recipe_methods
  for each row execute function public.fn_record_deletion();
create trigger trg_20_recipe_methods_sync_revision
  before insert or update on public.recipe_methods
  for each row execute function public.fn_assign_sync_revision();
create trigger trg_30_recipe_methods_touch_parent
  after insert or delete on public.recipe_methods
  for each row execute function public.fn_touch_parent_recipe();

create trigger trg_10_recipe_tags_record_deletion
  before delete on public.recipe_tags
  for each row execute function public.fn_record_deletion();
create trigger trg_20_recipe_tags_sync_revision
  before insert or update on public.recipe_tags
  for each row execute function public.fn_assign_sync_revision();
create trigger trg_30_recipe_tags_touch_parent
  after insert or delete on public.recipe_tags
  for each row execute function public.fn_touch_parent_recipe();

-- sync_deletions: numbering only, owner from NEW.owner_id (v2.4 §3.1).
create trigger trg_10_sync_deletions_sync_revision
  before insert on public.sync_deletions
  for each row execute function public.fn_assign_sync_revision();

-- Internal trigger functions must not be callable by clients.
revoke all on function public.fn_assign_sync_revision() from public;
revoke all on function public.fn_recipes_maintain() from public;
revoke all on function public.fn_cooking_records_maintain() from public;
revoke all on function public.fn_tags_maintain() from public;
revoke all on function public.fn_touch_updated_at() from public;
revoke all on function public.fn_forbid_version_change() from public;
revoke all on function public.fn_record_deletion() from public;
revoke all on function public.fn_touch_parent_recipe() from public;
revoke all on function public.fn_handle_new_user() from public;

-- ============================================================================
-- 13. Idempotency helpers (v2.3 §1.8, v2.4 §6, v2.5 §2)
-- ============================================================================

-- canonicalize_jsonb(jsonb): recursively normalise a JSON value so that
-- numerically equal notations hash identically (v2.5 §2.3):
--   * integers (zero fractional part) -> integer notation
--     (1.0 -> 1, 100.00 -> 100, -0 -> 0)
--   * decimals -> trailing zeros stripped (100.50 -> 100.5, 0.250 -> 0.25)
--   * strings / booleans / null untouched; key order left to jsonb itself.
-- Implemented over numeric (never float) via text manipulation, so exact
-- decimal values are preserved. The claim in v2.4 that jsonb itself
-- normalises numeric notation is retracted by v2.5 and NOT relied on.
create or replace function public.canonicalize_jsonb(p_input jsonb)
returns jsonb
language plpgsql
immutable
as $func$
declare
  v_result jsonb;
  v_key    text;
  v_val    jsonb;
  v_elem   jsonb;
  v_text   text;
begin
  case jsonb_typeof(p_input)
    when 'object' then
      v_result := '{}'::jsonb;
      for v_key, v_val in select key, value from jsonb_each(p_input) loop
        v_result := v_result || jsonb_build_object(v_key, public.canonicalize_jsonb(v_val));
      end loop;
      return v_result;
    when 'array' then
      v_result := '[]'::jsonb;
      for v_elem in select value from jsonb_array_elements(p_input) loop
        v_result := v_result || public.canonicalize_jsonb(v_elem);
      end loop;
      return v_result;
    when 'number' then
      v_text := p_input::text;
      if v_text like '%.%' then
        v_text := rtrim(v_text, '0');  -- strip trailing zeros
        v_text := rtrim(v_text, '.');  -- strip trailing decimal point
      end if;
      if v_text = '-0' then
        v_text := '0';
      end if;
      return to_jsonb(v_text::numeric);
    else
      return p_input;
  end case;
end;
$func$;

-- fn_request_hash(fn, args): SHA-256 (hex) over the canonicalised text of
-- {"fn": <function name>, "args": <arguments>} (v2.4 §6, v2.5 §2.3).
-- The function name is part of the hash, so reusing a key across functions
-- is detected as a content mismatch as well as by the stored function_name.
create or replace function public.fn_request_hash(p_fn text, p_args jsonb)
returns text
language plpgsql
immutable
security definer
set search_path = ''
as $func$
declare
  v_canon jsonb;
begin
  v_canon := public.canonicalize_jsonb(
    jsonb_build_object('fn', p_fn, 'args', p_args));
  return encode(
    extensions.digest(convert_to(v_canon::text, 'UTF8'), 'sha256'),
    'hex');
end;
$func$;

revoke all on function public.canonicalize_jsonb(jsonb) from public;
revoke all on function public.fn_request_hash(text, jsonb) from public;

-- ============================================================================
-- 14. Server-side API functions (v2.3 §1.7)
--     All SECURITY DEFINER, search_path = '', fully qualified references,
--     auth.uid() checked first, owner_id never taken from the client.
--     EXECUTE revoked from PUBLIC, granted only to authenticated (see §16).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- create_recipe(p_key, p_recipe, p_ingredients, p_steps, p_methods, p_tag_ids)
--   One transaction: idempotency claim -> recipe -> v1 + ingredients + steps
--   -> recipe_methods / recipe_tags -> current_version_id = v1.
--   kind 'single' only (v2.3 §1.7, CON-07).
--   Assumed JSON shapes (design gives parameter names, not field layouts;
--   see NOTES.md):
--     p_recipe:     {"title", "genre_code", "dish_type_code",
--                    "research_status", "is_favorite", "memo",
--                    "kind" (optional, must be 'single' if present),
--                    "note" (optional v1 change memo)}
--     p_ingredients: [{"name","amount","unit","amount_text","group_name",
--                    "sort_order"}] (sort_order defaults to array position)
--     p_steps:       [{"body","heat","duration_sec","sort_order"}]
--     p_methods:     ["grill", "oven", ...] (cooking_methods codes)
--     p_tag_ids:     ["<uuid>", ...] (tags owned by the caller)
--   Returns {"recipe_id": ..., "version_id": ...}.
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
  if p_ingredients is not null and p_ingredients <> 'null'::jsonb then
    for v_ing in select value from jsonb_array_elements(p_ingredients) loop
      insert into public.recipe_version_ingredients
        (version_id, name, amount, unit, amount_text, group_name, sort_order)
      values (
        v_version_id,
        v_ing ->> 'name',
        (v_ing ->> 'amount')::numeric,
        v_ing ->> 'unit',
        v_ing ->> 'amount_text',
        v_ing ->> 'group_name',
        coalesce((v_ing ->> 'sort_order')::integer,
                 (select coalesce(max(sort_order), -1) + 1
                    from public.recipe_version_ingredients
                   where version_id = v_version_id))
      );
    end loop;
  end if;

  -- Steps.
  if p_steps is not null and p_steps <> 'null'::jsonb then
    for v_step in select value from jsonb_array_elements(p_steps) loop
      insert into public.recipe_version_steps
        (version_id, body, heat, duration_sec, sort_order)
      values (
        v_version_id,
        v_step ->> 'body',
        v_step ->> 'heat',
        (v_step ->> 'duration_sec')::integer,
        coalesce((v_step ->> 'sort_order')::integer,
                 (select coalesce(max(sort_order), -1) + 1
                    from public.recipe_version_steps
                   where version_id = v_version_id))
      );
    end loop;
  end if;

  -- Cooking methods (multiple selection). FK validates the codes.
  -- Each insert touches the parent recipe via trigger (revision +1 each);
  -- see NOTES.md for the resulting revision of a freshly created recipe.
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
-- create_recipe_version(p_key, p_recipe_id, p_note, p_ingredients, p_steps)
--   Locks the recipe row FOR UPDATE (serialises version_no allocation,
--   VER-08), verifies ownership, creates version_no = max + 1 with its
--   ingredients/steps, then touches the parent (revision +1, updated_at
--   refresh, current_version_id unchanged — v2.3 §1.4, REV-03).
--   Returns {"version_id": ..., "version_no": ...}.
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

  if p_ingredients is not null and p_ingredients <> 'null'::jsonb then
    for v_ing in select value from jsonb_array_elements(p_ingredients) loop
      insert into public.recipe_version_ingredients
        (version_id, name, amount, unit, amount_text, group_name, sort_order)
      values (
        v_version_id,
        v_ing ->> 'name',
        (v_ing ->> 'amount')::numeric,
        v_ing ->> 'unit',
        v_ing ->> 'amount_text',
        v_ing ->> 'group_name',
        coalesce((v_ing ->> 'sort_order')::integer,
                 (select coalesce(max(sort_order), -1) + 1
                    from public.recipe_version_ingredients
                   where version_id = v_version_id))
      );
    end loop;
  end if;

  if p_steps is not null and p_steps <> 'null'::jsonb then
    for v_step in select value from jsonb_array_elements(p_steps) loop
      insert into public.recipe_version_steps
        (version_id, body, heat, duration_sec, sort_order)
      values (
        v_version_id,
        v_step ->> 'body',
        v_step ->> 'heat',
        (v_step ->> 'duration_sec')::integer,
        coalesce((v_step ->> 'sort_order')::integer,
                 (select coalesce(max(sort_order), -1) + 1
                    from public.recipe_version_steps
                   where version_id = v_version_id))
      );
    end loop;
  end if;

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
-- create_cooking_record(p_key, p_recipe_version_id, p_cooked_at, p_ratings,
--                       p_memo, p_actuals)
--   Verifies the version exists and is owned by the caller (version ->
--   recipe -> owner); recipe_id and owner_id are derived server-side, never
--   taken from the client. Generates the snapshot (v2.3 §3.1) and inserts.
--   p_ratings shape (assumed; see NOTES.md):
--     {"taste","texture","aroma","look","ease",
--      "overall_manual"} (each 1-5 or null)
--   Returns {"record_id": ...}.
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

-- ---------------------------------------------------------------------------
-- set_current_version(p_recipe_id, p_version_id)
--   No idempotency key (design gives it none). Verifies ownership and that
--   the version belongs to the recipe (in addition to the composite FK),
--   then updates current_version_id under the transaction-local flag
--   (v2.4 §5.1). The recipes trigger then bumps revision +1 (REV-03 path
--   for formal-version switching).
--   Returns {"recipe_id": ..., "version_id": ...}.
-- ---------------------------------------------------------------------------
create or replace function public.set_current_version(
  p_recipe_id uuid,
  p_version_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if p_recipe_id is null or p_version_id is null then
    raise exception 'p_recipe_id and p_version_id are required';
  end if;

  if not exists (select 1 from public.recipes r
                  where r.id = p_recipe_id and r.owner_id = v_uid) then
    raise exception 'recipe % does not exist or is not owned by the caller', p_recipe_id;
  end if;
  if not exists (select 1 from public.recipe_versions v
                  where v.id = p_version_id and v.recipe_id = p_recipe_id) then
    raise exception 'version % does not belong to recipe %', p_version_id, p_recipe_id;
  end if;

  perform set_config('app.allow_current_version_change', 'on', true);
  update public.recipes set current_version_id = p_version_id
   where id = p_recipe_id;

  return jsonb_build_object('recipe_id', p_recipe_id, 'version_id', p_version_id);
end;
$func$;

-- ---------------------------------------------------------------------------
-- get_sync_changes(p_cursor, p_upper default null, p_limit default 200)
--   v2.3 §④ 4.5 + v2.4 §2 (input validation) + v2.5 §1 (first-sync rules).
--   Returns {"changes": [...], "next_cursor": ..., "upper_revision": ...,
--            "has_more": ...}.
--   * p_upper NULL = start of a new sync cycle: server fixes the current
--     revision as upper bound R and returns it; p_cursor MUST be 0 then
--     (SYN-18/20). Later pages pass the same R back; it is never re-fixed
--     (SYN-12/19).
--   * Validation (all violations are errors, nothing is returned):
--       1 <= p_limit <= 1000; 0 <= p_cursor <= p_upper;
--       p_upper <= current_revision.
--   * Order: sync_revision, then table_name, then row_key (JSON text).
--   * Upserts carry the full row; deletes come only from sync_deletions and
--     are returned as {"table","op":"delete","sync_revision","row_key"} —
--     sync_deletions rows themselves are never returned as upserts (v2.4 §3.4).
-- ---------------------------------------------------------------------------
create or replace function public.get_sync_changes(
  p_cursor bigint,
  p_upper bigint default null,
  p_limit integer default 200
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $func$
declare
  v_uid         uuid;
  v_current     bigint;
  v_upper       bigint;
  v_changes     jsonb;
  v_next_cursor bigint;
  v_has_more    boolean;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- Input validation (v2.4 §2), before anything is read.
  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception 'p_limit must be between 1 and 1000';
  end if;
  if p_cursor is null or p_cursor < 0 then
    raise exception 'p_cursor must be >= 0';
  end if;

  -- Lazy user_sync_state initialisation, then read the caller's own revision.
  insert into public.user_sync_state (owner_id, current_revision)
  values (v_uid, 0)
  on conflict (owner_id) do nothing;
  select current_revision into v_current
    from public.user_sync_state where owner_id = v_uid;

  if p_upper is null then
    -- New sync cycle (v2.5 §1.1): p_cursor must be 0; server fixes R.
    if p_cursor <> 0 then
      raise exception 'p_cursor must be 0 when p_upper is null (start of a sync cycle)';
    end if;
    v_upper := v_current;
  else
    if p_upper < p_cursor then
      raise exception 'p_upper must be >= p_cursor';
    end if;
    if p_upper > v_current then
      raise exception 'p_upper must be <= current_revision';
    end if;
    v_upper := p_upper;  -- reuse R as given; never re-fixed (v2.5 §1.2).
  end if;

  -- One page (p_limit + 1 rows fetched via row_number so has_more is exact).
  with all_changes as (
    select r.sync_revision, 'recipes'::text as table_name,
           jsonb_build_object('id', r.id) as row_key,
           jsonb_build_object('table', 'recipes', 'op', 'upsert',
                              'sync_revision', r.sync_revision,
                              'row', to_jsonb(r)) as change
      from public.recipes r
     where r.owner_id = v_uid
       and r.sync_revision > p_cursor and r.sync_revision <= v_upper
    union all
    select v.sync_revision, 'recipe_versions'::text,
           jsonb_build_object('id', v.id),
           jsonb_build_object('table', 'recipe_versions', 'op', 'upsert',
                              'sync_revision', v.sync_revision,
                              'row', to_jsonb(v))
      from public.recipe_versions v
     where exists (select 1 from public.recipes r
                    where r.id = v.recipe_id and r.owner_id = v_uid)
       and v.sync_revision > p_cursor and v.sync_revision <= v_upper
    union all
    select i.sync_revision, 'recipe_version_ingredients'::text,
           jsonb_build_object('id', i.id),
           jsonb_build_object('table', 'recipe_version_ingredients', 'op', 'upsert',
                              'sync_revision', i.sync_revision,
                              'row', to_jsonb(i))
      from public.recipe_version_ingredients i
     where exists (select 1
                     from public.recipe_versions v
                     join public.recipes r on r.id = v.recipe_id
                    where v.id = i.version_id and r.owner_id = v_uid)
       and i.sync_revision > p_cursor and i.sync_revision <= v_upper
    union all
    select s.sync_revision, 'recipe_version_steps'::text,
           jsonb_build_object('id', s.id),
           jsonb_build_object('table', 'recipe_version_steps', 'op', 'upsert',
                              'sync_revision', s.sync_revision,
                              'row', to_jsonb(s))
      from public.recipe_version_steps s
     where exists (select 1
                     from public.recipe_versions v
                     join public.recipes r on r.id = v.recipe_id
                    where v.id = s.version_id and r.owner_id = v_uid)
       and s.sync_revision > p_cursor and s.sync_revision <= v_upper
    union all
    select c.sync_revision, 'cooking_records'::text,
           jsonb_build_object('id', c.id),
           jsonb_build_object('table', 'cooking_records', 'op', 'upsert',
                              'sync_revision', c.sync_revision,
                              'row', to_jsonb(c))
      from public.cooking_records c
     where c.owner_id = v_uid
       and c.sync_revision > p_cursor and c.sync_revision <= v_upper
    union all
    select t.sync_revision, 'tags'::text,
           jsonb_build_object('id', t.id),
           jsonb_build_object('table', 'tags', 'op', 'upsert',
                              'sync_revision', t.sync_revision,
                              'row', to_jsonb(t))
      from public.tags t
     where t.owner_id = v_uid
       and t.sync_revision > p_cursor and t.sync_revision <= v_upper
    union all
    select rt.sync_revision, 'recipe_tags'::text,
           jsonb_build_object('recipe_id', rt.recipe_id, 'tag_id', rt.tag_id),
           jsonb_build_object('table', 'recipe_tags', 'op', 'upsert',
                              'sync_revision', rt.sync_revision,
                              'row', to_jsonb(rt))
      from public.recipe_tags rt
     where exists (select 1 from public.recipes r
                    where r.id = rt.recipe_id and r.owner_id = v_uid)
       and rt.sync_revision > p_cursor and rt.sync_revision <= v_upper
    union all
    select rm.sync_revision, 'recipe_methods'::text,
           jsonb_build_object('recipe_id', rm.recipe_id, 'method_code', rm.method_code),
           jsonb_build_object('table', 'recipe_methods', 'op', 'upsert',
                              'sync_revision', rm.sync_revision,
                              'row', to_jsonb(rm))
      from public.recipe_methods rm
     where exists (select 1 from public.recipes r
                    where r.id = rm.recipe_id and r.owner_id = v_uid)
       and rm.sync_revision > p_cursor and rm.sync_revision <= v_upper
    union all
    -- Delete events only (v2.4 §3.4): sync_deletions rows are never upserts.
    select d.sync_revision, d.table_name,
           d.row_key,
           jsonb_build_object('table', d.table_name, 'op', 'delete',
                              'sync_revision', d.sync_revision,
                              'row_key', d.row_key)
      from public.sync_deletions d
     where d.owner_id = v_uid
       and d.sync_revision > p_cursor and d.sync_revision <= v_upper
  ),
  ranked as (
    select c.*,
           row_number() over (order by c.sync_revision, c.table_name, c.row_key::text) as rn,
           count(*) over () as total_count
      from all_changes c
  )
  select coalesce(jsonb_agg(r.change order by r.sync_revision, r.table_name, r.row_key::text)
                    filter (where r.rn <= p_limit), '[]'::jsonb),
         coalesce(max(r.sync_revision) filter (where r.rn <= p_limit), p_cursor),
         coalesce(max(r.total_count) > p_limit, false)
    into v_changes, v_next_cursor, v_has_more
    from ranked r;

  return jsonb_build_object(
    'changes', v_changes,
    'next_cursor', v_next_cursor,
    'upper_revision', v_upper,
    'has_more', v_has_more);
end;
$func$;

-- ============================================================================
-- 15. Function privileges (v2.3 §1.7)
--     EXECUTE revoked from PUBLIC on every function; the five API functions
--     are granted to authenticated only. Internal helpers keep no grant.
-- ============================================================================

revoke all on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb) from public;
revoke all on function public.create_recipe_version(text, uuid, text, jsonb, jsonb) from public;
revoke all on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb) from public;
revoke all on function public.set_current_version(uuid, uuid) from public;
revoke all on function public.get_sync_changes(bigint, bigint, integer) from public;

grant execute on function public.create_recipe(text, jsonb, jsonb, jsonb, jsonb, jsonb) to authenticated;
grant execute on function public.create_recipe_version(text, uuid, text, jsonb, jsonb) to authenticated;
grant execute on function public.create_cooking_record(text, uuid, timestamptz, jsonb, text, jsonb) to authenticated;
grant execute on function public.set_current_version(uuid, uuid) to authenticated;
grant execute on function public.get_sync_changes(bigint, bigint, integer) to authenticated;

-- ============================================================================
-- End of migration 0001_p01_e2.
-- NOT applied to any database by this file. Review NOTES.md, then apply via
-- `supabase db push` (or the Supabase SQL editor) and run the E2 test
-- checklist in NOTES.md (SYN / REV / CON / IDM / DEL / VER / AGG).
-- ============================================================================
