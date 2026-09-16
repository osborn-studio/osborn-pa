# R42 prerequisite: legacy migration journal

Status: dormant foundational runtime; bounded source closure against audited
baseline `ce78cdfae722d4abea297b27dbe3e02f8e26d12b`. No existing business
consumer imports this module. This delivers an evidence journal prerequisite,
not completion of R42 or permission to migrate. No deployment or production
mutation is part of this work.

The actual Fable design call was attempted by the parent but exhausted its quota.
**Fable review has no PASS result.** Claude Opus 5's initial source audit was
**CONDITIONAL**; review of this new source closure remains pending. The parent
reported eight native Chromium verification groups passing at `ce78cdf`, including
the real Dexie schema, atomic pair-writer snapshots, reload, tamper and quota fault
injection. These were tests executed in an actual browser by the parent; tamper
and quota failures were injected, not evidence of naturally occurring corruption
or actual quota exhaustion. Neither model review nor this source-closure run is
claimed to have independently executed those browser tests.

## Purpose and permanent uncertainty

`apps/web/lib/local/legacy-migration-journal.js` reads the unscoped native database
`osborn_pa_local_v1` directly and saves an immutable point-in-time record in the
separate native database `osborn_pa_legacy_migration_journal_v1`.

Every summary carries these constants:

```js
{
  owner: 'UNKNOWN',
  historyCertainty: 'UNKNOWN',
  applyReady: false,
  writerFence: false,
  backupAgainstOriginEviction: false
}
```

There is no principal/account option. Unknown options are rejected. A row's
`user_id`, `status: 'synced'`, or `attempts: 0` cannot verify ownership or prove a
request was never sent. In the existing `lib/local/outbox.js`, re-enqueueing a
matching dead entry resets its attempt counter; retry paths also reset counters.
All original fields are preserved, including unknown entity/operation/status
strings. A count or classification never labels a row safe to migrate.

This module has no network calls, mutable legacy helper imports, UUID generation,
localStorage/cookie/service-worker inspection, repair, replay, or legacy writes.
It does not download, upload, render, or automatically export raw records.

## Privacy activation gate

This is a same-origin, unscoped journal that duplicates sensitive data. Inspection
of `apps/web/lib/local/outbox.js` confirms that enqueue preserves the request via
`{ ...request, body: stringifyBody(request.body) }`; dedupe merges request fields
and parsed bodies, and replay uses the stored URL, method, headers and body. There
is no credential redaction at that boundary. Raw requests can contain headers and
arbitrary body text, potentially including full knowledge text. The inspected
call sites make the risks concrete:

- `DailyScheduleView.jsx` and `WeekGridView.jsx` enqueue schedule requests with
  optional `Authorization: Bearer ...` headers and completion/edited-field bodies.
- `TideCalendar.jsx` enqueues goal field patches with headers and request bodies.
- `app/knowledge/page.js` currently enqueues knowledge ID/status patches, while
  `lib/local/repos/knowledge.js` stores full article text as `_content` in the
  knowledge table. Capture preserves that text as well as the outbox requests.

`read(digest)` deliberately returns the full validated, frozen raw payload,
including preserved credentials if present; it is not a redacted export or an
account authorization boundary. Raw values never appear in journal diagnostics,
errors or summary projections. There are no business imports today, automatic
capture, journal logging/upload, consent flow, activation or purge API in this
task.

Before activation, explicitly review and implement retention, erasure, account
isolation and credential disposition policies. Decide how sensitive request
headers/bodies and full knowledge text are handled without silently changing the
evidence contract. Do not auto-purge on logout: unknown-owner or unsent data may
have no other surviving snapshot, so logout deletion could destroy the only
evidence and contradict preservation. This gate does not authorize any deletion.

## Factory and operations

```js
import { createLegacyMigrationJournal } from './legacy-migration-journal.js';
const journal = createLegacyMigrationJournal({
  indexedDB: globalThis.indexedDB,
  crypto: globalThis.crypto,
  limits: { maxRows: 10_000 }, // all limits optional
});
```

