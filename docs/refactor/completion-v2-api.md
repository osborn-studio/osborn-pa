# R42 completion v2 HTTP and portable contract prerequisite

This isolated prerequisite adds `POST /api/life/completion/v2`, a portable contract,
and a server service calling `life_complete_command_v2`. It does not complete R42.
The v2 SQL primitive is being hardened separately. No migration, v1 behavior, outbox,
UI, environment flag, production setting, or other agent work is changed here.

## Rollout and HTTP boundary

The endpoint uses the existing server-only `LIFE_COMPLETION_COMMANDS` gate unchanged:

| Mode | Admitted authenticated callers |
| --- | --- |
| Unset, `off`, unknown | None |
| `owner` | UUID matching `OWNER_USER_ID` |
| `allowlist` | UUID in `LIFE_COMPLETION_COMMANDS_ALLOWLIST` |
| `on` | Valid UUIDs in development/test only; disabled in production |

It remains dormant wherever that gate is disabled. There is no separate v2 flag:
**an existing enabled gate also admits v2 requests**. Keep the existing gate disabled
until the parent integrates and verifies SQL. This change does not enable it.

The route first calls `resolveAuthorizedUser(request)`, then validates its server
identity with `completionUserId`, then calls `lifeCompletionCommandsEnabled`.
Missing/invalid identity returns 401; a disabled/excluded authenticated caller gets
404. Neither path touches headers/body parsing, the service client, or RPC.
The normalized authenticated UUID is the sole source of `p_user`. The shared auth
resolver retains its session/private-integration policy. Body `userId` is rejected;
query/header user IDs do not substitute for the resolved identity.

Only POST is exported. No GET changes state; unsupported methods are handled by
Next's framework 405 behavior (including its framework-owned OPTIONS handling).
The mock suites check the export surface, not actual framework dispatch.

After admission, require the exact `application/json` media type (case-insensitive,
parameters such as `charset=utf-8` allowed). JSON-like suffixes are rejected. Reuse
v1's `readBoundedJson(request, 16 * 1024)` reader, counting actual streamed bytes,
regardless of Content-Length. Exactly 16 KiB is accepted; larger input is cancelled
and returns 413. Malformed JSON, missing body, and stream failures return 400;
as in v1, cancellation failure may turn an oversize request into 400.
All handler responses use `Cache-Control: no-store`,
`X-Content-Type-Options: nosniff`, and JSON. Framework-generated method responses
remain framework-owned.

## Portable exports and requests

`apps/web/lib/life/completion-v2-contract.js` has no imports, server configuration,
network access, or UUID generation. Its public names are:

- `validateCompletionV2Command(body)`: returns a normalized copy. Invalid input
  throws `CompletionV2ContractError` with `code=INVALID_COMMAND`, `status=400`, and
  the fixed message `Invalid completion command.`
- `validateCompletionV2Receipt(data, command)`: validates against the original
  request (or its normalized form) and returns **the exact original data object**.
  Invalid receipts throw `CompletionV2ContractError` with `code=INTERNAL_ERROR`,
  `status=500`, and `Completion command failed.`
- `CompletionV2ContractError`: the safe portable error type. No error includes raw
  command, receipt, SQL text, IDs, hints, or details.

Objects must have `Object.prototype` and only own, enumerable data properties.
Null-prototype/custom-prototype objects, arrays as objects, accessors, symbols,
nonenumerable properties, and unknown keys are rejected. Receipt arrays must be
ordinary dense arrays with data elements and no extra properties. These checks
inspect descriptors without invoking ordinary getters. The supported boundary is
JSON values in an ordinary JavaScript realm; it is not an isolation mechanism for
hostile executable Proxies or a globally modified JavaScript runtime. Reflection
failures are converted to safe typed errors.

| Request key | Contract |
| --- | --- |
| `source` | Required `goal` or `event` |
| `sourceId` | Required UUID, normalized lowercase |
| `done` | Required boolean |
| `eventUuid` | Required client-supplied UUID, normalized lowercase |
| `expectedUpdatedAt` | Required key: null or a finite RFC3339 calendar token |
| `predecessorUuid` | Required key: null or UUID, normalized lowercase, distinct from eventUuid |
| `applyLinks` | Optional boolean; defaults to true; explicit null/undefined is invalid |

