# Legacy goal-list rollover CAS

Base: `dbcc489` (`dbcc4897abeb175cedc78c0b91559c5303b1c45a`).

## Bug

`canonical-goals.js:listGoals` selected goals, computed domain rollover proposals,
then updated each proposal by `id` and `user_id` without checking the version
read by the initial SELECT. A concurrent manual move, completion, or metadata
edit could therefore be followed by an automatic column change based on stale
state. The list response spread the original row and replaced only
`column_name`, even though the database's `set_updated_at` trigger changes
`updated_at`. The next board drag could send that stale `updatedAt` as
`ifUnmodifiedSince` and receive a stale-update conflict.

With `scopeReads=false`, foreign rows were also considered for rollover. Their
owner-filtered UPDATE could match zero rows without an error, yet the response
still presented those rows as moved.

## Persistence and wire behavior

- The initial SELECT remains `select('*').order('updated_at', { ascending: false })`.
  It adds the user filter only when both `scopeReads` and `userId` are present.
  Legacy wide reads remain wide. Without `userId`, no rollover writes occur.
- Only initially selected rows whose `user_id === scope.userId` enter the existing
  `resolveGoalRollovers` function. Date boundaries, target-date projection,
  horizons, timezone behavior, and automatic/manual/pinned protection are unchanged.
- Each proposed UPDATE writes only `column_name` and filters by the proposal's
  `id`, the scoped owner, and the **exact original** `updated_at` string. The CAS
  token is never trimmed, reformatted, or converted to a Date/ISO string; all
  Postgres microseconds and the original offset survive.
- A required rollover version must be a timestamp string with date, time,
  seconds, optional 1–6 fractional digits, and `Z` or an explicit `±HH:MM` offset.
  `Date.parse` is used only as a finite-value validation check; its numeric result
  is discarded. Missing, empty, non-string, malformed, or non-finite versions
  reject the list with `supabase rollover: invalid updated_at for goal <id>`
  before that row's UPDATE. There is no fallback to `created_at`, current time,
  or an unguarded write. This validation applies only to proposed owned rollovers.
- UPDATE uses `.select('*').maybeSingle()`. Success replaces the entire row with
  the returned persisted row, including trigger-generated `updated_at`. The
  unchanged `rowToWireFormat` maps all DTO fields. No timestamp is fabricated by
  the service. The initial list position is retained; other rows are unchanged.
- An error-free null UPDATE result means a CAS miss. One SELECT by the same
  `id` and owner, using `.select('*').maybeSingle()`, obtains the concurrent row.
  That complete row replaces the original in place, even if its new state would
  still qualify for rollover. There is **no rollover retry** in this request.
  A null re-read omits the deleted or no-longer-owned row, including on wide reads.
- Genuine SELECT, UPDATE, and re-read errors propagate, as do rejected query
  promises. An error does not produce a successful list containing guessed moves.
  Existing canonical GET handlers in `/api/life/goals` and the canonical branch
  of `/api/notion-goals` return HTTP 500 with
  `{ "error": "internal_error", "message": "..." }`. A CAS miss alone is not an
  HTTP conflict; it returns fresh state or omits the unavailable row.

Each conditional UPDATE is independent. The list operation is **not a multirow
transaction**: earlier rollovers may already have committed when a later version
validation, UPDATE, or re-read fails. No rollback is attempted or promised.
A row can change again after its UPDATE response or re-read; the returned version
is the actual version observed, not a lock against subsequent writes. Existing
guarded drags continue to detect those subsequent changes.

## Evidence and limits

The new `apps/web/__tests__/canonical-goal-rollover.test.js` owns its scoped
Supabase module mock. Existing test files are unchanged. The fake database stores
rows separately from SELECT snapshots, evaluates all UPDATE filters at execution,
applies a simulated database trigger only on matching rows, and executes fresh
owner-scoped reads after misses. Hooks insert concurrent changes or deletion
between the initial read and UPDATE. The real domain resolver, service, DTO mapper,
and subsequent guarded `updateGoal` path run inside these tests.

The fake compares fixture timestamp strings exactly (fixtures use consistent
formats within each race); it does not emulate PostgreSQL's equivalence of
different textual representations of the same instant, SQL locking, RLS,
transport failures after commit, or the real trigger engine. An optional trigger
field override tests that the service uses all returned DTO fields; it does not
claim the production timestamp trigger edits titles or notes.

- Actual RED on the unchanged service: **19 failed, 21 passed (40 tests)**.
  Failures included stale returned version/next-drag conflict, concurrent changes
  overwritten, false moved entries, missing versions, and missing error propagation.
- Initial GREEN: **73 passed across 4 files**, covering the first 40 new tests and
  existing canonical services, goal scope, and schedule scope suites.
- `node packages/domain/domain.test.mjs`: **passed** (`domain package ok`).
- Final targeted run: `npm test -- --cache=false canonical scope goal` from
  `apps/web`: **165 passed across 19 files**, including all 46 new rollover tests.
- Real parent Supabase REST/PostgreSQL and canonical service: **8 groups passed** at runtime `3af848e62ff2e13317d2c9777745766b2bb1bde6`. Includes actual trigger-returned timestamps, successful next guarded drag, real concurrent manual move/completion/metadata/deletion/ownership transfer, unchanged foreign wide-read rows, and a later injected transport failure after an earlier real committed rollover. No response mocks; the fault is explicitly injected before the later POST. This is service/REST/database integration, not browser or Next-route GUI proof.
- Parent full Web Node22.22.1: **158 files / 2,472 tests passed**. Main baseline's stale timestamp was first reproduced through the same real database verifier. See [exact-source evidence](evidence/goal-rollover-cas.json), including local schema boundaries.
- Fable review: **pending quota; not PASS**. No Fable approval is claimed.

Scope is limited to the service, new test, and this document. No schema, UI,
global rollover rules, other writers (including old completion writers), packages,
flags, or deployment changes. Parent osstack controls integration and commits.


## Fable source audit closure — 2026-09-15 UTC

Actual `claude-fable-5-1` returned **PASS** for runtime `3af848e62ff2e13317d2c9777745766b2bb1bde6` within the bounded scope. Earlier pending/conditional notes above are historical and superseded for this source audit only. See [full review and host closure](evidence/goal-rollover-cas-fable-review.json).

Host confirmed `updateGoal` and all later exports are byte-identical to main `dbcc489`; column PATCH preconditions were already required. Timestamp truncation risks stale/mismatched CAS tokens; do not rely on the reviewer’s wording about false hits or negligible ABA as a stronger guarantee.