The factory also exports `LegacyMigrationJournalError`. The factory is synchronous;
all operations except `close()` return promises. Methods take no caller payload or
identity. `read` and `compare` require a lowercase 64-character hexadecimal digest.
All successful outputs are recursively frozen, fresh operation-owned results.
Limits are copied from own data descriptors on construction (including
non-enumerable data properties). Accessors and symbol keys are rejected without
executing getters, as with factory options. IDB structured-clone records are never exposed
until validation and freezing; mutating a returned object cannot change storage.

| Operation | Result |
| --- | --- |
| `capture()` | `{status:'saved', digest, capturedAt, observedAt, readCompletedAt, summary}` only after the journal write transaction completes. Same content returns the first stored `capturedAt`. Missing source returns `{status:'absent', observedAt, readCompletedAt, ...uncertainty}` with no counts or digest. |
| `read(digest)` | The fully validated envelope `{version, digest, capturedAt, payload, summary}` plus `readAt`. This is the **only** public operation returning raw payload. Missing journal/record throws `NOT_FOUND`. |
| `listSummaries()` | `{status:'present', readAt, snapshots:[{digest,capturedAt,summary}]}`. Stable ascending order by `capturedAt`, then digest using code-unit ordering. A missing journal returns `{status:'absent', readAt, snapshots:[]}` without creating it. A present empty journal returns `present`. |
| `compare(digest)` | Validates saved content first, then reads and hashes current legacy content without adding a snapshot. Returns `{status:'unchanged'\|'changed'\|'absent', saved, savedReadAt, current, readAt, ...uncertainty}`. `saved` is a summary projection. Present `current` has `{digest,observedAt,readCompletedAt,summary}`; absent `current` has the absent-source result shape. An unreadable current source throws. |
| `close()` | Idempotently closes owned connections and makes the factory terminal. Subsequent operations throw `CLOSED`. Pending opens are rejected and their late connections closed; already running read/write transactions may finish. |

Each source observation records `observedAt` before opening the source and
`readCompletedAt` after the readonly transaction completes. These are an interval
containing the observation, not an exact engine snapshot timestamp. On first
capture, `capturedAt` is that attempt's `observedAt`; concurrent equal captures
retain the winning insertion's instant, not necessarily the earliest wall-clock
attempt. `readAt` marks the end of validation/operation, and `savedReadAt` marks
validation of the saved record before comparison. Timestamps are metadata, not
content identity. Persisted `capturedAt` receives ISO UTC millisecond format and
calendar-validity checking only; it is not authenticated or proven chronological.

## Source and journal schemas

Source opens omit a requested version. If `onupgradeneeded` fires because the
source is absent, the upgrade transaction is aborted and the operation reports
`absent` after the open error. It never creates the old database. No dependency on
`indexedDB.databases()` exists. Open failure is not absence; absence is not an
empty existing database. Read-only journal opens use the same absence behavior.

The required native source version is **10**, corresponding to Dexie version 1
in `apps/web/lib/local/db.js`. The exact schema is:

| Store | Inline key path | Auto-increment | Index names and matching key paths |
| --- | --- | --- | --- |
| knowledge | id | false | status, folder, created_at, updated_at, _dirty |
| goals | id | false | column, done, archived, updated_at, _dirty |
| schedule | id | false | date, timeStart, status, updated_at, _dirty |
| outbox | seq | true | entity, op, ref_id, status, attempts, last_attempt_at |
| sync_state | entity | false | none |

Every index must have `unique:false` and `multiEntry:false`. Missing/extra stores
or indexes, incompatible key paths, flags, or versions fail closed. All source
rows are read using primary-key cursors in **one readonly transaction over all
five stores**. No asynchronous hashing or other awaits occur within the cursor
callbacks. A concurrent overlapping writer therefore cannot split this snapshot
across tables. Rows are retained as `{key: cursor.primaryKey, value: cursor.value}`
in increasing native IndexedDB primary-key order, without filtering.

The journal is native version 1, with exactly one object store `snapshots`, inline
key path `digest`, no auto-increment and no indexes. Existing incompatible journal
schemas fail closed. It is created only by actual capture, after source validation
and successful hashing. Saving uses `add`, never `put`. On `ConstraintError`, the
request error is prevented and the winning row is read within the same transaction.
That row must pass full validation and have the same canonical payload. Concurrent
same-content captures converge to one record without rewriting it.

