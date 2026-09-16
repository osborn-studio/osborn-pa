# App-state account binding: bounded R42/R44 slice

This opt-in contract builds on merged `b1cad4e`. PA Cloud remains the authority.
It does not switch the GUI to account-scoped state. Existing GUI components and
legacy `loadSyncedList` / `saveSyncedList` callers remain unchanged and unfenced.
Auth lifecycle wiring is not connected yet. Production remains `a945`; this task
performs no deployment, migration, DB change, or external-service verification.

## Wire protocol

`GET /api/app-state?key=<key>` and `PUT` at the same URL still allow exactly
`project-priority-v2` and `milestones`. PUT still accepts `{ value }`. The existing
JSON DTOs, validation behavior, and fixed diagnostics are preserved:

- Successful GET: `{ key, value, updated_at }`, including
  `{ key, value: null, updated_at: null }` for an absent row.
- Successful PUT: the existing stored-row DTO.
- The principal is not added to any JSON envelope.

`X-PA-Expected-Principal` is an optional consistency precondition, **never
authentication**. The server authenticates first using the existing verified
Supabase session, with the existing private integration bearer fallback. A
session wins over the bearer; public capture/cron credentials remain rejected.
The header cannot select a user or confer access.

When present, the header must be exactly a lowercase, 36-character UUID in
8-4-4-4-12 hexadecimal form. The application neither trims nor normalizes case.
HTTP/framework header parsing may already remove HTTP outer whitespace before
it reaches the handler; validation applies to the value delivered by that API.
After authentication and before body parsing or DB access:

| Condition | HTTP / JSON error |
| --- | --- |
| Unauthenticated, even with an expected principal | `401` / `unauthorized` |
| Present but empty or malformed principal | `400` / `invalid_principal` |
| Canonical UUID differs from authenticated user | `409` / `principal_changed` |
| Matching principal or absent header | Continue existing key/body/DB behavior |
| DB failure | `500` / `internal_error` |

All authenticated successful `200` GET and PUT responses emit `X-PA-Principal`
from the authenticated user ID, including null-row reads and requests without
the expected header. It is never derived from the DB row or request body. Errors
have no principal value in their headers or JSON. Native errors and sensitive
request/body/DB data do not enter diagnostics; existing stage/code logging stays
fixed. `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` remain.

Bearer CORS retains `Access-Control-Allow-Origin: *` with no
`Access-Control-Allow-Credentials`. `X-PA-Principal` is exposed. Preflights
requesting `X-PA-Expected-Principal` receive it in the allowlist alongside
Content-Type and Authorization; legacy preflights retain their prior allowlist.
OPTIONS varies on `Access-Control-Request-Headers` and does no auth or DB lookup.
This does not expand cross-origin cookie access.

Missing expected headers remain backward compatible until a future writer gate.
Old bundles can therefore still make unfenced requests. The scoped client fails
closed against old servers that omit the success principal header.

## Scoped capability and cache

```js
const session = createScopedAppStateSession({ principal, storage, fetchImpl });
const result = await session.load('project-priority-v2');
const cloudSaved = await session.save('project-priority-v2', editedList);
session.invalidate();
```

The caller **must verify the principal through existing authentication** before
constructing the session, and must own its lifecycle. UUID syntax validation is
not identity verification. The factory does not call `getSession`, guess an owner,
inspect auth tokens, or accept a token override. Omitted `fetchImpl` uses fetch;
all dispatch uses same-origin cookies and the captured expected principal.
Injected fetch/storage are trusted caller dependencies, not user-supplied options.

The only local keys used are:

```text
pa:app-state:v1:<principal>:project-priority-v2
pa:app-state:v1:<principal>:project-priority-v2:cloudmerged
pa:app-state:v1:<principal>:milestones
pa:app-state:v1:<principal>:milestones:cloudmerged
```

Keys derive solely from the version prefix, validated principal, and allowed key.
A and B have independent caches and consolidation flags even on one storage map.
There are no scans, removals, global migrations, or automatic legacy imports.
Legacy global list keys and flags are never read or modified. A preexisting
`cloudmerged` flag is only consolidation bookkeeping, never account/read proof.
Construction reads no business cache. Default localStorage access is lazy and
catches privacy-mode access failures; passing `storage: null` disables persistence.

