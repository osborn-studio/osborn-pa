# Knowledge merge planner contract v1

`planKnowledgeMerge(snapshot)` in `apps/web/app/api/lib/knowledge/merge-planner.js`
is a synchronous, pure, bounded review planner. It returns plain JSON and performs
no database, network, CLI, file, clock, random-ID, or write operations. Its only
imports are Node SHA-256 and the existing conservative capture URL normalizer.
This is the first bounded R41 increment; the full R41 migration and R44 remain
separate. This artifact cannot apply a migration or establish a safe online cutover.

## Input boundary

The caller supplies this **normalized envelope**, not actual `saved_urls` rows:

```js
{
  contractVersion: 1,
  watermark: { kind: 'frozen_snapshot', token: 'adapter-owned-token' },
  records: [{
    userId: 'owner', workspaceId: 'space', sourceTable: 'legacy',
    legacyId: 'old-id', sourceVersion: 'adapter-stable-row-version',
    raw: { /* complete original JSON, including unknown future fields */ },
    facts: {
      identity: { kind: 'url', value: 'https://example.com/article', resolution: 'resolved' },
      tags: [], starred: null, archived: null, annotations: [], revisions: [],
      progress: [], caches: [], feedback: [], references: [], legacyReadAt: null,
      current: null
    }
  }]
}
```

All shown fields are required. `watermark.kind` is `frozen_snapshot` or
`change_log`; its token is a nonempty opaque string. The maximum is 5,000 records;
zero is valid. To bound in-memory traversal, v1 also limits the entire envelope to
64 MiB of canonical JSON, 1,000,000 JSON nodes and 100 nested container levels.
Oversize inputs are rejected, never truncated. Splitting a snapshot is a future
adapter concern: independent chunks cannot establish cross-chunk reconciliation.

All IDs, sourceTable, sourceVersion, platform, language, engine, phase, version,
and reference kind are nonempty opaque strings (whitespace-only is rejected;
otherwise strings are preserved exactly). UUID validation belongs to the future
adapter. The compound legacy tuple is `(userId, workspaceId, sourceTable,
legacyId)`; duplicate tuples are invalid even with identical bodies.

`raw` is any plain JSON value. All nested values must survive JSON roundtrip
losslessly: null, boolean, strings, finite numbers other than negative zero,
dense arrays and plain objects with enumerable own string data properties.
Null-prototype objects are accepted as JSON objects. Dates, classes, accessors
(including nonenumerable ones), undefined, sparse arrays, extra array properties,
NaN, Infinity, BigInt, functions, symbols, cycles and hidden properties are
rejected. Shared acyclic objects are accepted and cloned. No getters or `toJSON`
hooks are invoked. JSON strings, including escaped UTF-16 code units, are retained.
Unknown fields are rejected at every normalized object boundary except inside
`raw`, annotation objects, reference additional fields, and arbitrary JSON
payloads (`value`, `payload`, `anchor`).

Every facts field is required:

| Field | Shape |
| --- | --- |
| identity | null; `{kind:'url', value:string, resolution:'resolved'\|'pending'}`; or `{kind:'platform_id', platform, value}` |
| tags | array of strings, including empty display strings |
| starred, archived | boolean or null |
| annotations | array of JSON objects with nonempty `id`; all other JSON fields retained |
| revisions | `{id, body:string, format:'markdown'\|'text'\|'html', completeness:'verified_complete'\|'partial'\|'unknown', evidenceRank:integer 0..100}` |
| progress | `{id, revisionId, anchor:JSON object\|null, anchorValid:boolean, confirmedAt:UTC timestamp\|null, value:JSON}` |
| caches | `{id, revisionId, language, engine, kind:'translation'\|'tts', payload:JSON}` |
| feedback | `{id, phase, version, confirmedAt:UTC timestamp\|null, value:JSON}` |
| references | `{id, kind, legacyTarget:{sourceTable,legacyId}, ...additional JSON fields}` |
| legacyReadAt | string or null, retained verbatim as history only |
| current | null or `{canonicalId, revisionId, verified:boolean}` |

Duplicate IDs within one origin's same collection are invalid. Across origins
or different collections they are valid. Timestamps use exactly
`YYYY-MM-DDTHH:mm:ss[.S|.SS|.SSS]Z`, a valid Gregorian date/time (years 0001–9999).
Offsets, leap seconds, impossible dates, and finer precision are rejected.

Failures throw `Error` with `code: 'INVALID_MERGE_SNAPSHOT'` and a fixed diagnostic
message. Errors include no caller payload, identifier, URL, body or property name.

## Trust and schema context

A **future validated legacy adapter** must derive facts from actual schema and
authenticate owner, workspace and provenance. The existing foundation migration
`supabase/migrations/20260913160000_knowledge_foundation.sql` distinguishes
immutable revisions, canonical current revision, reader state, feedback and
explicit collection receipts/events. This normalized contract is deliberately
not a direct projection or writer for those tables. Actual ownership/UUID checks,
legacy field mappings, extraction evidence, current-pointer provenance, source
version acquisition, and complete snapshot/change-log capture are not implemented.
Caller-supplied ranks, `verified_complete`, `verified`, and anchor validity are
**not verified by this pure function**. They are adapter claims used for review.
A supplied watermark cannot prove capture completeness, writer fencing, replay
coverage, transaction consistency or safe online cutover.