Before creating any `readwrite` transaction, the database name must equal
`osborn_pa_legacy_migration_journal_v1`; otherwise a safe typed
`WRITE_TARGET_MISMATCH` error is thrown without beginning that transaction.
Write transactions request `{durability:'strict'}` and are awaited through
`oncomplete`. Unsupported transaction options fail rather than falling back to a
relaxed write. An add request succeeding is not sufficient. An error may occur
after a commit (for example, crypto failure during returned-envelope validation),
so a rejected capture does not always mean no record exists; retry is idempotent.
All owned connections close in `finally` and on `versionchange`. A blocked open
rejects immediately; any subsequent upgrade is aborted or late success is closed.

## Serialization and identity

The payload has exactly:

```js
{
  version: 1,
  source: {
    name: 'osborn_pa_local_v1',
    storageVersion: 10,
    stores: [/* sorted exact name/keyPath/autoIncrement/indexes descriptors */]
  },
  tables: {
    goals: [/* {key, value} records in native primary-key order */],
    knowledge: [], outbox: [], schedule: [], sync_state: []
  }
}
```

Store and index descriptors sort by name. Objects serialize with keys sorted by
JavaScript UTF-16 code-unit order, including integer-looking and `__proto__` keys.
Arrays preserve element order. There is no Unicode normalization. Strings use
JSON escaping, including well-formed escaping of lone UTF-16 surrogates. Numbers
use the JSON finite-number representation; negative zero is rejected.

The digest is lowercase hex SHA-256 of UTF-8 bytes of exactly:

```text
OSBORN-PA/legacy-migration-journal/payload/v1\n<stable-serialized-payload>
```

Here `\n` denotes one LF byte. The source schema, native storage version, primary
keys, all row fields, raw request strings, and sync watermarks participate. The
journal envelope version, summaries, timestamps, and caller data do not. Raw
request bodies remain strings; changing whitespace or property order *inside*
a JSON request string changes the digest even if parsing would produce an
equivalent object. Reordering actual object properties does not change it.

The supported delivered-value subset is null, booleans, strings, finite numbers
other than `-0`, dense ordinary arrays, and ordinary `Object.prototype` objects
with only own enumerable data properties and no symbols. Reject undefined,
non-finite numbers, dates, regular expressions, maps, sets, blobs, binary buffers,
typed arrays, DataViews, BigInt, functions, symbols, cycles, custom/null prototypes,
accessors, non-enumerable object properties, sparse arrays, or extra array
properties. Unsupported primary keys also reject the entire snapshot. Repeated
acyclic object references are represented by repeated JSON values; reference
identity is not part of the JSON evidence contract. No fields are dropped or
coerced. Unknown ordinary JSON fields/kinds are retained losslessly.

IndexedDB delivers one structured-clone value before JavaScript can inspect it.
The journal cannot cap that engine allocation or recover a prototype, descriptor,
or symbol already removed by structured cloning before storage/delivery. Its
subset checks apply to the delivered value. Tests inject normally unpersistable
features at that boundary to check rejection without invoking accessors.

## Resource limits

| Limit option | Default | Scope |
| --- | --- | --- |
| maxRows | 10,000 | All five source tables combined, also stored-payload validation |
| maxBytes | 8,388,608 (8 MiB) | Exact stable payload UTF-8 bytes, including schema, keys, JSON syntax and escaping |
| maxNodes | 500,000 | Payload nodes, counting values/containers and object property names |
| maxDepth | 64 | Payload root at depth 0; child values and property names add one; configurable maximum 256 |
| maxSnapshots | 100 | Total journal records collected by one list operation |
| maxListBytes | 67,108,864 (64 MiB) | Aggregate serialized envelopes collected during listing |
| maxListNodes | 1,000,000 | Aggregate envelope nodes collected during listing |

Options must be positive safe integers; unknown limit names fail. Limits apply to
read/list/compare as well as capture. Lowering limits can make previously saved
records unreadable under that factory. No limit truncates or returns a partial
result. `maxSnapshots` bounds listing, not the lifetime size of the journal; the
module does not garbage-collect evidence.

`listSummaries()` refuses the entire operation on `maxSnapshots`, `maxListBytes`
or `maxListNodes` exhaustion; it never returns a partial list. For an operator
encountering refusal: close the factory, review the applicable limits and resource
headroom, then reopen with explicitly raised limits only if resources allow.
Known digests can instead be read individually with `read(digest)`, subject to
the individual payload/envelope limits. Do not silently raise limits or evict old
evidence. Pagination and a reviewed prune/retention design remain activation
gates; neither is supplied by this task.

