# Canonical legacy reader status: owner rollout

This bounded increment moves `/api/knowledge-read` to the service-only
`knowledge_legacy_reader_status(user, saved, event, status)` transaction. It
supports `read`, `unread`, `star`, `unstar`, `archive`, and `unarchive`.
Legacy auto-open/read is not completion: these commands never set
`completed_at`, progress, personal value, collection events, or heatmap counts.

## Prerequisites and rollout

1. Validate in a disposable environment with Node 22. The fixture runner accepts
   only `127.0.0.1:55439`, generates its own synthetic database, and drops that
   database afterward. It never loads application environment files or calls
   providers. Do not point it at production or use paid/provider calls.
2. Apply the existing foundation/reader commands, capture, legacy import,
   materialization, and `20260921010000_knowledge_legacy_write_fence.sql`
   migrations first. The existing `activity_events` contract from
   `scripts/migrations/0017-knowledge-action-loop.sql` is required, including
   `user_id`, `event_type`, `entity_type`, text `entity_id`, `source_channel`,
   `occurred_at` and `metadata`, plus its generated ID/time defaults. Missing
   schema fails the migration; activity insert errors abort the whole command.
3. Use the migration owner to apply
   `20260921030000_knowledge_reader_status.sql`. It is repeatable and activates no
   write fence. Inventory/import the owner's rows through the separately reviewed
   legacy import workflow first. Every command requires a concrete account,
   exactly one live canonical item with the same user/saved ID. If an import
   record exists, it must agree. New canonical captures need no fabricated import
   record; unmapped old rows still require the import workflow.
4. Configure `OWNER_USER_ID` and server service credentials, then deploy the API
   and retained UI/outbox together after parent DB/browser/cloud validation.
   Authentication uses the owner's session or private integration principal.
   Public inbox tokens, foreign sessions and missing owner configuration cannot
   write. `MULTI_TENANT_READS` does not govern this route.
5. Check the owner rollout for `CANONICAL_IMPORT_REQUIRED` and
   `LEGACY_READER_DRIFT` / `READER_MAPPING_CONFLICT` before expanding access. These need reconciliation,
   not a fallback direct write or an automatic hash reset.

## Requests and replay

PATCH bodies require `{ id, status, event_uuid }`. The UUID belongs to one user
intent; reuse it for retries, never for another saved row/status. Success retains
`{ ok, id, status }` and adds `event_uuid`, `changed`, `canonical` identity/path,
and `reader_state`. Offline cache metadata is refreshed on the next list/detail
fetch; receipts are not merged into newer optimistic UI state. A replay returns its historical receipt; do not use it to
replace newer UI state. Conflicting UUID reuse returns 409.

Old bodies without `event_uuid` return **426 READER_CLIENT_UPGRADE_REQUIRED**
before any database call. Stale external clients cannot write until upgraded.
The retained outbox persists a UUID for old pending/in-flight/dead entries before
sending. A transaction plus read-back verifies persistence; quota/write/read
failures prevent sending. This cannot retroactively prove whether a request to
the old, receipt-free endpoint ran before deployment; guarantees begin with the
first durably upgraded request.

New UI intents generate their UUID once using randomUUID or a secure
getRandomValues RFC4122-v4 fallback. Unavailable secure randomness or durable
queue failure shows a save-error message; no success is implied. Only an unattempted tail entry in the
same read/star/archive bucket can coalesce, taking the new intent's UUID.
`archive` and `unarchive` share a bucket. No coalescing crosses another same-item
intent because archive also affects read. Attempt markers survive recovery,
manual retry, reload and dead-letter transitions. Browser Web Locks serialize
reader-only replay/recovery across current tabs where available. Chromium 390/1440 verification covers lost responses, reload
and two-tab ordering using real IndexedDB; actual account/device acceptance
remains a rollout gate. Close stale tabs during rollout.

An ambiguous predecessor blocks later statuses for that item, even during
backoff or after its attempt budget is exhausted. A definite first-attempt 4xx
rejection can be discarded and does not block successors. A 4xx after an earlier
ambiguous delivery remains protected: the earlier attempt could have committed.
Newer intent durably supersedes old definitively rejected intent so manual retry
cannot resurrect it after the newer state (including after cache garbage collection).
Retry preserves request/UUID; unresolved ambiguous requests remain protected in
the error inspector. Schedule/goals replay happens outside the reader lock. A
busy lock skips promptly for a later replay; reader fetch has a bounded timeout
and treats timeout as ambiguous. Old unversioned queue entries are not coalesced
away during upgrade.
Nonretryable 4xx errors (except 408/429) stop automatic retries immediately and
retain the server error code. Ambiguous unresolved rows display a disabled
‘待确认’ discard action; they cannot silently disappear. Superseded rejected
requests cannot be retried and can be discarded.
Resolve the first command's schema/auth/import/drift problem and retry it; do
not manually delete/reorder its outbox rows to unblock successors. A dedicated
operator resolution flow is outside this increment.

