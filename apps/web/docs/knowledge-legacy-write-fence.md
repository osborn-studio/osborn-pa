# Account-scoped legacy projection write fence

The migration installs no account policy and activates no worker. It fences only
`saved_urls` and `articles_queue`. It does not stop filesystem writers, guard all
direct writes to `content_item`/`source_asset`, replace translation, or complete
client rollout. Production activation must wait for those separate cutovers.

## Protocol

Canonical capture, the legacy ingest bridge and materialization ACK issue private
one-use per-DML permits. The private schema/table/functions have no application
role grants. A caller-set GUC, a SECURITY DEFINER's owner identity and trigger depth
are never authority. Each permit is scoped to transaction, account, table,
operation and row (updates), then consumed by the row trigger. Zero-row/conflict
DML explicitly removes residue immediately. Existing multi-row queue title updates
are preserved as a per-row loop, not narrowed to a single row.

Every expected JSON field must equal the new field exactly, including arrays and
nested values; JSON containment is insufficient. Updates must leave all unlisted
columns unchanged. Inserts may omit only generated IDs, null/transaction-time
created/updated timestamps, reviewed legacy defaults (pending corpus/action,
review_priority=50, retry_count=0), or NULL fields. Future non-null defaults and
unknown BEFORE triggers require schema review; no automatic broad permit exists.
Capture, legacy capture, ACK and snapshot rendering use UTC for timestamp and
Markdown hash stability across SQL session timezones. Old non-UTC snapshot tokens
may be rejected; clients must re-read, never rewrite an occupied local file.

Policies are owner-activated and immutable. Application roles cannot activate,
insert, update, delete or truncate them. The owning auth-user deletion remains
possible through narrowly checked absent-parent cascades. Canonical item deletion
may cascade queue rows only after the actual owning item is absent. These are not
general trigger-depth bypasses.

## Concurrency and compatibility

All saved/queue row writes, including unprotected accounts, take shared advisory
locks and require READ COMMITTED. Activation first locks the existing capture
account row, then the exclusive account advisory lock, matching canonical capture
order. Validation does not acquire saved/queue row locks. A VOLATILE trigger sees
the fresh policy after waiting. Both source and destination accounts are checked
on ownership moves. Existing NOT NULL UUID ownership and auth.users(id) FKs using NO ACTION, RESTRICT
or CASCADE are preflight requirements; SET NULL/DEFAULT are rejected; NULL writes never form an unfenced escape lane.

Unprotected legacy writes continue. Installation still changes two global
contracts: non-READ-COMMITTED writes are rejected, and TRUNCATE is always denied.
No derived metadata field is allowlisted yet. Activation therefore blocks legacy
summary/tag/read-state/archive/translation writers unless they use an approved
canonical command. That is an activation prerequisite, not a completed feature.

## Activation gates

The owner-only RPC requires `(user_id, expected_capture_epoch)`. The policy stores
the frozen epoch of activation; later epoch changes do not remove the fence.
Activation refuses:

- Missing account or stale expected epoch.
- Any saved row without exactly one same-account canonical item reference.
- An imported row whose whole-row fingerprint or recorded item link has changed.
- Any pending, processing or failed queue row, or noncanonical waiting-for-body row.

SQL gates cannot prove that an old remote/manual consumer is stopped. Before an
operator invokes activation, retire every host and old API writer, reconcile
queue states with actual files, migrate translation into derived revision data,
review metadata producers and direct canonical-store writers, complete retained
GUI/API compatibility tests, and validate the selected deployment's flags. Do not
call this RPC automatically from the web application or during migration.

Rollback of application code retains the fence, private helpers and canonical
RPCs. Stop replacement workers first if needed. Never automatically drop triggers,
remove policies or restore an N-1 writer as an error fallback; that reopens writes
to original data. Any exceptional owner recovery requires its own reviewed data
and writer plan.

## Verification

`node apps/web/scripts/test-knowledge-write-fence-db.mjs` only permits disposable
PostgreSQL at 127.0.0.1:55439. It tests protected/unprotected behavior, application
privilege rejection, old definer/GUC denial, exact array matching, closed remainder,
one-use cleanup, activation epoch/import/queue gates, concurrent legacy and
canonical writers, account/item cascades, materialization ACK/replay, stale epochs,
unknown trigger drift and cross-timezone snapshot hashes. Imported-row gating uses
the actual legacy plan/apply RPC. The complete original used for ACK is explicitly
a synthetic owner-seeded fixture, not evidence of real extraction or phone capture.

## Fable audit follow-up and operational limits

The suite now starts from the read-only 2026-09-20 production pg_catalog snapshot
in `scripts/fixtures/knowledge-legacy-catalog-20260920.sql`, with only the historical
owner UUID default anonymized. No production row data is copied. It applies the
real queue-status prerequisite and later migrations, rather than assuming the
expanded status constraint. Workspace membership helpers remain empty stubs.
This is a dated schema snapshot, not proof that today's live schema is unchanged.

That snapshot revealed saved_urls has a NO ACTION auth FK. The fence preserves
this FK: account erasure with saved rows remains blocked by that existing FK and
rolls back the policy cascade. A separate local CASCADE variant verifies the
supported cascade path. An explicit reviewed erasure command remains an activation
gate; this migration does not silently change deletion semantics or authorize
individual saved-row deletion. Erasure followed by re-creation of the same UUID
starts unfenced because policies are intentionally removed with auth deletion.

All six guards use ENABLE ALWAYS, including replication-mode tests. Owners and
superusers who can change schema or author SECURITY DEFINER SQL remain trusted;
the pg_proc literal-caller assertion is only a regression tripwire, not proof
against dynamic owner-authored SQL. An account/saved-row reference index supports
the activation mapping check. Import completeness still needs a final fresh
reconciliation: adding a saved_urls column or canonically restoring an imported
archive changes the full-row import fingerprint and requires reviewed recovery.

Do not mix direct legacy DML followed by canonical RPCs in one transaction: that
reverses the account-row/advisory lock order and can deadlock with activation.
PostgreSQL aborts a participant; clients must not retry partially outside the
transaction. The fence does not serialize unreviewed direct canonical-core writers.
