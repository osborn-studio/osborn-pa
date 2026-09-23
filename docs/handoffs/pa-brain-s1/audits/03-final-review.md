# Claude CLI Opus 5 — final-review

## Remaining blockers

No P0 remains in the supplied files. I found no privacy leak, no unauthenticated path, no state/event divergence, and no fabricated-delivery claim in the current code. Three P1s stand.

### P1-1 — Scope-move guard is narrower than the invariant it enforces

`pa_bridge_scope_move_guard` blocks a `content_item.workspace_id` change only when a grant exists with `policy->>'redistribution'='allowed'`. Every other grant shape (`redistribution` denied/absent, but `external_processing` or plain local export still granted) passes the guard. After the move:

- `pa_bridge_export_snapshot` looks up the grant by `source_id` only, so the *old* grant keeps authorizing exports — now under a new `owner_scope`.
- All later events publish to `sk = user:<new_workspace>`, a different `pa_bridge_scope` sequence. A consumer paging the old scope's outbox reaches end-of-stream and receives no invalidation, which is exactly the failure the stated rule ("revoke via rights.changed before move so old consumer receives invalidation") was written to prevent.

Fix: make the guard fire on the existence of *any* non-expired grant row for `old.canonical_id`, not on the `redistribution` value.

### P1-2 — Snapshot dedupe compares only the latest version, so aliases/reverts grow immutable rows without bound

`pa_bridge_snapshot` selects `prior` as `order by ingested_at desc, version_id desc limit 1` and returns it only if `prior.raw_sha256` matches. Two consequences, both reachable through the many-to-one legacy mapping you deliberately support:

- Content that oscillates A→B→A (article edited then reverted; or two `saved_urls` aliases of one canonical with divergent text) inserts a new `pa_source_version` on every flip even though a byte-identical version already exists.
- While alias B's text is the latest version, `ownedSource` and `pa_bridge_export_snapshot` both reject alias A with `source_unavailable` via the `raw_sha256 <> sha256(s.content)` check. The operator's only remedy is to re-snapshot, which flips the latest version back and starves the other alias — an alternating-export loop with permanent row growth.

This is aggravated, not caused, by `immutable_source_version` plus "purge immutable records outside S1": nothing reclaims the churn. Fix is small — match `prior` on `(user_id, content_item_id, raw_sha256, workspace_id)` across all versions, not just the newest, and still chain `supersedes_version_id` to the current head.

### P1-3 — Dead-letter recovery discards the server's error code, and `retry()` is futile for CAS conflicts

In `_replayImpl`, failures record `last_error = \`HTTP ${res?.status}\`` and never read the response body. `bridgeError` goes to real effort to emit `error`, `recoverable`, `recovery`, and `delivery: 'not_confirmed'`, and all of it is dropped before it reaches storage. The dead-letter UI therefore cannot distinguish `revision_conflict` (needs a refresh) from `idempotency_conflict` (needs investigation) from `invalid_schema` (needs a code fix) — all three are "HTTP 409/400".

Worse, `outbox.retry(seq)` resets `status`/`attempts` but by design leaves `request.body` untouched, so the stored `expected_revision` is replayed verbatim. For a dead letter created by `revision_conflict`, retry can only produce another 409, forever; the sole real recovery is discard plus an online refresh. That is a correct consequence of immutable events with pinned CAS revisions, but the affordance the user is offered contradicts it.

Fix (either is sufficient for S1): persist the parsed `{error, recovery}` into `last_error`/a `last_error_code` field for terminal statuses, and in the dead-letter UI suppress or relabel 重试 when `last_error_code === 'revision_conflict'`; or have `retry()` re-derive `expected_revision` from `sync_state` for `knowledge:event:` entries before re-queueing.

## Verification verdict

**Conditional pass for the stated scope — local S1 implementation, not production migration and not logged-in browser acceptance.**

What the supplied evidence actually supports:

- The PostgreSQL harness is genuine evidence, not mock theater: it builds a disposable cluster on a Unix socket, `cmp`-gates the two migration copies against drift, injects a post-mutation `before insert` fault on `pa_bridge_outbox` and asserts state *and* scope-sequence rollback, races two independent psql sessions on one `event_id` and asserts exactly one outbox row, and asserts `anon`/`authenticated` hold no EXECUTE or SELECT. Rollback is verified by re-checking `has_function_privilege` after the rollback script.
- Atomicity, CAS, idempotency (including `idempotency_conflict` on a reused ID with a different body), immutability of versions and events, owner isolation across two users, archive-does-not-fabricate-a-read-event, source-level tombstone across aliases, and export blocking on withdrawal/revocation are each asserted directly.
- The corrections you listed are visible in the files, not just asserted: `source_ref: null` + `history_completeness: 'unknown'` for unlinked legacy items with export still blocked; `pa_bridge_link` refusing silent reassignment; `coalesce(p_url, url_norm)` preserving the URL on a URL-less resave; `sync_state` revision surviving `gcSynced`; terminal-status dead-lettering; no `Authorization` header persisted in the queue (asserted in `bridge-reader.test.js`); `bridge_contract_mismatch` refusing to report delivery; UTC `to_char` on every projected instant; `pa.occurred_at_basis` distinguishing client-reported from server-commit time; readiness probing tables, the `bridge_revision` column, all three triggers as enabled, and service_role EXECUTE on the three write/export RPCs.

Not covered by this evidence, and correctly excluded from the claim: production migration on real data (notably the `having count(*)=1` backfill leaving ambiguous rows to manual repair), real-account reader acceptance in a browser, cross-machine Brain receipt, and the production build — which was still rerunning at the time of this audit, so the 144 files / 1691 tests result is the only completed suite. Treat the build as an open verification item until it lands green; nothing in the reviewed diff suggests it will fail.