The wrapper reuses `loadSyncedList` and `saveSyncedList`, including their 15-second
read deadline (fetch plus JSON), PUT-fetch deadline, best-effort cache behavior,
and cloud-primary union retry. Both GET and PUT require status `200` plus an exact
matching `X-PA-Principal` to accept success. Missing/wrong principal is rejected
before JSON is consumed or a load caches/marks consolidation complete. PUT bodies
are not parsed, as in the existing helper. A save may already have cached the
caller's edit before a PUT rejection; that edit stays solely in its verified
principal namespace.

Each key starts without cloud write permission. Only a usable matching-principal
GET (`value` array or null) grants it. Every load immediately clears permission
until settlement; failed reads do not grant it. A newer load supersedes older
operations for that key, preventing an older read from restoring permission.
Other keys are independent. Save before read, during read, or after failed read
returns false without PUT, while retaining local edits on a best-effort basis.
A failed consolidation PUT preserves the union result and usable-read permission,
leaves loader cache/flag untouched, and permits a later consolidation retry.

Active loads retain `{ list, source, cloudRead }` and add `stale: false`.
`save` returns the cloud outcome boolean, **not local persistence assurance**.
Storage quota/privacy failures do not turn a cloud failure into success or prove
that local edits persisted. Invalid constructor principal throws the fixed
`invalid_principal`; unsupported active load/save keys reject with `invalid_key`.
Transport/read failures use the existing local fallback and read fence. Client
PUT diagnostics use only the existing fixed failure categories/validated status,
never response bodies, secrets, or native error messages.

## Revocation and remaining gates

`invalidate()` is idempotent and synchronously revokes all future local reads,
writes, and dispatch. Every storage operation is guarded; the transport checks
before dispatch, after fetch, before body consumption, and after awaited JSON.
Already-running operations settle as rejected results when they finish or their
existing deadline expires. Revocation does not promise immediate promise
settlement. A stale or superseded load returns exactly:

```js
{ list: [], source: 'local', cloudRead: false, stale: true }
```

Stale saves return false. Late GET, JSON, consolidation PUT, and save PUT results
cannot acknowledge an old list or write cache/merged flags after revocation.
Previously persisted data is retained without being read through the revoked
capability. The factory cannot erase list references already held by a caller;
the future UI must clear those on identity transitions as well.

A write may already have been accepted by the server before invalidation or a
network timeout. A false result can therefore mean **unknown write outcome**;
revocation cannot roll it back. If an A request reaches authentication after
cookies switch to B, its expected A header causes `409` before touching B's data.
This is not CAS, revision checking, serialization, or a solution to same-principal
concurrent writes, cross-tab ordering, or races between edits and reloads.

The next gates require real verified-auth UI integration, lifecycle invalidation
on logout/account change/auth uncertainty, stale view cleanup, per-key read-fence
UX, browser/cookie/privacy-mode tests, and an explicit legacy-data adoption policy.
A future writer gate must coordinate old bundles before making the header required.
There is **no GUI switching, account beta, production RLS, or mission-completion
evidence** in this slice. Mocked boundary/unit tests cannot establish those gates.

## Validation evidence

Tests were added before the implementation. Against `b1cad4e`, the new route
suite recorded 27 failures and 13 passes, including expected-A/authenticated-B
GET and PUT returning `200` instead of `409`. The new client suite failed to
import the absent helper. The implementation then passed the focused route,
scoped-helper, legacy sync, and GUI sync-status suites with legacy tests unchanged:
**5 files, 415 tests passed**. The full Web suite also passed:
**166 files, 3,287 tests passed**. `git diff --check` passed. Commands from the
worktree root:

```sh
npm test --prefix apps/web -- --reporter=dot __tests__/app-state-principal-binding.test.js __tests__/scoped-app-state-session.test.js __tests__/app-state-route.test.js __tests__/app-state-sync.test.js __tests__/app-state-sync-status.test.jsx
npm test --prefix apps/web -- --reporter=dot
git diff --check
```

Only the five authorized files changed. The parent osstack process owns commits
and pushes.
