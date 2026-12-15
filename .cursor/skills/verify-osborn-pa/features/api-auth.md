# api-auth

HTTP auth gate for the API routes.

## Sub-features

- 401 anonymous and with a bogus bearer on 11 routes (`knowledge-list`, `app-state`, `life/goals`, `life/tasks`, `review-queue`, `knowledge-stats`, `timeline`, `inbox`, `journal`, `calendar.ics`, `portal-history`)
- cookie session reads only its own `knowledge-list`
- `life/goals` 200 for A, 403 for B

## How to get to it (user POV)

Plain HTTP against `http://127.0.0.1:18830/api/...`.

## Driving it with drive.py

```bash
.cursor/skills/verify-osborn-pa/scripts/session.sh api-auth
```

`drive.py api-auth` signs in through the real login cookie flow, then uses `urllib`; expected codes come from `app/api/lib/auth/route-auth.js` and `proxy.js`.
Evidence: `$VERIFY_ROOT/evidence/<stamp>-api-auth/summary.json` (PASS = the end state above was observed).

## Gotchas

Bearer-token success paths need real Supabase tokens: not covered.
