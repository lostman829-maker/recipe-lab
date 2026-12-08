# E2 Behavioural Test Results — 0002 review fixes + NOTES checklist

Run: 2026-12-08, against the Tokyo project `wpwezlcdspmowfznlyvf`
(ap-northeast-1), after applying `0002_e2_review_fixes.sql`.

Method: the real Data API (PostgREST / RPC / Auth token grant) with two
dedicated test users created for this run only:

- A: `recipe-lab-e2-test-a@example.com` (`327ccc6f-b09c-45e5-8b29-afd31375fe28`)
- B: `recipe-lab-e2-test-b@example.com` (`cab8f7d9-fe7c-4df9-8716-d75af8f0776a`)

All data created during the run belongs to these two users. The users
and their data are **still present** in the project; whether to delete
them is left for the project owner to decide (deleting the auth users
requires first removing their business rows, as `recipes.owner_id` has
no ON DELETE CASCADE).

Test scripts: `supabase/tests/e2_api_tests.py` (main suite) plus
`e2_api_tests_part2.py` / `part4.py` / `part5.py` (resume runs — the
sandbox network path repeatedly truncated larger responses, so the
suite was finished in stages; the transport was switched from urllib
to curl, after which the runs were stable).

## Summary

| Group | Items | 成功 | 失敗 | 未実施 |
|---|---|---|---|---|
| SYN (sync) | 20 | 20 | 0 | 0 |
| REV (revision) | 6 | 6 | 0 | 0 |
| CON (constraints) | 9 | 9 | 0 | 0 |
| IDM (idempotency) | 10 | 10 | 0 | 0 |
| DEL (deletion) | 7 | 6 | 0 | 1 |
| VER (versions) | 11 | 11 | 0 | 0 |
| AGG (aggregates) | 1 | 1 | 0 | 0 |
| **Checklist total** | **64** | **63** | **0** | **1** |
| Review-fix extras (FIX-*, C, X-*, SNAP-IMM, …) | 21 | 21 | 0 | 0 |

## Checklist results (NOTES §2)

### SYN — all 成功
- SYN-01: full fetch returns every row of every table, boundaries included.
- SYN-02: logical delete propagates as an upsert carrying `deleted_at`.
- SYN-03: fetching the same range twice returns identical change sets.
- SYN-04: sync is keyed only on server-issued `sync_revision`; the API
  takes no client timestamp, so client clock skew cannot cause gaps
  (confirmed by the API shape and by all other SYN items passing).
- SYN-05 / SYN-10: paging with a fixed upper bound can be stopped and
  resumed with no gaps and no duplicates (server side; client-side
  cursor persistence is E3 scope).
- SYN-06 / SYN-08 / SYN-12 / SYN-19: the upper bound R fixed on page 1
  is honoured on every later page; an update made mid-paging is not
  mixed into the cycle and is delivered by the next cycle (SYN-06b).
  Note: the first attempt at this scenario appeared to fail because the
  updated row had itself been inside page 1 — its `sync_revision` moved
  past R, so the after-the-fact single-shot fetch no longer contained
  it. A debug run isolated this as the designed behaviour (the row is
  delivered next cycle), and the re-test with the update aimed at a
  not-yet-fetched row passed cleanly.
- SYN-07: numbering order = commit order, verified with two overlapping
  writes issued through the Management API (the first write was held
  open with `pg_sleep` while the second was issued 1.5 s later): the
  write that committed later received the higher `sync_revision`
  (first=115, second=116), and sync returns rows in revision order.
  Because the numbering trigger takes the per-user `user_sync_state`
  row lock until commit, a concurrent write can never overtake an
  earlier-started transaction that commits after it.
- SYN-09: method re-link (delete + insert) propagates as a delete event
  plus an upsert.
- SYN-11: composite-key delete removes exactly the addressed row
  (row_key), a same-named row on another recipe is untouched.
- SYN-13: another user's sync contains only their own data.
- SYN-14: a delete event remains retrievable from an old cursor after
  many subsequent writes (retention is indefinite by design).
- SYN-15 / 16 / 17 / 18 / 20: input validation — `p_upper >
  current_revision`, `p_cursor < 0`, `p_cursor > p_upper`, `p_limit`
  0 / 1001, and `p_upper IS NULL` with `p_cursor ≠ 0` are all errors;
  a first sync with `p_upper IS NULL` fixes and returns the server's
  `current_revision` as `upper_revision`.

### REV — all 成功
- REV-01: title change bumps `revision` by exactly 1.
- REV-02: a client-sent `revision = 999` is ignored; result is OLD + 1.
- REV-03: new version bumps parent +1 and leaves `current_version_id`
  unchanged.
- REV-04: method add and remove each bump the parent by exactly 1.
- REV-05: tag link bumps the parent by exactly 1.
- REV-06: editing a cooking record bumps only the record, not the parent.

### CON — all 成功
- CON-01 / 02: ingredient A/B-form CHECK rejects amount-only and
  amount+unit+amount_text combinations.
- CON-03: B-form (amount_text only) is accepted.
- CON-04: amount 0, negative and > 100000 are all rejected.
- CON-05 / 08: whitespace-only title / ingredient name / step body are
  rejected, including tab/newline/full-width-space-only titles (`\S`).
