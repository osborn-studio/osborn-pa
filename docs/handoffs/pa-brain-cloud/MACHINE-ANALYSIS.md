# Cloud machine analysis: implementation contract

The owner requested automatic processing of the IMA collection with DeepSeek,
followed by reading in PA. A machine analysis is an unreviewed derived artifact.
It must not impersonate an accepted owner revision, independent research baseline,
reading decision, factual audit or verified monetary cost.

PA owns canonical source identity. Jobs pin an existing owned immutable content
revision and its exact body hash. Source export and result display revalidate the
current saved-item mapping, ownership, removal state, capture epoch and body.
A changed source is held; no old result is used as a fallback. Enqueue requires
an explicit owner authorization for the selected source pins and external model.
Unknown/missing source bodies and unsupported records remain visible exceptions.

The new channel is additive and does not activate or weaken historical local-only
S1/S3 grants, the accepted-baseline Reader bridge or the legacy capture write fence.
It writes its own job, authorization, result and feedback records; it never rewrites
saved originals, canonical revisions, translations, summaries or owner decisions.

## Transport and recovery

An owner-authorized control endpoint enqueues one source per request; operators use bounded batches of at most 20 requests. A separate
private worker token grants only claim, one-time execution start, result submission and feedback delivery for
that owner and those jobs. The public inbox token is never sufficient. Browser
feedback requires a real session; a worker cannot impersonate that session.

A stable claim request ID is persisted before delivery. Retrying it resolves the
same job, never claims a second one. Claimed work is not automatically re-leased
when a timer expires. Brain's durable model-dispatch fence governs model replay;
unknown model outcomes cannot be retried implicitly. Publication uses a stable
result digest and first-writer receipt, then rechecks source pins. An acknowledged
publication requires a verified receipt, not merely an HTTP request that was sent.

The cloud worker retains private networking. Fixed-purpose Unix egress handles
only reviewed upstream endpoints, with separate scoped credentials. Source and
result queues are durable and bounded; processing concurrency is one. The Mac
collector preserves IMA originals and uses PA's ingest entry point for new items.

## Acceptance gates

- Source/policy isolation, stale-source rejection, immutable results, CAS feedback,
  duplicate and lost-response recovery covered by actual PostgreSQL tests.
- Provider framing, quote resolution and result validation covered by generated
  fixtures and an actual bounded DeepSeek canary.
- Real browser verifies unreviewed labels, exact citations, article switching,
  session errors and durable user feedback without fabricating a decision.
- Cloud activation preserves Brain CPU/memory/network/storage restrictions and
  does not restart or change any existing Daoplatform service.
- One actual PA → cloud Brain → PA return succeeds before bulk scheduling.
- Full inventory distinguishes scheduled, completed, failed, held and unsupported;
  collector success is not processing completion and AI output is not user review.

This document is a contract for work in progress, not deployment evidence.

## Implemented PA slice (2026-09-23)

The additive `20260923180000_brain_machine_analysis.sql` migration provides source
pins, explicit per-article grants, durable assigned claims,
immutable results, CAS feedback and acknowledged feedback outbox delivery. It uses
the existing canonical foundation/backfill tables. It does not need the local-only
Reader bridge to be enabled. A private schema has no direct service-role table
access; only the fixed service RPC is executable. Public/session roles cannot call it.

`/api/brain-machine` is owner-scoped and rejects the public inbox credential.
Enqueue allows a real owner session or the private owner integration credential;
feedback requires an actual session. `/api/brain-machine-worker` uses a separate
private `BRAIN_MACHINE_WORKER_TOKEN` and exposes only claim/job/publish/report/feedback
transport. No model call is made by Vercel. Requests are closed JSON, bounded and
origin checked. Publication validates exact UTF-8 quotes and unreviewed semantics
at both application and database boundaries. The worker credential identifies a
trusted worker, not a cryptographic proof of model execution; private upstream
receipts remain part of cloud acceptance evidence.

Both routes ship dark behind `BRAIN_MACHINE_ENABLED=owner`. Reader display requires
`NEXT_PUBLIC_BRAIN_MACHINE_ENABLED=on` at build time. Never give the worker token a
`NEXT_PUBLIC_` name or reuse the public inbox/private integration token. Existing
PA bridge deployment/acceptance flags remain unchanged.

Processing authorization expires seven days after enqueue; this does not expire an
already published analysis. Revocation hides content and stops further processing.
Already recorded feedback contains only owner decision metadata, not article text;
its delivery/acknowledgement remains available after processing expiry or revocation.
Exact immutable publish-receipt replay also remains available, returning no content.
Source removal, capture epoch, workspace/mapping change, unresolved identity and
changed original body deny fresh processing and content display. Capture epoch is
an account fencing generation, not a per-article counter. The Reader never
substitutes another revision, and hashes the displayed original before showing or
authorizing an analysis.

Each consent request carries a durable `authorization_id`. Replaying it cannot
reauthorize revoked work. A genuinely new owner consent can schedule another job
after a held/failed/revoked job; the UI warns of possible additional model calls.
The worker reports a bounded terminal error, including `outcome_unknown`, without
releasing a paid dispatch for automatic retry. A worker must persist its claim ID
before requesting work. A lost worker journal requires explicit operator recovery;
there is deliberately no timed reclaim that could duplicate an unknown paid call.
Feedback is plain user evaluation of the analysis; it does not promote model output
to an accepted research baseline. PA storage and Brain acknowledgement are distinct
visible states. No feedback is generated merely by opening or reloading an article.

The local PostgreSQL test uses only a disposable database at 127.0.0.1:55439 and
checks concurrent request replay, source/owner isolation, expiry, epoch changes,
immutable publication, CAS feedback, first-writer acknowledgements, original-data
preservation and rollback retention. The real Chromium test uses the retained
ReadingPanel with synthetic endpoints at widths 320/768/1024/1440, including exact
citations, delayed article switching, lost feedback response, reload and session denial.

Rollback first disables both flags, then revokes the RPC with the matching rollback
SQL. It preserves all machine evidence. Re-enabling requires a deliberate reviewed
`GRANT EXECUTE` and acceptance checks; do not drop the private tables.

## Still required before production enablement

The cloud claim/publish adapter, fixed PA egress credential transport, one actual
cross-host canary and corpus scheduling are not supplied by this PA slice. No
production migration or feature flag has been applied by these local tests. The
IMA collector inventory remains separate from processed/returned/owner-reviewed
counts. Old legacy-queue/write-fence cutover work remains outstanding.

Analysis status reads currently share the short account-row serialization used by mutations. This
keeps source locking simple but may cause a temporary unavailable response during
a concurrent import; the channel promises bounded sequential work, not high
throughput. Requests and UI operations time out, and reload remains available.

Canonical article text uses a separate `reader_source` projection: one read-only
MVCC snapshot, no account locks, job updates or model size/eligibility gate. Long
articles remain readable even when ineligible for model processing. New captures
read the exact current revision, never the legacy placeholder. If that projection
is unavailable, the Reader receives an explicit unavailable state and does not
substitute a summary or placeholder as the original. Responses are private/no-store.
The database test holds an account write lock concurrently and verifies the reader
still completes without waiting or changing any job state.

Execution starts are independently fenced in PA by a first-writer execution UUID. Brain persists its running marker before requesting start and never re-enters it after restart. Restoring a pre-start Brain backup generates a different execution ID, which PA rejects. Restoring or rewinding PA itself requires pausing the worker and explicitly fencing old grants before reactivation. Empty polls bind no job and reuse one claim ID until work exists; assigned claims remain immutable.