Capture accounts a shared budget from the empty payload/schema, then incrementally
accounts cursor entries and separators before retaining each row. String UTF-8
and escape costs are scanned against the remaining budget **before** allocating
an escaped JSON string. Array lengths and key counts are checked before building
child serialization. Final hashing revalidates the complete bounded payload.
The byte cap is a canonical-output bound, **not a heap budget**. Capture still
performs multiple serialization passes: cursor-entry budgeting, complete payload
validation, then envelope and payload revalidation. Recursive serialization
allocates nested child strings, prefixed fragments and joined parent strings;
structured clones, reflected key lists and UTF-8 encoding buffers also consume
memory. Fresh adds skip only the two redundant exact collision-comparison passes
when validated and candidate payload references are identical. Existing digest
collisions retain both exact comparison passes; full envelope/hash/tamper
validation is retained for every capture. Hash input additionally contains the
fixed domain prefix. Explicit `maxBytes` overrides remain available, always with
whole-operation refusal rather than truncation. Real mobile latency and peak
memory measurements remain an activation gate even with the lower default.
Envelope validation allows 16 KiB and 1,024 nodes beyond the payload budgets,
plus one wrapper depth, for metadata/summary. List collection separately bounds
aggregate envelopes before any asynchronous hash validation; every collected
entry must subsequently pass its individual payload/envelope limits.

## Validation and summaries

The stored envelope has exactly `version`, `digest`, `capturedAt`, `payload`, and
`summary`. Every read, list item, comparison, and capture collision validates the
entire envelope and payload, their versions, exact schema and semantic field sets,
primary key validity/order/inline-key agreement, timestamp and digest format,
resource limits, and recomputed digest. It derives counts from validated payload
and requires stored summary equality. Unknown semantic envelope fields, corrupt
rows or summaries, and malformed records reject the whole operation; list does
not skip bad records. Unknown fields *within legacy rows* remain valid evidence.

`summary` contains the uncertainty constants, `totalRows`, counts per table, and
`outbox` counts in fixed buckets:

- `statuses`: pending, in_flight, synced, dead, unknown.
- `entities`: knowledge, goals, schedule, unknown.
- `operations`: patch, create, delete, unknown.
- `classes`: completion-only, mixed, metadata, unknown.

The `unknown` bucket intentionally groups literal `unknown`, missing and
unrecognized values conservatively; it does not assert that those cases are
identical or establish ownership/history. Their original values remain in raw
evidence. Unknown values never become bucket names. Summaries and error messages contain no
request, URL, header, body, content, arbitrary row values, or primary keys.

Request classification examines only allowlisted entity/operation rows with an
object request and a nonempty object body. A string body is parsed **only for the
summary**, never for stored payload or hash. Malformed strings, nonobjects
(including null/arrays/scalars), missing/empty bodies, unknown entity/operation,
and raw body strings over 65,536 UTF-16 code units produce `unknown`.

Completion signatures are presence of `done`, `doneAt`, `done_at`, `status`, or
`work_status`, independent of their values. A body containing only those fields
is `completion-only`; one also containing other fields is `mixed`; a nonempty
object with none is `metadata`. These are conservative syntactic counts, not
assertions that an API will accept a patch. In particular, all `status` and
`work_status` values are flagged, not just `done`. Metadata also conveys no safety
or ownership guarantee.

Inspected local APIs at this baseline:

- `app/api/lib/services/goals.js` and `canonical-goals.js` recognize `done` and
  `doneAt`, with canonical `done_at` storage.
- `app/api/lib/services/canonical-schedule.js` maps `done` to `status` values
  `done`/`scheduled`; `completion-sync.js` also uses goal `done`/`todo` statuses.
- `packages/domain/src/values.js` allows goal statuses todo, in_progress, done,
  blocked, deferred, cancelled. Status-only changes can concern completion or
  reopening, so the classifier does not narrow them by value.
- The completion contracts expose `previous_work_status` and `reopened_from`
  metadata. `work_status` is included as a conservative signature, not a claim
  that the inspected legacy PATCH API accepts it. Other fields accompanying a
  completion signature, including preconditions and response metadata, make the
  request mixed.