- CON-06: direct INSERT into `recipes` is rejected by RLS (403).
- CON-07: `create_recipe` with kind `'part'` raises and creates nothing.
- CON-09: all 12 length-limit sub-cases (title 101, memo 2001, note 501,
  ingredient name 101, unit 21, amount_text 101, group_name 51, step
  body 2001, heat 51, tag name 31, record memo 5001, display_name 51)
  are rejected by their CHECKs.

### IDM — all 成功
- IDM-01 / 02 / 03: same-key resends of the three create functions
  return the stored result and create no duplicates.
- IDM-04: a different key with identical content creates separate data.
- IDM-05: same key + different content is an error.
- IDM-06: the same key used on a different function is an error.
- IDM-07: two concurrent same-key calls create exactly one recipe and
  both callers receive the same result.
- IDM-08: a mid-creation failure rolls the key claim back too; the same
  key can then be used to create successfully.
- IDM-09: numeric notation differences only (`1` vs `1.0`) are treated
  as the same request (canonicalize_jsonb) and return the stored result.
- IDM-10: numerically different content (100 vs 200) under the same key
  is an error.

### DEL — 6 成功 / 1 未実施
- DEL-01: logically deleting a recipe keeps its cooking records.
- DEL-02: restore brings the recipe back with version history intact.
- DEL-03: physical delete of a referenced version / its ingredients is
  impossible through the API (no DELETE policy / FK RESTRICT).
- DEL-04 (v2.3 behaviour): logically deleting a tag keeps the
  `recipe_tags` rows; restoring the tag makes the links visible again.
- DEL-05: removing one cooking method produces exactly one
  `sync_deletions` event, numbered exactly once.
- DEL-06: unlinking a tag produces exactly one delete event and bumps
  the parent revision by 1.
- DEL-07: **未実施** — forcing the deletion-event recording itself to
  fail cannot be reproduced through the API: the owner resolution reads
  the parent recipe, and FK constraints make an owner-less
  `recipe_methods` / `recipe_tags` row impossible to create. A
  SQL-level forced test (e.g. with replica-role tricks) remains a
  follow-up item.

### VER — all 成功
- VER-01: creation makes v1 and points the formal version at it.
- VER-02: creating v2 leaves v1's content untouched.
- VER-03: metadata-only edits create no new version.
- VER-04: direct UPDATE of a version row has no effect.
- VER-05: `set_current_version` switches the formal version (v2, then
  back to v1).
- VER-06: pointing a recipe at another recipe's version is rejected.
- VER-07: version numbers are 1, 2, 3, 4 with no duplicates.
- VER-08: concurrent version creation never duplicates `version_no`.
- VER-09: invalid ingredient data fails the whole transaction; no
  version row (and no idempotency-key row) remains.
- VER-10: direct UPDATE of `current_version_id` is rejected by the
  trigger; the RPC path works.
- VER-11: direct UPDATE of `kind` is rejected by the trigger.

### AGG — 成功
- AGG-01: a logically deleted cooking record is excluded by the
  `deleted_at IS NULL` filter used for aggregates (application-side
  rule, NOTES §1.H).

## Review-fix verifications (0002)

- FIX-A1: direct change of `cooking_records.id` is rejected by the
  trigger (`cooking_records.id cannot be changed`).
- FIX-A2: direct change of `tags.id` is rejected by the trigger
  (`tags.id cannot be changed`).
- FIX-B: index `idx_tags_owner_sync (owner_id, sync_revision, id)`
  exists (verified in `pg_indexes`).
- FIX-C1 / C2: empty `p_ingredients` / `p_steps` arrays are errors in
  both `create_recipe` and `create_recipe_version`.
- FIX-D (valid): a well-formed `p_actuals` is stored as given; the
  snapshot and the auto/effective overall ratings are computed
  correctly (auto 4.00, effective 4 for ratings 5/4/–/3/4).
- FIX-D1: malformed `p_actuals` values are all rejected on the DB
  side: `temperature_c` as string, `schema_version` as string,
  `duration_sec` negative, `notes` as number, and a non-object array.
- FIX-E1: missing `sort_order` is numbered from 1 (ingredients and
  steps both received [1, 2]).
- FIX-E2: an explicit `sort_order = 0` is an error (1-based rule).
- FIX-E3: `p_recipe.note` is stored as the v1 change memo.
- C (confirmed formula): a recipe created with 2 methods and 1 tag has
  `revision = 5` = 1 + 2 + 1 + 1, exactly as confirmed in the review.
- SNAP-IMM: direct changes to a record's `snapshot` and `cooked_at`
  are rejected by the trigger.

## Cross-user / unauthenticated checks (review重点)

- X-01: user B cannot read A's recipe (empty result).
- X-02: B cannot create a cooking record for A's version.
- X-03: B cannot change A's formal version.
- X-04: B's UPDATE on A's recipe affects 0 rows; content unchanged.
- X-05: B cannot pass A's tag id to `create_recipe` (ownership check).
- X-06: B cannot read A's cooking records.
- X-07: unauthenticated (anon key only) requests receive no recipe data.