## Stable JSON output

`plannerVersion` is `knowledge-merge-planner-v1`. Any semantic/hash contract change
requires a new version. Output fields are:

- `mode:'dry_run'`, `applied:false`, `applyReady:false`, `plannerVersion`.
- `watermark:{kind,token,verification:'unverified_adapter_claim'}`.
- `blockers`: always `LEGACY_ADAPTER_REQUIRED`, `WATERMARK_VERIFICATION_REQUIRED`,
  `APPLY_AND_RESUME_NOT_IMPLEMENTED` (even for empty, conflict-free input).
- `sourceCount`, `groupCount`, `preservedSourceCount`, `lostSourceCount`.
- `sourceFingerprint`: SHA-256 of canonical JSON
  `[plannerVersion,'snapshot',normalizedEnvelope]`, with records sorted by tuple.
- `groups`: sorted lexicographically by `groupKey`.
- `aliases`: one per legacy tuple, sorted by tuple, each
  `{origin,groupKey,sourceVersion,snapshotHash,raw}`. `origin` always has exactly
  `{userId,workspaceId,sourceTable,legacyId}`.
- `conflicts`: ordered by group key then deterministic decision traversal; each
  `{code,groupKey,origins:[origin,...]}`. No bodies or payloads appear here.
- `reconciliation`: `{totals,bySource:[{origin,counts}]}`. Each count is
  `{input,preserved,lost}` for `sourceSnapshots`, `rawSnapshots`, `aliases`,
  `history`, `tags`, `annotations`, `revisions`, `progress`, `caches`, `feedback`,
  `references`. Counts come from retained collections and distinct source tuples,
  with computed assertions requiring equality and zero loss before returning.

A group has `groupKey`, `scope:{userId,workspaceId}`, `identity`, `sources`,
`history`, `tags`, `tagIndex`, `starred`, `archived`, `annotations`, `revisions`,
`progress`, `caches`, `cacheIndex`, `feedback`, `feedbackIndex`, `references`,
`canonicalTarget`, `current`, `selectedProgress`, `progressRelocationCandidates`,
`collectionEvents:[]`, `readCompletions:[]`, `manualIntent:'unknown'`.

Each source is `{origin,sourceVersion,snapshotHash,snapshot}` where `snapshot` is
the entire original normalized record. The source's snapshot hash is SHA-256 of
canonical JSON `[plannerVersion,'record',record]`. Every original raw JSON value
is present both in its source snapshot and alias. History entries are
`{origin,starred,archived,legacyReadAt,current}`.

Retained collections use `{origin,value}` wrappers so arbitrary business-object
fields cannot overwrite planner metadata. `value` is the original entry. Tags
also include `key`; revisions also include `bodyHash`; references also include
`targetGroupKey` (null when unresolved). Every entry remains, including byte-equal
entries from different origins. Arrays within a source keep their input order.
A selection pointer is `{origin,id}`; it always names one retained entry.

Canonical JSON recursively sorts object keys using JavaScript UTF-16 lexical
order, preserves array order, and JSON-encodes scalars. SHA-256 uses UTF-8 of that
encoding and lowercase hex. `bodyHash` hashes canonical JSON of the body string
(including JSON quotes), avoiding replacement collisions for lone surrogates.
Records sort lexicographically by each tuple component, without locale collation.
Record permutations and object key permutations produce byte-identical output;
source collection order is significant. Input remains untouched and output has
no object references into input. Output object occurrences are independently
cloned as well: editing a review projection or alias cannot alter its preserved
source snapshot or other projections. No timestamp or runtime randomness enters output.

## Identity and decisions

Group keys hash canonical JSON `[plannerVersion,'group',scope,identity]`.
Resolved URL identity is `{kind:'url',value:normalizeCaptureUrl(value)}`. Only the
existing normalizer strips fragments and its explicit UTM fields; query order,
other signed parameters, case-sensitive paths and trailing slashes remain.
Invalid URLs are invalid input; pending valid URLs remain unresolved even if the
same normalized URL is present. Platform identity is `{kind:'platform_id',
platform,value}` with exact opaque case-sensitive strings. Null/pending identity
becomes `{kind:'unresolved',origin}` and produces `IDENTITY_UNRESOLVED`. Titles,
bodies and unresolved URLs never establish equivalence. Scope is always both
user and workspace. Group keys are planning keys, **not canonical UUIDs**; this
function proposes no row IDs.

Tags use `NFKC`, trim, and locale-independent JavaScript `toLowerCase()` for keys
(not full Unicode case folding). `tags` retains each display occurrence/origin;
`tagIndex` groups `{key,displays:[distinct original strings]}` in lexical order.
Starred is true if any true, false only if all false, otherwise null. Archived is
false if any false, true only if all true, otherwise null.

