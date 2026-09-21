# Source-bound goal confirmation and recovery

The old `POST /api/knowledge-actionize` `create_goal` branch returns 409
`GOAL_CONFIRMATION_REQUIRED` before any repository call. Other action branches,
calendar, boards and workbench remain unchanged. Their transaction/ownership
hardening is separate work. No new task store or completion implementation exists.
Later goal completion must use the existing life completion command.

## Authority and transaction

Apply `20260921050000_knowledge_goal_command.sql` only after the existing canonical
capture, import, write-fence and action-loop schemas, plus actual owned goals.
Missing tables/columns/helpers fail closed. SQL pins derive from the canonical
current revision, never from `articles_queue`, display text, or a client body.
Imported original revisions are usable as partial/unverified evidence; this does
not claim trusted extraction or full reading. Bodyless captures cannot actionize.
A new capture need not have an import row; an optional import must agree with the
owner's unique saved-to-item mapping. Removed/conflicting mappings fail closed.

Both RPCs lock account -> owned saved row -> canonical item -> owned review;
confirmation then reads receipt/locks an optional owned parent goal and inserts.
The review must be knowledge/saved_url and reference this exact owned saved row.
The pin contains item UUID, revision UUID, exact body SHA-256, capture epoch as a
string, and a hash of the complete review draft. The exact selected quote, if
present, must occur in the pinned body without trimming or normalization.

One transaction inserts the existing `goals` row and `knowledge_action_links`,
projects only `saved_urls.action_state/actionized_at` through the exact private
write-fence permit, resolves the review, appends activity and stores a receipt.
It never edits source body, import source_hash, queue, capture epoch or collection
history. The receipt `(user_id,intent_uuid)` binds the full normalized payload;
reuse with different content conflicts. Unique `(user_id,review_id)` and the
locked review status also prevent two distinct intents resolving the same draft.
A matching receipt returns the original goal/link without another activity.
Replay still requires live ownership, source mapping/body availability and rollout
access; after epoch/review changes, it acknowledges historical success, not a new
write. It never silently updates the pin. Review reopening does not erase its
receipt or allow another confirmation of that review identity.

Receipt rows have deny-all RLS and no application-role table privileges. RPCs are
service-only SECURITY DEFINER with an empty search_path. Retained receipt foreign
keys intentionally prevent hard deletion of referenced canonical items; soft
removal works. Hard deletion/account erasure policy is separate follow-up.

## Endpoint and rollout

`POST /api/knowledge-goal` requires a real Supabase session. Public inbox, cron,
private integration token and owner fallback cannot authorize this endpoint.
Both gates default off: environment `KNOWLEDGE_GOAL_COMMAND=owner` with exact
`OWNER_USER_ID`, and that existing capture account's `goal_command_enabled=true`.
Migration/reapply never enables accounts. Changing flags is a separate host rollout
operation after PG and review gates, not something the request provisions.

Requests require exact application/json media type, matching Origin and no
cross-site Fetch Metadata. Headers and streamed body have a 5-second read deadline
and a 32768-byte cap, with closed keys, UUIDs and strict field validation. A real
deployed proxy/browser Origin round trip remains a rollout gate; local Request
fixtures alone do not prove proxy reconstruction. Errors contain stable codes, no source text, SQL details or logging.
No database RPC/schema failure falls back to old writes.

Preflight (read/lock only):

```json
{"operation":"preflight","knowledge_id":"<saved UUID>","review_id":"<review UUID>"}
```

Response: `{pin, source, review_status}`. `source` contains canonical ID/path/URL,
title, extraction state and extractor version, not original body. Use the existing
canonical reader for body display. Do not fetch/replace pins automatically after
an error. Confirm only after the user has reviewed that source and goal:

```json
{
  "operation":"confirm",
  "knowledge_id":"<saved UUID>",
  "review_id":"<review UUID>",
  "intent_uuid":"<persisted UUID>",
  "confirmed":true,
  "pin":{"item_id":"<item UUID>","revision_id":"<revision UUID>","body_hash":"<64 hex>","capture_epoch":"1","review_hash":"<64 hex>"},
  "goal":{"text":"Follow up","column":"this_week","clientColumnIntent":"this_week","note":"Reason"},
  "selected_quote":"exact optional quote from the pinned original"
}
```

