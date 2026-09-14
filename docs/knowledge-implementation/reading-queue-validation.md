# P20 owner reading queue and versioned policy validation

Implemented behind `KNOWLEDGE_READER_V2=on`; the existing default remains off. No UI, worker, ingest, or package changes. New routes use `resolveAuthorizedUser`, the server database, and `Cache-Control: private, no-store`. This is backend implementation evidence, not production or rollout acceptance.

## Queue contract

`GET /api/knowledge/reading-queue?scope=collection&limit=30&cursor=…`

- Only collection is supported; omitted scope means collection. Discovery, unknown parameters, duplicate parameters, and client priority flags are rejected. Limit is an integer 1–50, default 30.
- Response: `{policy, automatic, priority, scanned_count, has_more, next_cursor}`. The limit caps the combined included items across both buckets. Each included entry contains minimal `item` metadata, `revision_id`, `rule_score` (score/max_score/level), nullable `after_read_value`, `inclusion_reason`, and `score_version`.
- Every response fetches at most 51 candidate metadata rows and evaluates at most 50. The extra row establishes continuation. Scanning stops earlier when the inclusion limit is met. Both buckets retain candidate order.
- An empty `automatic` array can coexist with a non-null cursor and `has_more=true`. It means this scanned portion had no automatic matches. Only exhaustion (`has_more=false`, `next_cursor=null`) ends this traversal. There is no backfill, threshold relaxation, total count, or claim that an empty intermediate page represents the whole collection.
- Ordering is `first_seen_at DESC, id DESC`. The cursor resumes after the last **scanned** item, including excluded candidates. It binds authenticated user, collection scope, active policy version, exact timestamp (including PostgreSQL microseconds), UUID, cursor format version 1, and 24-hour expiry. Invalid or previous-policy cursors return HTTP 400 `CURSOR_EXPIRED`.
- Cursors follow the existing reader's base64url JSON convention. They are validated navigation state, not signed authorization tokens. Every database query independently enforces authenticated ownership. Pagination is a live traversal, not a historical snapshot; new captures before the anchor require refresh, and later completion/feedback changes can affect subsequent pages.

Default policy is rules ≥80/110 and, **when after_read is rated**, personal value ≥75/100. An absent rating does not fail the personal gate; zero is a rating and fails the default gate. Expectation and progress never imply an after_read rating or explicit completion. Completed, removed, unsupported, incomplete, stale, or invalid-score items do not enter the automatic queue.

An activated policy can explicitly change the thresholds within their declared ranges. `allow_personal_override=true` lets a high after_read value override a lower rule score only into `priority`, with reason `personal_override`; a current valid score is still mandatory. Automatic inclusions use `thresholds_met`. There is no explicit-priority persistence or accepted client flag in this slice. Candidate exclusions and full score details are not returned by the HTTP API.

## Database and score trust boundary

Apply `supabase/migrations/20260913164000_knowledge_read_policy.sql` after legacy 0020, the knowledge foundation, and the score-worker migration.

`knowledge_read_candidates(user, identity, limit, after_time, after_id)` is service-role-only. A bounded materialized candidate CTE precedes revision/body-presence lookups. Every lookup is user-scoped. Revisions require the full `(user_id, item_id, current_revision_id)` match; no fallback to an older revision or legacy body exists. The RPC emits UTC keyset timestamps regardless of connection timezone.

The authenticated server supplies the frozen `SCORING_IDENTITY`; no request-supplied scoring identity is accepted. The score join matches indexed identity columns and **all six identity fields in `result_snapshot`**. A later shadow-engine result cannot conceal a valid active-engine result. The RPC returns that snapshot to the server validator, current completion, current feedback, minimal item fields, and whitelisted immutable revision metadata. It never returns revision body text, legacy bodies, arbitrary source metadata, or assets. The database checks body presence for at most 51 rows; it does not download bodies to the server or run the scoring engine to list candidates.

`isCurrentValidScoreMetadata` requires:

- `has_original_body === true`, complete extraction, original content, longform article, and supported language/domain/format;
- a nonempty revision ID, a stored lowercase 64-hex `body_hash` matching the score, and an original-title hash computed with the existing string-only convention (non-string or absent title becomes the empty string);
- the current revision and every frozen identity field, complete/applicable scoring, matching domain/language/format, an integer score 0–110, max_score 110, and the correct level.

