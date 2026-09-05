# Spec: OSBORN PA Account System

Status: Implemented; production migration and provider enablement pending owner approval
Date: 2026-09-04
Branch: `codex/account-system`
Reference: Stock Monitor `origin/main` at `c8a58aafa891260cf0284d55a57ccd5828676990`

## Objective

Turn OSBORN PA's existing Supabase authentication foundation into a complete,
independent account system. A user must be able to create and recover an
account, sign in, manage account details and optional OAuth identities, and
reach only their own PA data.

The implementation reuses the proven Stock Monitor account patterns without
sharing its Supabase project, users, product-specific watchlists, analytics,
or billing code. PA Cloud remains the canonical data authority; account
identity is the boundary used by PA Cloud RLS and server-side authorization.

### Existing foundation to preserve

- Supabase SSR browser/server clients and `getUser()` session validation.
- Email/password login, registration, confirmation callback, password reset,
  account settings, and the Next.js 16 `proxy.js` request gate.
- `user_id` ownership and RLS on goals, calendar, knowledge, app state, tasks,
  links, review data, workspaces, API tokens, channel identities, and audit log.
- Token/cron integration callers that deliberately resolve to the owner account.
- The `SIGNUPS_ENABLED` application-level registration guard.

### Account-system gaps this change closes

- Add a one-to-one `profiles` record for every Supabase user.
- Add configurable Google, GitHub, and Apple OAuth sign-in.
- Add identity linking and unlinking in account settings.
- Add confirmation-email resend with a client cooldown.
- Normalize authentication errors into stable, translated user messages.
- Redirect signed-in users away from login/register pages.
- Remove the unused legacy shared-password `/api/auth` endpoint.
- Add regression tests for the account contract and migration safety.

## Tech Stack

- Next.js `16.2.11`, React `19.2.7`, JavaScript/JSX.
- Supabase Auth and Postgres RLS through `@supabase/ssr` `^0.12.0` and
  `@supabase/supabase-js` `^2.100.1`.
- `next-intl` `4.13.2` for Chinese and English account copy.
- Vitest `4.1.0` for unit and structural integration tests.
- SQL migrations under `supabase/migrations/`, applied separately to the
  OSBORN PA Supabase project.

No new runtime dependency is required.

## Commands

```bash
# Development
npm run dev --workspace human-calendar

# Focused account tests
npm test --workspace human-calendar -- --run __tests__/account-system.test.js
npm test --workspace human-calendar -- --run __tests__/multi-tenant-auth.test.js __tests__/phase0-hardening.test.js

# Full web regression and production build
npm run test:web
npm run build --workspace human-calendar

# Repository verification and dependency audit
npm run verify:workspace
npm run audit:prod

# Database migration, only after owner reviews the generated SQL
supabase db push
```

## Project Structure

```text
apps/web/app/login/page.js                 Login and OAuth entry
apps/web/app/register/page.js              Registration and OAuth entry
apps/web/app/auth/callback/route.js         OAuth/email code exchange
apps/web/app/auth/reset/page.js             Password recovery flow
apps/web/app/settings/account/page.js       Profile and identity management
apps/web/app/auth-ui.js                     Shared account-page presentation
apps/web/lib/auth/                          Pure provider/error/cooldown logic
apps/web/lib/supabase/                      Browser, server, and proxy clients
apps/web/messages/{zh-CN,en}.json           Account copy and stable errors
apps/web/__tests__/account-system.test.js   Account contract regressions
supabase/migrations/                        Additive profile migration + RLS
docs/osborn-pa-cloud/                       Deployment and operator runbook
```

## Code Style

Keep security decisions in pure, testable helpers and keep UI handlers thin:

```js
export function configuredOAuthProviders(value) {
  if (!value) return [];
  return [...new Set(value.split(',').map((item) => item.trim().toLowerCase()))]
    .filter((provider) => ['google', 'github', 'apple'].includes(provider));
}
```

- Existing JavaScript/JSX style; do not convert adjacent files to TypeScript.
- Validate and normalize at the boundary before calling Supabase.
- Display translated stable error categories, never raw provider internals.
- Keep migrations additive, transactional where possible, and idempotent.
- Use `getUser()` for authorization decisions; never trust `getSession()`.