Goal field names and response use `normalizeGoalCreatePayload` / `rowToWireFormat`:
`text`, `column` (default today), `clientColumnIntent`, `status`, `note`, target/due/
schedule dates, timezone, rollover/priority and owned parentGoalId. The source is
fixed to knowledge. No new `title`, `date`, `horizon` or alternate task contract.
All nine boards remain valid: inbox, today, tomorrow, this_week, next_week,
this_month, next_month, this_year, lifetime. Existing canonical status defaults and
completion semantics are preserved; confirmation is not a completion command.
Omitted optional goal fields preserve actual database defaults. Explicit optional
fields update the inserted row within the same transaction; no optional fields
means no extra UPDATE. Real-PG coverage changes defaults, checks the original
updated_at trigger, and installs a rejecting UPDATE trigger to prove that path.

Success: `{ok,intent_uuid,goal:<existing wire shape>,link}`. Stable failures:
400 INVALID_GOAL_COMMAND, 401 UNAUTHORIZED, 403 GOAL_COMMAND_DISABLED /
GOAL_ORIGIN_REJECTED, 408 INVALID_GOAL_COMMAND (body deadline or abort),
404 GOAL_NOT_FOUND; 409 GOAL_SOURCE_REQUIRED / GOAL_MAPPING_CONFLICT /
GOAL_SOURCE_STALE / GOAL_QUOTE_MISMATCH / GOAL_REVIEW_RESOLVED /
IDEMPOTENCY_CONFLICT; 503 GOAL_COMMAND_UNAVAILABLE (schema, lock timeout, transport
or unexpected failure). Oversized requests return 413 INVALID_GOAL_COMMAND.

## Bounded goal UI and recovery

`ReviewActionMenu` now routes only `create_goal` through explicit prepare → preview
→ confirm on `/api/knowledge-goal`. The preview shows source title, partial /
unverified extraction status, a canonical reader deep link, editable title, all
nine existing horizons and an optional exact user-pasted quote. It never generates
a quote, creates on mount, or rebases the source pin after a failure. The reader
can display a newer revision; the preview explicitly warns that the pin is fixed.
Prefill is bounded to 500 UTF-16 units without splitting a surrogate pair. Submit
validation matches the HTTP JavaScript `string.length` limit (including non-BMP
text), rejects empty/invalid text, and preserves user-entered whitespace and quote
bytes. Other actions on untouched rows retain their actionize endpoint/payloads.

`ReviewQueue` first loads the authenticated queue's `user_id`, including an empty
queue. There is no environment/browser-cache owner fallback. An account-and-lane-keyed
child owns the UI and aborts/discards late work on unmount; existing AppShell
account changes unmount the queue. Pending records appear independently of open
review rows, so a committed goal with a lost response remains recoverable after
reload even when the review has disappeared. Execution-lane PATCH failures are
visible, pending buttons are disabled, and PATCH requests use no-store.

The isolated native IndexedDB `pa-review-goal-intents-v1` store keys records by
`[current origin, authenticated user ID, review ID]`. An atomic read/write
transaction reserves the review with a crypto UUID and exact frozen request
before the first confirm POST. A competing tab cannot overwrite it or send its
new draft. Storage failure sends no confirm request. Manual retry uses the exact
stored request and UUID; reload only reads. Immediately before sending, an atomic
transaction rereads durable payload/state and clears any earlier failure. An old
tab cannot knowingly retry an archived, confirmed or replaced intent. A 30-second network timeout exposes
uncertainty without automatically retrying. Receipt validation checks intent,
owner, saved source and goal/link identity. The receipt and original payload are
retained together after a committed acknowledgment transaction; no pending record
is deleted. A failed receipt-storage write remains uncertain and retryable.

Failures preserve frozen evidence. Only `GOAL_SOURCE_STALE` and
`GOAL_QUOTE_MISMATCH` permit an explicit **archive** decision: those errors occur
after both same-intent and review receipt lookups. Archival atomically marks the
record without deleting payload, source or failure. It sends nothing and allocates
no UUID. A separate user click prepares a fresh preview; a further confirmation
reserves a new intent against the exact archived UUID. Reservation atomically
retains the complete archived record in a history array. Multiple archive cycles
retain all earlier evidence; recovery details expose that history after success.
Competing reservations cannot overwrite another tab's pending/confirmed intent.

