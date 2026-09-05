# 41 — Account System Runbook

**Date:** 2026-09-04

**Status:** Code-ready; production database and provider changes require owner approval

**Scope:** OSBORN PA's independent Supabase account system

## Safety boundary

OSBORN PA uses its own Supabase project and user population. Do not copy Stock
Monitor keys, users, OAuth secrets, or billing data. Keep public signup disabled
until the profile migration and a two-user RLS acceptance test have both passed.

The safe launch order is:

1. Deploy and test in a preview environment with signup disabled.
2. Apply and verify the profile migration.
3. Verify email/password, recovery, logout, and cross-user isolation.
4. Configure OAuth redirect URLs and provider secrets in OSBORN PA Supabase.
5. Enable only the tested OAuth providers in application configuration.
6. Open signup only after a separate owner decision.

Do not combine the database migration, provider enablement, and public-signup
switch into one unobserved production change.

## Application configuration

Required browser-safe Supabase values:

```text
NEXT_PUBLIC_SUPABASE_URL=https://<osborn-pa-project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<osborn-pa-anon-key>
```

Required server-side values remain unchanged:

```text
SUPABASE_URL=https://<osborn-pa-project>.supabase.co
SUPABASE_ANON_KEY=<osborn-pa-anon-key>
SUPABASE_SERVICE_ROLE_KEY=<server-only-key>
```

Safe launch defaults:

```text
SIGNUPS_ENABLED=false
NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS=
```

`NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS` accepts a comma-separated subset of
`google,github,apple`. An empty value hides OAuth controls. Provider client
secrets belong only in Supabase Auth provider settings, never in the app's
public environment variables.

The application-level `SIGNUPS_ENABLED` gate and Supabase's signup setting are
independent controls. Both must be deliberately enabled before public users can
register.

## Apply the profile migration

Review the SQL before applying it:

```text
supabase/migrations/20260904090000_account_profiles.sql
```

Then apply it through the OSBORN PA Supabase deployment workflow:

```bash
supabase db push
```

This creates `public.profiles`, backfills existing `auth.users`, installs the
new-user and email-sync triggers, enables self-read RLS, and grants profile
editing only through `update_own_profile`. The browser must not receive direct
`insert`, `update`, or `delete` access to profiles. In particular, `plan`,
`role`, and `usage` remain server-controlled.

Verify the migration in the SQL editor without printing private user data:

```sql
select count(*) as missing_profiles
from auth.users users
left join public.profiles profiles on profiles.id = users.id
where profiles.id is null;

select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name = 'profiles'
order by grantee, privilege_type;
```

Expected: `missing_profiles = 0`; `authenticated` has `SELECT` but no direct
profile write privileges.

## OAuth configuration

For each provider selected for launch:

1. Create provider credentials for the OSBORN PA application.
2. Configure the provider and secret in Supabase Auth.
3. Add allowed application redirect destinations for production, preview, and
   local testing, including `/auth/callback`.
4. Configure the provider's callback URL exactly as shown by Supabase.
5. Add the provider name to `NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS` in preview first.
6. Test sign-in, linking, unlinking, and returning to `/settings/account`.

The app rejects external post-auth destinations and hides every provider that
is not explicitly listed.

## Acceptance checks

Use two ordinary test accounts, A and B:

- Register or provision both users and confirm that each gets one profile.
- Confirm A can read and edit only A's display name, locale, and timezone.
- Confirm B cannot read A's profile or PA content through the anon client.
- Attempt a direct profile update to `plan`, `role`, and `usage`; it must fail.
- Confirm the profile RPC cannot accept entitlement fields.
- Test login, logout, email confirmation resend, password recovery, and an
  expired or invalid callback.
- For each enabled provider, test sign-in and account linking.
- Confirm the account page will not unlink the final sign-in identity.
- Run the focused account tests and the production build.

Keep `SIGNUPS_ENABLED=false` if any two-user RLS check fails.

## Rollback

The rollback SQL is:

```text
supabase/rollbacks/20260904090000_account_profiles.rollback.sql
```

Before rollback, disable public signup and OAuth provider exposure. The rollback
removes profile triggers, the safe update function, and `public.profiles`; it
does not delete `auth.users` or the user's PA content. Take a database backup
before applying rollback in production.