## Error contract

Errors have name `LegacyMigrationJournalError`, a fixed `code`, and a message
identical to that code. Native exception messages/causes are never attached.
There are no row/key details or console logging.

| Code | Meaning |
| --- | --- |
| INVALID_OPTIONS | Invalid factory or limit configuration; owner/account options are not accepted |
| CLOSED | Terminal factory, including closure during pending open |
| INDEXEDDB_UNAVAILABLE | No usable native IndexedDB factory |
| OPEN_FAILED | Native open failure; never interpreted as empty/absent |
| OPEN_BLOCKED | Open signaled blocked; late results are closed/aborted |
| SCHEMA_MISMATCH | Incompatible source or journal native schema |
| WRITE_TARGET_MISMATCH | Readwrite target name differs from the dedicated journal; no transaction is created |
| TRANSACTION_FAILED | Request/transaction failure or abort other than a recognized quota failure |
| QUOTA_EXCEEDED | Native QuotaExceededError; no success before commit |
| DIGEST_FAILED | Missing/failed SHA-256 provider or malformed digest result |
| UNSUPPORTED_VALUE | Delivered/stored value is outside the supported subset |
| LIMIT_ROWS / LIMIT_BYTES / LIMIT_NODES / LIMIT_DEPTH / LIMIT_SNAPSHOTS | Entire operation exceeds its applicable budget |
| INVALID_DIGEST | Invalid read/compare digest argument |
| NOT_FOUND | Missing requested journal or snapshot |
| STORED_INVALID | Invalid envelope/payload structure, schema descriptor, timestamp, primary keys, or summary |
| HASH_MISMATCH | Recomputed payload digest disagrees with the stored digest |
| HASH_COLLISION | Existing entry validates under the same digest but canonical payload differs from the candidate |

The two-database gap remains: legacy writers can change data after the readonly
transaction and before/after journal commit. `compare: unchanged` is another
point-in-time observation, not proof writers stopped, account identity is known,
or apply is authorized. Both databases share origin storage and may be evicted
together. Content addressing detects accidental inconsistency; a malicious
same-origin actor can rewrite both content and hashes or timestamps. This is not
an authenticated owner record, protected backup, or migration writer fence.

## Verification

The Vitest suite uses `fake-indexeddb` native request/cursor/transaction APIs,
including an actual competing transaction, concurrent journal captures, abort
after successful add, exact schemas, absence, hash/serialization boundaries,
unknown histories, stored corruption, and strict commit completion. Quota errors,
blocked-open signals, and values that structured clone normally strips are
explicitly injected faults around real IndexedDB operations; these are not native
browser test claims.

The added correspondence test opens the real exported `getDb()` using isolated
Dexie/fake-indexeddb dependencies and the actual `DB_NAME`, `DB_VERSION` and
`STORES`. Capture succeeds with that production schema; a separate real Dexie
instance built from those exports with one extra index at the same version is
refused. Independently generated malformed native fixtures remain unchanged.
The production journal still imports no mutable legacy helpers.

RED was observed before module edits: seven new regressions failed for redundant
fresh serialization, the 8 MiB default, the write-target guard, accessor overrides
and symbol keys. A subsequent focused RED run caught the ignored non-enumerable
data override. The correspondence, injected digest-collision preservation and
top-level no-getter tests already passed as coverage of existing guarantees.

Run the focused regression command:

```sh
npm test --workspace apps/web -- __tests__/legacy-migration-journal.test.js __tests__/local-cache.test.js __tests__/outbox.test.js __tests__/outbox-heartbeat.test.js __tests__/completion-outbox.test.js __tests__/completion-outbox-v2.test.js
```

The source-closure run passed **333 tests across six files**, including all
**78 existing journal tests plus 11 added tests** (89 journal tests). Existing
collision-capture tamper checks remain intact, alongside the new forced digest
collision and fresh/existing serialization-pass regression. The actual 8 MiB
default is exercised with roughly 1.4 million NUL code units whose JSON escaping
expands sixfold; explicit raised-limit round-trip and lower-limit refusal verify
that no content is truncated. This is shim-based correctness evidence, not a
mobile performance measurement or a new independent model-review verdict.

The source and documentation changes are restricted to this module, its existing test
file, and this document. Existing consumers remain byte-identical.