`canonicalTarget` is the sole proposed canonicalId, or null if none/conflicting.
Multiple IDs yield `CANONICAL_TARGET_CONFLICT` and no current selection. All
current claims must resolve to a same-origin known revision. A missing claim
reference yields `CURRENT_REFERENCE_UNRESOLVED` and blocks current selection.
Verified current claims protect the existing current: they must agree on
canonicalId and exact origin-scoped revision identity. Multiple protected scoped
pointers are ambiguous even if their local IDs or bytes match; they yield
`CURRENT_REFERENCE_UNRESOLVED`. A single unambiguous protected current wins even
with lower rank or partial completeness, without asserting that it is complete.
Unverified claims never protect a revision. `current` is null or
`{canonicalId:canonicalTarget,revision:{origin,id},basis:'protected_existing'|
'verified_complete'}`. No unknown revision bytes are invented.

Without protection, only `verified_complete` candidates qualify, at maximum
`evidenceRank`. Differing body hashes **or formats** among that rank produce
`CURRENT_REVISION_CONFLICT` and null. Equal bytes and format select the first
candidate by origin tuple then revision ID; all originals stay retained. No
eligible candidate produces `NO_VERIFIED_CURRENT`. Partial/unknown revisions are
never promoted by rank.

Progress requires confirmed time, nonnull anchor, `anchorValid:true`, and a known
same-origin revision matching the selected exact revision pointer. Select the
latest time; tied latest time with different value or anchor yields
`PROGRESS_CONFLICT` and null. Equal payloads pick the first pointer by origin/ID.
Unknown revision pointers yield `PROGRESS_REFERENCE_UNRESOLVED`. All entries off
the selected revision (all entries when no current exists) are listed as pointers
in `progressRelocationCandidates`; they are not automatically relocated. Invalid
anchors and unconfirmed entries remain history and are never repaired.

`cacheIndex` is sorted by collision-safe canonical JSON keys. Each bucket is
`{key:{origin,revisionId,language,engine,kind},revisionResolved,entries:[pointer]}`.
Different payloads in one bucket yield `CACHE_CONFLICT`; equal payloads still
remain individually retained. Missing same-origin revisions yield
`CACHE_REFERENCE_UNRESOLVED`; caches are never reassigned to another revision.

`feedbackIndex` is sorted by exact `(phase,version)` tuples, each bucket
`{phase,version,entries:[pointer],latest:pointer|null}`. Any null time or any
same-time different value anywhere in the bucket yields `FEEDBACK_CONFLICT` and
no latest (even when a later unambiguous value exists). Otherwise latest means
latest confirmed instant, never highest score; equal values at the latest time
use a deterministic pointer representative.

References resolve legacyTarget against aliases within the reference origin's
user and workspace. Missing targets yield `REFERENCE_UNRESOLVED`; the full
business object and target remain. Goals/tasks/references are never deleted.
Legacy `read_at` strings are history only, never read completion. There are zero
collection-event/read-completion proposals, no fabricated heatmap history, and
manual intent always remains unknown.


## Host identity correction

URL identity strings must be well-formed Unicode and contain no NUL before URL normalization, for both resolved and pending claims. Otherwise WHATWG URL can replace an unpaired surrogate with U+FFFD and incorrectly merge it with a different, valid URL. This matches the capture text boundary. Valid U+FFFD URLs remain accepted; arbitrary legacy raw JSON strings remain losslessly preserved and can be retained with unresolved identity. Parent reproduced the collision before the correction; six negative cases failed before the source change and two positive controls preserve the intended boundary. Fable source audit remains pending quota. No legacy adapter, DB apply or production migration is implemented.


## Executed source evidence — 2026-09-14

Final source `e8433e47300c46c67d7943a614731b9799fe061b` contains51 planner cases. Both actual osstack iterations (implementation and host URL correction) succeeded. Parent Node22.22.1 full Web suite passed158 files/2,477 tests. The original missing-module test failure was scaffolding; the later six malformed URL failures are meaningful regression RED evidence. The independent collision probe now passes. See [exact-source evidence](evidence/knowledge-merge-planner.json).

Fable5.1 source audit is pending its reported session-quota reset; no PASS is claimed. This pure module does not prove real database or migration behavior. Current saved_urls has no reliable modification watermark; its legacy archive action also writes read_at, and translation can overwrite content. Future adapters must preserve that uncertainty. Foundation aliases lack workspace in their primary key, and foundation revisions also admit transcript/image_text: do not coerce those contracts or assume this planner can directly apply its groups. A verified adapter, watermark strategy, resume/apply implementation and separate full/delta reconciliation are still required.


## Fable source audit closure — 2026-09-15 UTC

Actual `claude-fable-5-1` returned **PASS** for runtime `e8433e47300c46c67d7943a614731b9799fe061b` within the bounded scope. Earlier pending/conditional notes above are historical and superseded for this source audit only. See [full review and host closure](evidence/knowledge-merge-planner-fable-review.json).

Low-severity hardening notes are recorded in the review and remain bounded follow-ups: pre-stringify allocation budget, Proxy-trap documentation, narrow internal-error translation, timestamp-engine portability and explicit URL whitespace equivalence. No source adapter or apply path is enabled; raw and uncertain data remain preserved.
