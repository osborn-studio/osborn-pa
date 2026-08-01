# 37 — Multi-Tenant Auth (Supabase Auth) — Master Plan

**Version:** 0.1.0
**Date:** 2026-06-12
**Status:** In progress (Osborn approved 2026-06-12: multi-tenant SaaS + Supabase Auth)
**Owner:** Osborn

---

## 0. The decision

osbornpa.com is migrating from a **single shared-password gate** to a
**multi-tenant SaaS** where every registered user has their own
isolated goals / schedule / knowledge. Auth is **Supabase Auth**
(email + password, email confirmation, password reset, change
email/password in settings).

### Why this is a real migration (not a 1-day swap)

The entire app is currently single-tenant:
- Auth = one shared `SITE_PASSWORD` → `humaner_session=ok` cookie
- 37 API routes authenticate with one shared `INBOX_TOKEN`
- 3 data tables (`goals`, `calendar_events`, `saved_urls`) have **no
  `user_id` column** — all data is global
- Integrations (Telegram bot, Safari/Chrome clippers, cron jobs, iCal
  feeds) all push to the shared workspace via the shared token

Going multi-tenant means: per-user data isolation (user_id + RLS),
rewriting every route to scope by the authenticated user, and migrating
the integrations to per-user tokens — without ever locking Osborn out
of his own existing data.

---

## 1. Phased rollout (link-dependent, in order)

| Phase | Scope | Who applies | Risk |
|---|---|---|---|
| **1. Auth foundation** | Supabase Auth: register / login / logout, settings (change email + password), password reset, middleware swap | Claude (code + tests) | Low — feature branch, not deployed |
| **2. Data model** | `user_id uuid references auth.users` on the 3 tables + RLS policies + backfill existing rows to the owner account | Claude writes SQL, **Osborn applies via Supabase CLI** | Medium — must backfill before RLS turns on |
| **3. API scoping** | Rewrite 37 routes to read the Supabase session and scope queries to `auth.uid()`; map shared `INBOX_TOKEN` → owner account for integrations | Claude (after Phase 2 verified live) | High — touches every route |
| **4. Integration migration** | Per-user tokens for Telegram / clippers / cron / iCal | Claude | High — external surfaces |

**Critical ordering constraint:** Phase 3 cannot ship until Phase 2's
columns exist in the live DB, because the route code references
`user_id`. And nothing deploys to production until the whole chain is
verified, because a half-applied multi-tenancy would lock the owner out
of his own data.

---

## 2. Phase 1 — Auth foundation (THIS deliverable)

### New files

| File | Purpose |
|---|---|
| `apps/web/lib/supabase/client.js` | Browser Supabase client (`createBrowserClient` from `@supabase/ssr`) |
| `apps/web/lib/supabase/server.js` | Server Supabase client (reads/writes auth cookies) |
| `apps/web/lib/supabase/middleware.js` | Session-refresh helper used by `middleware.js` |
| `apps/web/app/register/page.js` | Email + password registration |
| `apps/web/app/auth/callback/route.js` | Email-confirmation + reset-link exchange handler |
| `apps/web/app/auth/reset/page.js` | Request password reset + set new password |
| `apps/web/app/settings/account/page.js` | Change email / change password / sign out |

### Rewritten files

| File | Change |
|---|---|
| `apps/web/app/login/page.js` | Shared-password input → email + password (Supabase `signInWithPassword`) |
| `apps/web/middleware.js` | `humaner_session=ok` check → Supabase session check |
| `apps/web/package.json` | + `@supabase/ssr` |

### Env additions (Vercel + .env.local)

```
NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key>
```

(The browser Supabase Auth client needs `NEXT_PUBLIC_`-prefixed vars.
The existing server-side `SUPABASE_URL` / `SUPABASE_ANON_KEY` stay.)

### Auth flows

**Register:** `/register` → `auth.signUp({email,password})` → Supabase
sends confirmation email → user clicks → `/auth/callback?code=…` →
`exchangeCodeForSession` → redirect `/`.

**Login:** `/login` → `auth.signInWithPassword({email,password})` →
session cookie → redirect `/`.

**Logout:** `auth.signOut()` → redirect `/login`.

**Change email (settings):** `auth.updateUser({email})` → confirmation
sent to the new address.

**Change password (settings):** `auth.updateUser({password})`.

**Password reset:** `/auth/reset` → `auth.resetPasswordForEmail(email,
{redirectTo:/auth/callback?next=/auth/reset})` → email link →
`/auth/reset` with an active recovery session → `auth.updateUser({password})`.

### Middleware contract