Exactly one precondition must be non-null. Omitting either key, supplying undefined,
or supplying both values or both nulls is invalid. No user identity is accepted in
this object. UUID syntax uses the v1 completion contract's canonical 8-4-4-4-12 hex
groups; authenticated user UUIDs additionally use `completionUserId`'s policy.

Timestamp tokens use four-digit years 0001–9999, uppercase T and Z or a numeric
`±HH:MM` offset. Fractions are optional; when present they have 1–6 digits.
Validate actual Gregorian calendar dates, hours/minutes/seconds, and offset ranges;
reject date overflow, leap seconds, infinity, whitespace, missing timezone and
extra precision. Preserve the original timestamp string through the RPC. Never
convert it to `Date.toISOString()` or otherwise truncate its microseconds.

## Concrete direct command and receipt

Synthetic fixture IDs below require separately provisioned local data and an
explicitly enabled local rollout gate. They are examples, not executed DB evidence.

```http
POST /api/life/completion/v2
Content-Type: application/json
Authorization: Bearer <local-private-integration-token>

{
  "source": "goal",
  "sourceId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "done": true,
  "eventUuid": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "expectedUpdatedAt": "2026-09-13T20:34:56.123456+08:00",
  "predecessorUuid": null,
  "applyLinks": false
}
```

An illustrative HTTP 200 body is the stored RPC snapshot, with no wrapper:

```json
{
  "version": 2,
  "event_uuid": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "source": "goal",
  "source_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "done": true,
  "apply_links": false,
  "predecessor_uuid": null,
  "resolved_expected_updated_at": "2026-09-13T12:34:56.123456Z",
  "goals": [{
    "id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    "done": true,
    "status": "done",
    "done_at": "2026-09-13T12:34:56.123457Z",
    "previous_work_status": "blocked",
    "reopened_from": null,
    "updated_at": "2026-09-13T12:34:56.123457Z",
    "completion_event_uuid": "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
  }],
  "events": []
}
```

A subsequent reopen can depend on that command without inventing its timestamp:

```json
{
  "source": "goal",
  "sourceId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "done": false,
  "eventUuid": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  "expectedUpdatedAt": null,
  "predecessorUuid": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "applyLinks": false
}
```

Its illustrative response, assuming the predecessor resolved and the source has not
changed incompatibly, is:

```json
{
  "version": 2,
  "event_uuid": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  "source": "goal",
  "source_id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "done": false,
  "apply_links": false,
  "predecessor_uuid": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  "resolved_expected_updated_at": "2026-09-13T12:34:56.123457Z",
  "goals": [{
    "id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    "done": false,
    "status": "blocked",
    "done_at": null,
    "previous_work_status": "blocked",
    "reopened_from": null,
    "updated_at": "2026-09-13T12:34:56.123458Z",
    "completion_event_uuid": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
  }],
  "events": []
}
```

## Receipt validation and authority

Every illustrated header is required; version must be the number 2. Reject unknown
headers. Match source kind, source UUID, command UUID, done, link mode, and nullable
predecessor UUID to the original command, comparing UUIDs case-insensitively.

All rows require exactly the v1 completion-only fields:

- Goals: `id`, `done`, `status`, `updated_at`, `completion_event_uuid`, `done_at`,
  `previous_work_status`, `reopened_from`.
- Events: `id`, `done`, `status`, `updated_at`, `completion_event_uuid`.

Require valid UUIDs and timestamps, boolean done matching the command, and matching
completion UUID on every row. Goal status remains a string with no new vocabulary
restriction. Preserve nullable timestamp `done_at` and nullable string legacy fields;
do not rewrite or infer them. Events require `status=done` when done is true and
`status=scheduled` otherwise. IDs are unique within each array, case-insensitively.
The source must be present in its correct array. With `applyLinks=false`, require
precisely that source row and an empty opposite array.