Trust in the stored revision hash is restricted to immutable server-owned rows: the scoring worker checked the actual UTF8 body hash and title identity before atomic score/job commit. Metadata alone cannot detect privileged database tampering that forges a matching valid-looking body hash and snapshot. `isCurrentValidScore` still checks actual body applicability and computes the hash from actual UTF8 input before calling the shared validator; it never substitutes a claimed stored hash.

## Policy contract and history

`GET /api/knowledge/read-policy` returns `{version, rule_min, value_min, allow_personal_override}`. If no policy rows exist, it returns implicit version 1 (`80`, `75`, `false`) without writing. History without an active version fails closed.

`PUT /api/knowledge/read-policy` accepts only:

```json
{
  "activate": true,
  "event_uuid": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  "expected_version": 1,
  "rule_min": 80,
  "value_min": 75,
  "allow_personal_override": false
}
```

Activation must be explicit. UUID, integer expected_version ≥1, integer thresholds 0–110 / 0–100, and a boolean override are required. JSON is bounded to 16 KiB; malformed requests return 400 and oversized requests 413. Session writes require the same Origin check as `reader-api.js`. Authentication supplies the user; unknown fields, including user IDs and explicit-priority flags, are rejected.

`knowledge_read_policy_activate` serializes account writes using a transaction advisory lock, including the first write. That transaction materializes default version 1, deactivates the current row, inserts version+1, and records an immutable event/result. Existing policy values cannot be updated in place; only the active marker can transition from true to false. Identical user/event/payload/expected-version retries return the original result even after later activations. A changed valid payload or expected-version with the same event returns 409 `IDEMPOTENCY_CONFLICT`; stale expected-version returns 409 `VERSION_CONFLICT`, with safe current_version metadata. Concurrent different events with the same expected version yield one successful activation.

The new event table has own-row read RLS, server-only writes, and `auth.users` cascade. Policy history retains the foundation's matching permissions and account cascade. RPC EXECUTE is revoked from PUBLIC, anon, and authenticated. Rollback refuses **any nonempty policy or policy-event audit data** and retains the foundation-owned policy table.

## Executed tests and remaining gate

RED: the new unit suite initially failed because the queue helper did not exist. The new database harness initially failed on the absent metadata-policy export. These were missing-implementation failures, not successful database execution.

Executed successfully in this worktree:

```sh
cd apps/web
npm test -- --run __tests__/knowledge-reading-queue.test.js \
  __tests__/knowledge-quality.test.js __tests__/knowledge-score-worker.test.js \
  __tests__/knowledge-reader-api.test.js __tests__/knowledge-reader-queries.test.js
```

Result: **227 tests passed across 5 files**. Tests exercise handlers, real pure validators, threshold/completion behavior, minimal response projection, cursor continuation/invalidation, strict activation input, private responses, and safe error mapping. Existing full-body scoring/worker/reader regressions passed. HTTP database boundaries are stubbed in unit tests; these results do not verify PostgreSQL transactions or permissions.

Attempted:

```sh
node apps/web/scripts/test-knowledge-policy-db.mjs
```

Result: **blocked before database creation**: `psql` to `127.0.0.1:55439` failed with `Operation not permitted` under the sandbox. No real PostgreSQL check is claimed as passed. The parent osstack verifier must run the same command with a disposable local PostgreSQL server available before this migration is accepted.

The harness hard-codes localhost port 55439, strips inherited libpq configuration, rejects alternate host/port and arguments, and creates a unique database using `TEMPLATE template0 ENCODING 'UTF8'`. It bootstraps auth stubs/roles + 0020 + foundation + score-worker + P20, then drops only its own test database. It covers migration replay, empty rollback, nonempty rollback refusal, two users, function/table grants and own-read RLS, account cascade, ten concurrent writers, replay/conflict semantics, implicit/default history, injected audit-write failure with atomic rollback, immutable history, max51/keyset pagination, composite revision ownership, no body leakage, current versus old/shadow scores, and completion/0/75/80 decisions over real RPC metadata. Controlled score boundary fixtures pass the existing worker commit validation; this harness does not claim to test engine scoring accuracy.

No production reads/writes, push, deployment, or feature-flag activation were performed. The parent handles commits for the isolated worktree.