## State and fingerprints

The RPC requires READ COMMITTED and sets a five-second lock timeout. Lock order
is account, saved row, then live mapped item. The account lock serializes UUID
reuse across different items. Projection, canonical reader state, receipt and
activity append commit together. Receipt table access (including direct writes)
is revoked from service_role; only the SECURITY DEFINER RPC exposes it.

First use imports the three saved status timestamps exactly once, preserving
existing opened/completed/progress values. Initialization provenance includes
saved ID, initialization time and the full PostgreSQL saved-row baseline hash.
Status initialization and mutations preserve canonical `row_version` and `opened_at`.
A new status-only reader row starts at version 0, so a canonical client that read
no row can still complete with expected version 0. The commands update disjoint
columns under the shared item lock. A no-op changes no timestamp or activity and
only records its receipt. Canonical progress/completion retains its own CAS checks.

Read/star/archive preserve their timestamps on repeated desired state. A new
archive sets read only if missing. Archive after a later unread restores the
read marker while preserving the original archive timestamp. Unarchive preserves read; unread preserves archive. Activity uses the
existing `knowledge.read`, `knowledge.unread`, `knowledge.starred`,
`knowledge.unstarred`, `knowledge.archived`, `knowledge.unarchived` strings and
the **legacy saved UUID** as `entity_id` for existing timelines.

The baseline hash never changes. A separate projection hash records the full
last projected saved row, including unknown/additive fields, as historical
evidence. Drift in the owned read/star/archive tuple rejects new commands even
for a no-op. Unrelated digest/title/body changes do not freeze reading and are
never overwritten by this command. These hashes do not approve fence activation. Replay returns the stored result without changing state.
Before initialization, current legacy metadata becomes the explicit new baseline;
the original import fingerprint remains untouched.

**Never rewrite `knowledge_legacy_import.source_hash` to pass activation.**
Original content, revisions, import evidence, capture epoch, queue, and canonical
item identity remain unchanged. The fence permit lists exactly `read_at`,
`starred_at`, `archived_at`; no other projection field may change.
A previously activated clean fence permits this RPC. After status mutations,
the existing full-row import-hash activation gate intentionally still rejects
activation. Separate metadata reconciliation, remaining old writers, queue
reconciliation and local materializer/host verification remain broader gates.
This migration is not evidence those gates passed.

## Validation and rollback

Focused local validation (no full suite/build/install, PostgreSQL or listeners):

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH npm test --workspace human-calendar -- \
  __tests__/knowledge-read.test.js \
  __tests__/knowledge-reader-status-outbox.test.js \
  __tests__/outbox.test.js __tests__/knowledge-reader-api.test.js
```

Parent/CI disposable PostgreSQL check (wired into `knowledge-reader.yml`):

```sh
PGHOST=127.0.0.1 PGPORT=55439 PGUSER=postgres \
  node apps/web/scripts/test-knowledge-reader-status-db.mjs
```

The DB script exercises migration twice, prerequisites, privileges/composite
FKs, all six statuses, receipts/no-op/bootstrap/drift, canonical version
isolation, concurrent deliveries/key reuse, real activity rollback, lock timeout,
active exact fence enforcement, immutable evidence and non-destructive rollback.
Parent also runs native IndexedDB/browser and full cloud CI. Local Vitest is not
proof of those integration gates.

Rollback with `supabase/rollbacks/20260921030000_knowledge_reader_status.sql`.
It revokes RPC access and leaves status columns, fingerprints and receipts intact.
Keep the upgraded API failing closed (503) and retain queued requests. Do not
restore the old direct-write route or drop replay evidence. Reapply the migration
to re-enable the command; old UUIDs remain replayable.

Real-browser fixture (synthetic HTTP, no external sites/accounts):

```sh
node apps/web/scripts/test-knowledge-reader-status-browser.mjs
```

Receipt ownership is bound to the canonical `(user_id,item_id)` foreign key.
The private command validates saved-row ownership and the live mapping on every
call; direct application-role receipt access is denied. `saved_url_id` records
the legacy request identity, not a dependency on a historical-import row.

## Caller and deletion boundaries

Repository source inventory for `/api/knowledge-read`: the retained knowledge
page calls `knowledgeReaderMutation`; outbox transports that request. No bot,
clipper or shortcut source in apps/packages/scripts calls the endpoint. External
untracked clients remain an explicit upgrade gate, not a proven absence.
`hdrs` includes NEXT_PUBLIC_INBOX_TOKEN when configured; auth checks the real
owner session first. Tests cover owner session plus that public header. The old
route already used privilegedAuth (public inbox bearer alone was rejected); its
old INBOX_TOKEN header comment was stale.

Receipts cascade only with their canonical item, matching knowledge_reader_event;
an index supports that ownership FK. Real PG deletion of a newly captured item
removes owned reader state/receipts and retains the legacy saved row. This adds
no workaround to old import/user NO ACTION constraints; full account deletion
and legacy data lifecycle remain separate gates. No production data is deleted.