- Open without a session: `/login`, `/register`, `/auth/*`, `/api/*`,
  PWA assets (`sw.js`, icons, manifest, avatars, clipper)
- Everything else: require a Supabase user; else redirect `/login`
- Uses `@supabase/ssr` `createServerClient` + `getUser()` (which
  validates the JWT, unlike `getSession()` which trusts the cookie)

### Supabase dashboard config the owner must set (one-time)

1. Authentication → Providers → **Email**: enabled
2. Authentication → URL Configuration → **Site URL** = `https://osbornpa.com`
3. Redirect URLs: add `https://osbornpa.com/auth/callback` and
   `http://localhost:3000/auth/callback`
4. (Optional) customise the confirmation + reset email templates

---

## 3. Phase 2 — Data model (SQL written here, owner applies)

Migration `0011-multi-tenant.sql` (shipped in this PR, applied later):

```sql
-- Add nullable user_id first (so existing rows survive), backfill, then
-- enforce + RLS.
alter table goals            add column if not exists user_id uuid references auth.users(id);
alter table calendar_events  add column if not exists user_id uuid references auth.users(id);
alter table saved_urls       add column if not exists user_id uuid references auth.users(id);

-- Backfill: assign all pre-existing rows to the owner account.
-- :owner_id is filled in by scripts/assign-owner.mjs after the owner
-- registers and we read their auth.users id.
update goals           set user_id = :owner_id where user_id is null;
update calendar_events set user_id = :owner_id where user_id is null;
update saved_urls      set user_id = :owner_id where user_id is null;

-- Now enforce.
alter table goals            alter column user_id set not null;
alter table calendar_events  alter column user_id set not null;
alter table saved_urls       alter column user_id set not null;

-- RLS — each user sees only their own rows.
alter table goals           enable row level security;
alter table calendar_events enable row level security;
alter table saved_urls      enable row level security;

create policy "own goals"     on goals           for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own events"    on calendar_events for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own knowledge" on saved_urls      for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
```

**Runbook is in §5.** The backfill must run while `user_id` is still
nullable and before RLS is enabled, otherwise the owner's 173 knowledge
articles + goals + schedule become orphaned/invisible.

---

## 4. Phase 3 + 4 (later, after Phase 2 verified live)

- Phase 3: each route reads the Supabase session server-side, derives
  `user_id`, and scopes its queries. Service-role operations (cron,
  webhooks) carry an explicit `user_id`. The shared `INBOX_TOKEN` is
  mapped to the owner account during a transition window.
- Phase 4: issue per-user inbox tokens; migrate Telegram bot, clippers,
  cron, iCal feeds to carry them.

These are scoped in follow-up PRs once Phase 2 is confirmed applied.

---

## 5. Owner runbook (Phase 2, run after Phase 1 deploys to a preview)

```bash
# 1. Register your account on the preview deploy (or localhost) so an
#    auth.users row exists for you. Note the email you use.

# 2. Get your user id from Supabase (SQL editor or CLI):
#    select id, email from auth.users where email = 'you@example.com';

# 3. Apply the migration with your id substituted:
#    psql "$SUPABASE_DB_URL" \
#      -v owner_id="'<your-uuid>'" \
#      -f apps/web/scripts/migrations/0011-multi-tenant.sql

# 4. Verify backfill — every row should now have your user_id:
#    select count(*) from saved_urls where user_id is null;   -- expect 0
#    select count(*) from goals where user_id is null;         -- expect 0
#    select count(*) from calendar_events where user_id is null; -- expect 0
```

---

## 6. Rollback

- Phase 1: feature branch never deployed → nothing to roll back. If
  deployed, revert the middleware change to restore the shared-password
  gate.
- Phase 2: `alter table … drop column user_id` + drop policies. Data is
  untouched (user_id is additive).

---

## 7. Test plan (Phase 1)

Structural + behavioural tests (vitest, no live network):
- Supabase client factories read the `NEXT_PUBLIC_` env vars
- middleware redirects unauthenticated non-API/non-auth routes to `/login`
- middleware lets `/login`, `/register`, `/auth/*`, `/api/*` through
- register/login pages call the right Supabase Auth methods
- settings account page wires `updateUser({email})` + `updateUser({password})`
- reset flow wires `resetPasswordForEmail` + `updateUser({password})`

---

## 8. EXECUTION LOG — 2026-06-12 (all done autonomously, owner-authorized)

Phase 1 **deployed to production** + Phase 2 **applied (RLS-deferred variant)**:

1. ✅ Vercel env: `NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_ANON_KEY` added (prod/preview/dev)
2. ✅ Root-caused the long-standing "Invalid API key" mystery: the key stored
   in `.env.local` + Vercel had **2 trailing spaces** (copy-paste artifact).
   Browser/undici fetch trims header whitespace (so prod worked); curl does
   not (so local probes failed since 2026-05-17). Clean 46-char key fixed
   everywhere.
3. ✅ Owner account created via Auth REST: `osbornhello@gmail.com`
   (`9f250d89-20be-47bc-9e69-2d8e64ee88e9`), email confirmed via SQL.
4. ✅ Migration applied via Dashboard SQL editor — MODIFIED from §3:
   user_id added + backfilled (goals 320/320, calendar_events 238/238,
   saved_urls 213/213) + NOT NULL + **DEFAULT owner-uuid** (transition
   crutch so token-based inserts keep working) + indexes.
   **RLS deliberately NOT enabled** — flips together with Phase 3 API
   scoping, else the 37 anon-key server routes would all return empty.
5. ✅ Auth dashboard: Site URL `https://osbornpa.com`; redirect URLs
   `https://osbornpa.com/auth/callback` + `http://localhost:3000/auth/callback`;
   **public signups DISABLED** (temporary — anyone who registered today
   would see the shared-token data; re-enable when Phase 3/4 isolation
   lands); Confirm email ON.
6. ✅ PR #25 merged; deployed to osbornpa.com; end-to-end verified in browser:
   redirect → email/password login → workbench with all data →    /settings/account (change email / change password / sign out).

### Updated phase status

| Phase | Status |
|---|---|
| 1. Auth foundation | ✅ LIVE |
| 2. Data model | ✅ applied (user_id + backfill + default; RLS pending) |
| 3. API scoping + RLS flip | ⏳ next |
| 4. Per-user integrations + re-enable signups | ⏳ after 3 |

---

## 9. Phase 3 — API scoping foundation (shipped 2026-06-12, flag-dark)

Phase 3 is "high risk — touches every route", so it ships in two moves:
the **machinery now** (dark, behaviour-identical), the **read-filter +
RLS flip later** (coordinated, owner watching).

### What shipped in this PR (the rails)

| File | Role |
|---|---|
| `app/api/lib/auth/resolve-user.js` (NEW) | `resolveUserId(request)` → maps **session → INBOX_TOKEN → CRON_SECRET → null**; token/cron callers map to `OWNER_USER_ID`. `resolveUserIdOrOwner` never returns null (single-tenant transition). `buildScope({userId})` → `{ userId, scopeReads }`. |
| `app/api/lib/services/canonical-goals.js` | `listGoals/createGoal/updateGoal` now take an optional `scope`. Writes **stamp `user_id`**; reads/updates add `.eq('user_id')` **only when `scopeReads`**. |
| `app/api/notion-goals/route.js` + `app/api/life/goals/route.js` | Resolve the user, pass `buildScope(...)` into the canonical calls. |

### The two flags

- `OWNER_USER_ID` (set in Vercel: prod/preview/dev) — the owner's
  `auth.users` id. Token/cron callers resolve to it.
- `MULTI_TENANT_READS` (**unset = off**) — master switch for the
  `.eq('user_id')` read filter. While off:
  - writes stamp `user_id` (harmless — the column already defaults to
    the owner, so an explicit owner id is identical),
  - reads stay **global** (today's behaviour — zero risk of empty-data
    lockout),
  - the session lookup is **skipped** (no extra Supabase auth
    round-trip per request).

So with one user + flag off, production behaviour is byte-identical;
the build just now carries the rails.

### Why session lookup is flag-gated

`getServerSupabase().auth.getUser()` revalidates the JWT against
Supabase — an extra round-trip. Doing it on every API call while
multi-tenancy is dark buys nothing (single tenant resolves to owner
regardless), so `resolveUserId` only consults the session when
`MULTI_TENANT_READS=on`.

### Remaining for full Phase 3 (next PRs)

1. Apply the same `buildScope` wiring to **schedule** + **knowledge**
   routes (and the remaining ~30 routes), following the goals template.
2. Backfill-verify, then **enable RLS + `MULTI_TENANT_READS=on` together**
   in one coordinated flip (owner watching), so no route is left
   serving global data once RLS turns on.
3. Phase 4: per-user inbox tokens; migrate Telegram bot / clippers /
   cron off the shared token; re-enable public signups.

### Tests

- `__tests__/resolve-user.test.js` — 18 cases (token/cron/session/none,
  owner fallback, flag gating, env helpers).
- `__tests__/canonical-goals-scope.test.js` — 6 cases (stamp on write,
  filter only when scoped, no-scope = today).
- Full suite: **765 / 765** (was 741). Local `next build` green.