A direct command's `resolved_expected_updated_at` must equal its precondition as
an **exact microsecond instant**, allowing timezone/format differences. The epoch
helper uses Date for whole seconds only, adding fractional microseconds and applying
offsets with BigInt, including dates before 1970 and years below 100. The source's
new `updated_at` must be strictly after the resolved instant. Linked rows only need
valid timestamps; their unrelated versions are not compared to the source token.

For a predecessor command, require a valid resolved timestamp and matching
predecessor UUID. Without the historical predecessor receipt, this validator cannot
verify the precise resolved value. It performs no lookup and makes no such claim.
The RPC must resolve and authorize that history and enforce source compatibility.
Similarly, completion-only receipts do not prove row ownership, completeness of
link traversal, authorization on replay, locking, atomicity, or durable dedupe.
**Those remain responsibilities of the separately hardened, service-role RPC.**

Return the original receipt, including frozen objects, original timestamps, order,
legacy values, and historical snapshots. Do not sort, project, synthesize, query
current state, or cache it across requests/users. A replay after a later command
must return the original RPC snapshot. The source advancement check compares that
snapshot to its own original precondition, not to current state.

## Service and errors

`completeLifeCommandV2(body, userId)` in the server service independently validates
identity and body before opening the existing service-role Supabase client. It makes
exactly one call with all eight explicit arguments:

```text
life_complete_command_v2({
  p_user: normalized server userId,
  p_source: command.source,
  p_source_id: command.sourceId,
  p_done: command.done,
  p_event_uuid: command.eventUuid,
  p_expected_updated_at: command.expectedUpdatedAt,
  p_predecessor_uuid: command.predecessorUuid,
  p_apply_links: command.applyLinks
})
```

No implicit retries, UUID generation, lookups, legacy fallback or separate writes.
Concurrent identical calls each make one RPC attempt; serialization/dedupe belongs
to PostgreSQL. Error plus data always suppresses data. Missing/invalid client
configuration returns 503. Empty or malformed receipts return 500.

`LifeCompletionV2Error` provides fixed public code/message/status values.
Errors have exactly `{ "error": { "code": "…", "message": "…" } }`.
For example, a predecessor miss yields:

```json
{"error":{"code":"PREDECESSOR_UNKNOWN","message":"Predecessor command is not available."}}
```

| Exact RPC message | Required SQLSTATE | HTTP |
| --- | --- | --- |
| `INVALID_COMMAND` | `22023` | 400 |
| `NOT_FOUND` | `P0002` | 404 |
| `IDEMPOTENCY_CONFLICT` | `P0001` | 409 |
| `VERSION_CONFLICT` | `P0001` | 409 |
| `LINK_OWNERSHIP_CONFLICT` | `P0001` | 409 |
| `PREDECESSOR_UNKNOWN` | `P0001` | 409 |
| `PREDECESSOR_MISMATCH` | `P0001` | 409 |
| `TEMPORARILY_UNAVAILABLE` | `55000` | 503 |

Only exact code/message pairs are trusted as domain errors. Unmatched SQL text,
including arbitrary `22023` or `55000` messages, becomes generic INTERNAL_ERROR 500.
Availability codes independently map to safe TEMPORARILY_UNAVAILABLE 503: SQL class
08, `40001`, `40P01`, `53300`, `53400`, `57014`, `57P01`–`57P03`, and
`PGRST000`, `PGRST001`, `PGRST002`, `PGRST202`. Missing migration/schema-cache
`PGRST202` is therefore 503. Recognized thrown network/abort failures and PostgREST's
code-less `TypeError:`, `FetchError:`, `AbortError:` resolved errors also map to 503.
Unknown failures map to 500. Raw messages, details, hints and receipt data never
appear in error responses.

An error may follow a committed command. Retry policy belongs to a future caller;
a lost response must retain the exact original payload and UUID. This prerequisite
does not alter the v1 outbox or claim that it can persist v2 commands.

## Validation and parent integration boundary

Tests were written first; the initial red run failed because the new modules did
not exist. The focused suites run the actual new contract, service and route, with
auth and the service-role client/RPC mocked. Existing v1 tests remain untouched.

