# ui-auth

Login gate, wrong-password message, invite-only register, sign-in, sign-out, two-user separation.

## Sub-features

- anonymous gate
- wrong credentials
- register invite-only
- sign in A -> /workspace
- settings email
- sign out and gate returns
- B sees B's email

## How to get to it (user POV)

Open `/login` (anonymous visits to any page redirect to `/login?next=<path>` via `apps/web/proxy.js`); `/register` is reachable but shows 仅限邀请注册 while `SIGNUPS_ENABLED=false`; the account email is on `/settings`; 退出登录 is in the settings page.

## Driving it with drive.py

```bash
.cursor/skills/verify-osborn-pa/scripts/session.sh ui-auth
```

form fields are `input[type=email]`, `input[type=password]`, `button[type=submit]`; sign-out is `get_by_text('退出登录')`. A = `OWNER_USER_ID` (admin), B = ordinary user, both from `seedUsers`.
Evidence: `$VERIFY_ROOT/evidence/<stamp>-ui-auth/summary.json` (PASS = the end state above was observed).

## Gotchas

A real signup, password reset, OAuth and email change need real Supabase mail: BLOCKED (`blocked`).
