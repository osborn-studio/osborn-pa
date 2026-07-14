# 39 — Multi-Tenant Flip Runbook (RLS + MULTI_TENANT_READS)

Companion to `apps/web/scripts/migrations/0013-multi-tenant-flip.sql` and
refactor blueprint v2 PR4.

## What this flip does

Turns on the two switches that were kept separate during the multi-tenant
staging period so a bug in either side would not lock owner out of prod:

1. **DB side — RLS.** `0013-multi-tenant-flip.sql` enables row-level
   security on `goals`, `calendar_events`, `saved_urls`, `app_state` and
   asserts owning policies exist.
2. **App side — `MULTI_TENANT_READS`.** Setting the env var to `on` in
   Vercel makes every scoped repository/service append `.eq('user_id', …)`
   on reads (writes have always been scoped).

Both must be on together. Either alone is unsafe:

| RLS | READS flag | Effect |
|-----|------------|--------|
| off | off | current prod — owner sees everything, no isolation |
| off | on  | app filters, DB does not — safe but hides bugs |
| on  | off | DB rejects unscoped reads → routes that skipped session lookup return `[]` |
| on  | on  | intended end state |

## Pre-flip checklist

- [ ] All 37 canonical routes scoped (`grep -rn 'applyReadScope\|scopeReads' apps/web/app/api` matches every route that reads user data).
- [ ] `npm run ci:all` green on the branch that will be deployed.
- [ ] Fresh Supabase JSON backup on the SSD (see `ops/bin/osborn-db-export.sh`, cron already runs it daily).
- [ ] Rollback SQL staged: `apps/web/scripts/migrations/0013-multi-tenant-flip.rollback.sql`.
- [ ] `MULTI_TENANT_READS=off` currently set on Vercel prod (baseline).

## Flip sequence

Do these in order in a single 15-minute window; each step is independently reversible.

1. **Deploy the app with `MULTI_TENANT_READS=on`.**
   - Vercel → Project `tidecalendar-web` → Environment Variables → set `MULTI_TENANT_READS=on` for Production.
   - Redeploy prod: `vercel --prod` from `apps/web`.
   - Smoke: log in as owner, check goals/schedule/knowledge/矩阵 all render.
   - At this stage the DB still permits everything; app-side filtering is enforcing isolation.

2. **Apply the RLS migration.**

   ```sh
   psql "$SUPABASE_DB_URL" \
     -f apps/web/scripts/migrations/0013-multi-tenant-flip.sql
   ```

   Verify:

   ```sql
   select relname, relrowsecurity
     from pg_class
    where relname in ('goals','calendar_events','saved_urls','app_state');
   -- expect relrowsecurity = t for all four
   ```

3. **Smoke test with a fresh account.**
   - Register a new test user on `osbornpa.com/register`.
   - Confirm goals / schedule / knowledge / 要事矩阵 all render empty.
   - Create one goal, one event, one saved URL.
   - Log back in as owner, confirm the owner still sees only the owner's rows and does not see the test user's rows.

## Rollback

Any of these three steps individually restores owner-full-access:

- **Fastest — app-side only** (recovers within one deploy):
  Vercel env `MULTI_TENANT_READS=off`, redeploy prod.
  Data still protected by RLS on the DB side, but owner sees only owner rows (i.e. the intended end state minus the app filter — safe).

- **Full DB rollback** (if RLS is what broke):

  ```sh
  psql "$SUPABASE_DB_URL" \
    -f apps/web/scripts/migrations/0013-multi-tenant-flip.rollback.sql
  ```

  Then set `MULTI_TENANT_READS=off` in Vercel and redeploy. Back to pre-flip state.

- **Kill the test user** (if 3 above created data you do not want):

  ```sql
  -- NOTE (verified 2026-07-03): goals_user_id_fkey has NO on delete cascade,
  -- so delete the user's rows first or auth.users delete fails with 23503.
  delete from goals           where user_id = '<test-user-id>';
  delete from calendar_events where user_id = '<test-user-id>';
  delete from saved_urls      where user_id = '<test-user-id>';
  delete from app_state       where user_id = '<test-user-id>';
  delete from auth.users      where id      = '<test-user-id>';
  ```

  This same gap affects the future GDPR account-deletion flow (blueprint
  §14) — either add `on delete cascade` to the 0011-era fkeys or ship an
  explicit cleanup routine before opening signups.

## What is *not* covered by this flip

- `articles_queue` — still has no `user_id` column; PR5 adds it.
- `user_settings`, `api_tokens`, `channel_identities`, `audit_log` — PR5 creates these tables with RLS from birth.
- Registration guard — the `/register` page is still gated by `SIGNUPS_ENABLED=off` from Phase 0. RLS is defense-in-depth; keep signups off until PR6 (billing).

## Log

_(append here after each flip attempt)_

- 2026-07-03 — migration + runbook authored, not yet applied to prod.
- 2026-07-03 19:00–19:30 PDT — **flip executed and verified.** Deviations
  from the sequence above, all now reflected in the repo:
  1. **Pre-req discovered:** the runtime queried Supabase through a bare
     anon client (no user JWT), so RLS-on would have nulled `auth.uid()`
     for every server-side query — bot/cron/clipper included. PR #36
     shipped first: `getSupabase()` prefers `SUPABASE_SERVICE_ROLE_KEY`;
     isolation stays app-side via `{ userId, scopeReads }`, RLS is
     defense-in-depth. PowerSync unaffected (BYPASSRLS, 0010).
  2. **0014 split:** column/backfill/index applied *before* the deploy
     (old code kept working via owner default); RLS+policy applied after.
  3. **Channel:** migrations executed via `supabase db push`
     (`supabase/migrations/`, ledger baselined at 202606270001) — the
     CLI authenticates through the Management API, no `SUPABASE_DB_URL`
     needed. 0013/0014/0015/0016 all applied.
  4. Env: `SUPABASE_SERVICE_ROLE_KEY` + `MULTI_TENANT_READS=on` set in
     Vercel prod; deployed from main (b94430d).
  5. **Verification:** fresh backup 19:06 (849 rows); anon PostgREST
     reads return `[]` on all 9 tables; owner API smoke green
     (knowledge-stats 215, life/goals, life/calendar, calendar.ics);
     fresh test account saw 0 rows, own insert 201, cross-tenant insert
     rejected 42501, owner API unaffected; test user deleted (needed
     manual row cleanup first — see rollback note above).