## Testing Strategy

1. RED: add pure-unit tests for provider allowlisting, error normalization,
   email cooldown, and safe post-auth redirect paths.
2. GREEN: add the helpers and wire login/register/callback/settings to them.
3. Add structural integration tests proving the pages call the intended
   Supabase Auth methods, hide unconfigured providers, and no longer expose
   the legacy shared-password route.
4. Add migration assertions for `profiles`, self-only RLS, protected columns,
   signup trigger behavior, and existing-user backfill.
5. Run existing multi-tenant and Phase 0 suites, then the full web suite and
   production build.
6. Runtime acceptance in a configured local or preview environment: register,
   confirm, login, reset, OAuth callback, link/unlink, logout, and two-user RLS.

No test may print credentials, cookies, access tokens, or service-role keys.

## Boundaries

### Always

- Use the OSBORN PA Supabase project and its own `auth.users` population.
- Keep `SIGNUPS_ENABLED` default-off and retain the Supabase dashboard signup
  switch as a second independent control.
- Preserve all existing user scoping, owner integration fallbacks, and RLS.
- Use `auth.getUser()` on protected server boundaries.
- Keep OAuth buttons hidden unless explicitly enabled through
  `NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS`.
- Prevent unlinking the user's final sign-in identity.
- Keep `plan` and `role` server-controlled; a user may not self-upgrade or
  grant themselves admin access through the profile update policy.

### Ask first

- Applying the profile migration to the production Supabase database.
- Turning `SIGNUPS_ENABLED=true` in production.
- Enabling an OAuth provider or changing redirect URLs in Supabase.
- Adding billing, organizations, invitations, admin impersonation, or account
  deletion/data export.

### Never

- Share Stock Monitor's Supabase project, users, OAuth secrets, or service key.
- Store auth tokens in localStorage or return them from application APIs.
- Log passwords, reset links, access/refresh tokens, or full auth errors.
- Replace scoped access with service-role access in browser-facing routes.
- Reintroduce the `SITE_PASSWORD`/`humaner_session` shared gate.
- Auto-enable public registration as part of a code deploy.

## Data Model

Add `public.profiles` as a one-to-one extension of `auth.users`:

| Column | Rule |
|---|---|
| `id uuid` | Primary key, FK to `auth.users(id)`, cascade on delete |
| `email text` | Server/trigger-maintained account email snapshot |
| `display_name text` | User-editable display label |
| `locale text` | User-editable, constrained to supported locales |
| `timezone text` | User-editable IANA timezone string |
| `plan text` | Server-controlled, default `free` |
| `role text` | Server-controlled, default `user` |
| `usage jsonb` | Server-controlled reserved counters |
| `created_at`, `updated_at` | Server timestamps |

RLS grants the current user `select` on their row. User updates are exposed
through an allowlisted RPC or server route so `plan`, `role`, and `usage`
cannot be changed by a direct Supabase client update. A security-definer
signup trigger inserts the profile, and the migration backfills existing users.

## Auth Flows

### Email registration

`/register` validates email and password, checks `SIGNUPS_ENABLED` through the
existing proxy guard, calls `signUp`, and shows a confirmation state. Resend is
rate-aware and has a 60-second client cooldown. The code never claims that an
email exists or does not exist beyond Supabase's safe response.

### Login

`/login` supports email/password plus explicitly configured OAuth providers.
On success it accepts only a same-origin relative `next` path and otherwise
falls back to `/`. Signed-in users visiting `/login` or `/register` go to the
resolved application destination.

### Password recovery

The existing two-stage `/auth/reset` flow remains. Recovery messages are
generic, reset links return through `/auth/callback`, and invalid/expired links
return a stable translated error without provider details.

### Account settings

The page shows the authenticated email and editable profile fields, allows
email/password updates, exposes only configured identity providers, blocks
unlinking the final identity, and signs out through Supabase cookie cleanup.

## Deployment Configuration

Required existing secrets remain unchanged:

```text
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
```

New non-secret configuration:

```text
SIGNUPS_ENABLED=false
NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS=google,github
```