Archived records cannot be retried. They allow fresh **goals only**; legacy
calendar/corpus/Radar/archive actions stay blocked for that row because a request
already in flight from an old tab could still commit. The server's unique review
receipt prevents duplicate goals across old/new intents. The durable reread is
not a network lock: the already-inflight race is fenced server-side. Untouched
rows retain their generic actions. Confirmed and uncertain records cannot restart.
`GOAL_SOURCE_REQUIRED`, removed/not-found, mapping conflict, review resolved,
idempotency conflict, and unknown failures remain uncertain with no fresh-UUID
affordance. In particular `source()` can raise SOURCE_REQUIRED **before** receipt
lookup; it does not prove non-creation. This UI does not solve receipt lookup after
source removal, which still requires live source/ownership and rollout flags.
Local evidence has no app-driven deletion, but cannot survive clearing site data
and is not cross-device backup.

Focused UI/storage verification (run from repository root):

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH npm test --workspace human-calendar -- --run __tests__/review-goal-intents.test.js __tests__/review-goal-ui.test.jsx __tests__/review-view-model.test.js __tests__/review-module.test.js
PATH=/opt/homebrew/opt/node@22/bin:$PATH node apps/web/scripts/test-review-goal-browser.mjs
```

The second command is the parent's host browser gate; the UI agent did not execute
it. It bundles the **actual ReviewQueue**, uses native Chromium/IndexedDB and an
isolated synthetic loopback HTTP server, and blocks off-origin requests. It covers
390/1440 layouts, prepare/edit/confirm, exact optional quote, storage failure with
no confirm POST, lost commit → removed review → full reload → independent recovery
→ same-request manual retry → one synthetic goal/activity, competing tabs,
stale/quote explicit archive → separate preparation → fresh confirmation with
retained history, removed/required source blocking, UTF-16 title validation and
delayed queue/preflight/confirm after account unmount. The lost-response case keeps
real socket destruction: Chromium/interception can replay transport requests, so
it snapshots the command count immediately before reload and verifies reload adds
none. Every transported confirm must have identical bytes and UUID, with exactly
one synthetic goal/activity.
The fixture does not prove SQL atomicity or production auth; use the separate real
PG gate. CI runs it immediately after goal DB validation. Evidence is written to
`artifacts/knowledge-reader/review-goal/` (override `REVIEW_GOAL_UI_EVIDENCE`).

## Host verification and containment

Run from repository root with the separately installed Node 22/dependencies:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH npm test --workspace human-calendar -- --run __tests__/knowledge-goal-command.test.js __tests__/knowledge-actionize.service.test.js __tests__/canonical-goals-scope.test.js __tests__/review-queue.service.test.js __tests__/knowledge-action-contracts.test.js
PATH=/opt/homebrew/opt/node@22/bin:$PATH node apps/web/scripts/test-knowledge-goal-db.mjs
```

The second command requires disposable PostgreSQL at 127.0.0.1:55439 and psql on
PATH; optional PGUSER is only the local administrator. It creates and drops a
random template0 database, strips PG/application database env, and uses existing
catalog fixtures and actual migrations. CI has the same dedicated PG entry.
This harness must pass before rollout; unit mocks are only API contract tests.
The implementing agent did not run PG, browser, full suite/build, install,
network/model calls, commit, push, deploy or production database operations.

Harness coverage: real rollback after goal/link/activity (receipt trigger fails),
foreign review/source/parent, stale source/review/epoch, payload conflict, duplicate
clicks, competing tabs, lost response, bounded lock timeout and same-intent retry,
new captures vs imports, link-only placeholder rejection, exact enabled fence,
immutable original/import/queue evidence, nine horizons, missing schema,
service-only privileges and containment retention.

Contain with `supabase/rollbacks/20260921050000_knowledge_goal_command.sql` and
turn off the environment gate. It disables all account gates and revokes RPC
execution while preserving targets/links/activity/receipts. Keep the unsafe
branch retired. Reapplying restores RPC grants but leaves account gates off;
re-enable an explicitly chosen account only after review. Do not drop receipts.
Full-row legacy import hashes remain untouched, so fence activation after a
lifecycle write still requires the existing metadata reconciliation procedure.
