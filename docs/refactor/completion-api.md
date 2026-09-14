# R42.02 completion API

`POST /api/life/completion` is an additive server boundary for the reviewed
`life_complete_command` RPC from R42.01. Existing API/UI completion paths are
unchanged. Client outbox persistence, legacy API/worker wiring, and UI integration
remain pending.

## Activation and identity

Only server environment variables control rollout. No `NEXT_PUBLIC_*` switch is
consulted. Evaluate the switch against the UUID returned by
`resolveAuthorizedUser(request)`:

| `LIFE_COMPLETION_COMMANDS` | Enabled callers |
| --- | --- |
| Unset, `off`, or unrecognized | None |
| `owner` | Authenticated UUID matching `OWNER_USER_ID` |
| `allowlist` | Authenticated UUID in comma-separated `LIFE_COMPLETION_COMMANDS_ALLOWLIST` |
| `on` | Authenticated UUIDs only in `NODE_ENV=development` or `test`; rejected in production and other environments |

Missing or invalid identity never enables the feature. UUID comparisons in the
rollout are case-insensitive. Owner mode does not supply an identity, and allowlist
mode does not implicitly include the owner. Authentication uses the existing
Supabase session/private `INTEGRATION_TOKEN` resolver; trusted private integrations
map to the configured owner through that resolver. Public `INBOX_TOKEN`, cron
credentials, query parameters, and request-body user IDs cannot authenticate.

Unauthenticated requests return 401. Authenticated but disabled requests return
the generic 404 before reading the body or accessing the database. All responses,
including errors, carry `Cache-Control: no-store`.

## Request

Require `Content-Type: application/json`. Read at most 16 KiB of streamed bytes
before parsing, regardless of `Content-Length`; oversized input returns 413 (or
400 if reading/cancellation fails). Only these JSON object keys are accepted:

| Key | Contract |
| --- | --- |
| `source` | Required, `goal` or `event` |
| `sourceId` | Required UUID |
| `done` | Required boolean |
| `eventUuid` | Required client-generated UUID, retained with the command across retries |
| `expectedUpdatedAt` | Optional/null, otherwise a valid finite ISO timestamp with `Z` or numeric offset and at most six fractional digits |
| `applyLinks` | Optional boolean, default `true` |

Unknown keys, including `userId`, are rejected. Preserve the database's exact
`updated_at` string when supplying `expectedUpdatedAt`; never round-trip it through
JavaScript `Date`. The API forwards the string unchanged, including microseconds.
Omitting the precondition sends SQL NULL.

Example for a disposable local fixture; every UUID below is synthetic. Provision
the matching fixture user/goal separately. Configure the local server with
`LIFE_COMPLETION_COMMANDS=owner` and
`OWNER_USER_ID=11111111-1111-4111-8111-111111111111`, and use a local private
integration credential in `INTEGRATION_TOKEN`:

```sh
curl -i http://localhost:3000/api/life/completion \
  -H "Authorization: Bearer ${INTEGRATION_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data '{"source":"goal","sourceId":"33333333-3333-4333-8333-333333333333","done":true,"eventUuid":"44444444-4444-4444-8444-444444444444","expectedUpdatedAt":null,"applyLinks":true}'
```

Retry the identical command with the same `eventUuid` and precondition after a
lost response. A changed intent such as reopening requires a new command UUID.
The server never generates a replacement UUID or automatically retries an RPC.

## RPC boundary and response

The service reuses the existing service-role Supabase singleton, imported as
`getSupabaseClient`; it neither creates another client nor falls back to an anon
key. After validation, it invokes exactly one `life_complete_command` with
`p_user` from authentication and `p_source`, `p_source_id`, `p_done`, `p_event_uuid`,
`p_expected_updated_at`, and `p_apply_links` from the validated command. There are
no separate row writes, follow-up reads, or application receipt cache.

HTTP 200 contains the RPC's original completion-only receipt directly:

```text
{version: 1, event_uuid, source, source_id, done, apply_links,
 goals: [{id, done, status, done_at, previous_work_status, reopened_from,
          updated_at, completion_event_uuid}],
 events: [{id, done, status, updated_at, completion_event_uuid}]}
```

Validate the receipt's command identity, completion fields, arrays, timestamps,
source membership, and JSON serializability. Reject unexpected metadata instead
of reconstructing a response from it. Return the original snapshot, preserving
timestamps and array order, even when a later command changed current state.

The reviewed RPC enforces source and linked-target ownership using `p_user`,
including historical targets on replay. The receipt intentionally has no owner
field: its shape alone cannot prove row ownership. The API relies on that RPC
authorization, forwards only authenticated identity, and suppresses all RPC data
when an error accompanies it.

Errors use `{ "error": { "code": "…", "message": "…" } }`. Messages are fixed
server strings; SQL text, details, hints, row IDs, and receipt data are not exposed.

| Code | HTTP |
| --- | --- |
| `UNAUTHORIZED` | 401 |
| `INVALID_COMMAND` | 400 |
| `BODY_TOO_LARGE` | 413 |
| `NOT_FOUND` (disabled, absent source, or foreign source) | 404 |
| `IDEMPOTENCY_CONFLICT`, `VERSION_CONFLICT`, `LINK_OWNERSHIP_CONFLICT` | 409 |
| `TEMPORARILY_UNAVAILABLE` (missing service configuration or recognized availability/transaction errors) | 503 |
| `INTERNAL_ERROR` (unknown failure or invalid receipt) | 500 |

An unknown failure may follow a committed command. Recovery must retain the
original UUID and payload; an error does not prove that no write committed.

## Verification boundary

```sh
cd apps/web
../../node_modules/.bin/vitest run __tests__/life-completion-command.test.js
```

The focused suite executes the real route and service with injected auth/RPC
mocks, plus the existing auth resolver with injected session dependencies. It
covers rollout and ownership boundaries, strict/streamed input, exact RPC arguments,
microseconds, stable replay UUIDs, untouched receipts, and sanitized failures with
one RPC attempt per accepted request. These are runtime boundary tests, not proof
of real HTTP routing, PostgreSQL atomicity, database ownership checks, or dedupe.
The parent osstack process runs real HTTP against isolated Supabase and the actual
reviewed RPC separately. No production credentials or new dependencies are needed
for this suite.