OAuth client secrets live only in the OSBORN PA Supabase provider settings.
Supabase redirect allowlists must include the production, preview, and local
`/auth/callback` and `/auth/reset` URLs before a provider is enabled.

## Success Criteria

- Email registration, confirmation, login, logout, and password recovery work.
- Configured OAuth providers work; unconfigured providers are not rendered.
- Every new/existing Supabase user has exactly one self-readable profile row.
- Direct clients cannot change `plan`, `role`, or `usage`.
- Users cannot link unsupported providers or unlink their last identity.
- Signed-out users are redirected from protected UI routes to `/login`.
- Signed-in users are redirected away from `/login` and `/register`.
- Post-auth redirects cannot leave the current origin.
- The legacy `/api/auth` shared-password route is removed and no code references
  `SITE_PASSWORD` or `humaner_session` for browser authentication.
- Existing owner token/cron integrations and all RLS-scoped product data keep
  their current behavior.
- Focused tests, full web tests, production build, workspace verification, and
  production dependency audit pass.
- Public signup remains disabled until the owner explicitly enables both the
  code-level flag and the Supabase project setting.

## Open Questions

1. Launch providers: start with email/password only, or configure Google and
   GitHub for the first public release? The code can support all three while
   hiding providers that are not enabled.
2. Launch posture: keep the account system invite/owner-only after deploy, or
   open public signup once the migration and two-user RLS acceptance test pass?
3. Profile scope: include only display name/locale/timezone now, or also add an
   avatar upload? Recommendation: defer avatar storage to a separate slice.

## Implementation Plan

1. Establish pure account rules first: provider allowlisting, stable error
   categories, resend cooldown, and same-origin redirect normalization.
2. Wire those rules into the existing login and registration pages, preserving
   the current visual language and signup guard.
3. Harden the callback and request gate so authenticated users do not see auth
   screens and callback redirects remain local.
4. Add the profile table, self-read RLS, server-controlled fields, safe profile
   update RPC, signup/email-sync triggers, and existing-user backfill.
5. Extend account settings with profile editing and OAuth identity management.
6. Remove the legacy shared-password route and document deploy-time controls.
7. Run focused tests after every slice, followed by full web, build, workspace,
   dependency-audit, and browser-flow verification.

Risk order: redirect validation and profile write permissions ship before UI
convenience because they define the security boundary. Production database
application and provider enablement remain separate owner-controlled steps.

## Tasks

- [x] Task 1: Add and test pure account helpers.
  - Acceptance: provider, error, cooldown, and redirect edge cases pass.
  - Verify: `npm test --workspace human-calendar -- --run __tests__/account-system.test.js`
  - Files: `apps/web/__tests__/account-system.test.js`, `apps/web/lib/auth/*.js`
- [x] Task 2: Add OAuth and confirmation resend to login/register.
  - Acceptance: only configured providers render; email flows use stable errors
    and cooldown; existing password flow remains intact.
  - Verify: focused account and multi-tenant auth tests.
  - Files: login/register pages, shared auth form, translation files.
- [x] Task 3: Harden callback and proxy redirects.
  - Acceptance: callback accepts local relative destinations only; authenticated
    users leave login/register; signup default remains off.
  - Verify: focused account and Phase 0 hardening tests.
  - Files: callback route, middleware, redirect helper, tests.
- [x] Task 4: Add the profile migration.
  - Acceptance: signup and backfill create one profile; self-read works; direct
    client writes cannot change server-controlled entitlement fields.
  - Verify: migration contract tests and `git diff --check`.
  - Files: one migration and account-system test.
- [x] Task 5: Extend account settings.
  - Acceptance: display name/locale/timezone save safely; configured identities
    can link/unlink; final identity cannot be removed.
  - Verify: focused account tests and production build.
  - Files: account settings page, translations, account-system test.
- [x] Task 6: Retire the shared-password endpoint and document operations.
  - Acceptance: `/api/auth` is absent; account deployment variables, migration,
    OAuth redirect setup, and safe launch sequence are documented.
  - Verify: repository search plus focused and full regression suites.
  - Files: legacy route removal, runbook, account-system test.