```sh
cd apps/web
../../node_modules/.bin/vitest run \
  __tests__/completion-v2-contract.test.js \
  __tests__/life-completion-command-v2.test.js \
  __tests__/life-completion-command.test.js
```

Coverage includes precondition presence/exclusivity, descriptor/prototype rejection,
exact RPC arguments, authenticated principal, zero RPC on bad requests, auth/gate
ordering, media type and streamed byte limits, typed/redacted errors, missing
migration, malformed receipts, complete field allowlists, duplicate IDs, direct and
predecessor receipts, offset microsecond comparison, unrelated linked tokens,
frozen replay snapshots, and concurrent calls without application retry/dedupe.

These are unit/mocked runtime checks, **not browser, real HTTP, real database,
ownership, concurrency, transaction or deduplication proof**. The osstack doctor
passed for this worktree. The actual osstack `loop run --goal` command ran these
three suites plus the untouched `completion-outbox.test.js` and
`completion-sync.test.js`: **5 suites, 454 tests passed, exit code 0**. Its
`loop.goal.checked` event records `pass=true`; no task-queue execution is claimed.
Git-diff discovery alone ignored these untracked new files, so the explicit goal
command was necessary without staging files in the parent-owned git metadata.
Runtime evidence is outside the worktree at
`/private/tmp/r42-v2-task_92d43961-loop.json` and
`/private/tmp/r42-v2-task_92d43961-state.md`.
No local API is started and no SQL is applied here. The parent must integrate the
hardened SQL, run the actual local API and database scenarios, and request Fable
audit before deciding on rollout. This work adds no production evidence.

## PostgreSQL offset compatibility

The portable request and receipt validator accepts numeric offsets only through ±15:59, matching PostgreSQL timestamp input and the existing v1 boundary. Offsets ±16:00 through ±23:59 are rejected before queue persistence or RPC. Exact fractional timestamps remain unchanged. Actual local PostgreSQL rejects +16:00 with a time-zone-displacement error; four portable regression cases were observed failing before the correction, with ±15:59 positive controls.


## Parent execution evidence — 2026-09-14

API runtime source `50c11f76270fc98c948d5e8998e0c185e0d8bb18`: actual osstack312 focused tests passed, and parent Node22.22.1 full Web verification passed159 files/2,647 tests. Real Chromium login, GoTrue cookies, Next HTTP and local PostgreSQL passed11 groups with20 command requests and synthetic data. The verifier checks raw UTC RFC3339 JSON timestamps, equivalent +08:00 instant replay, changed precondition mode/value or applyLinks conflicts, linked cross-source chains, frozen retries, concurrent duplicate HTTP calls, metadata conflicts, auth/rollout/body limits, and v1 compatibility. These are real integration checks; the unit suites above remain explicitly mocked.

Fable5.1 found no incorrect logic in the source and conditioned readiness on native timestamp/fingerprint integration proof. The parent subsequently verified those conditions against actual RPC/HTTP. The shared auth resolver catches getUser failures and returns no identity; there is no typed401 exception contract to propagate. Cross-realm direct objects remain unsupported; no changes were made to legacy goal vocabulary. This is a parent evidence-based closure of the integration conditions, **not a claim that Fable ran tests or issued a later PASS**. See [sanitized evidence](evidence/completion-v2-api.json). The production completion flag remains off; queue/UI/legacy writer activation is still separate work.


## Fable source audit closure — 2026-09-15 UTC

Actual `claude-fable-5-1` returned **PASS** for runtime `50c11f76270fc98c948d5e8998e0c185e0d8bb18` within the bounded scope. Earlier pending/conditional notes above are historical and superseded for this source audit only. See [full review and host closure](evidence/completion-v2-api-fable-review.json).

Fresh final-source restored-local-schema apply / correctly refused used-v2 rollback / reapply and native Chromium + GoTrue + Next + PostgreSQL 11 groups / 20 HTTP command requests passed. Local synthetic data only. This closes the previous stale-prompt integration condition, not production migration or UI activation gates.
