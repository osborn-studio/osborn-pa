## PASS (local engineering)

Verified against the source above; no tests run by me.

### P1 fixes — all resolved

**1. All-owner grant could authorize another source.** `displayConfig` now requires `grant.input_selector.source_ids.includes(source.source_ref.source_id)` alongside `confirmed_by === scope.user_id`, `purpose === 'pa_reader_display'`, `recipient_system === 'pa-reader'`, rights `approved_by === scope.user_id`, `redistribution === 'allowed'`, non-`unknown` classification, and both `valid_until` future / `approved_at`,`confirmed_at` not-future. A grant covering B therefore cannot authorize A. `requireDailyBaseline` re-runs `displayConfig` per source at real `now` *and* requires exact `same()` match against `options.trustedDisplayConfigs` (server-resolved), so package-carried grants alone confer nothing. `validateLinks` additionally pins every rights/grant `owner_scope`/`scope` to `result.owner_scope`. Good.

**2. Cursor pinned by a blocked event.** `pa_reader_delivery` advances `pa_brain_cursor` only over the contiguous `delivered` prefix under `for update` — skipped/blocked events never masquerade as acknowledged, which is the correct semantic. `pa_reader_pending` selects on `status is distinct from 'delivered'` and attempts/retry only, with no cursor predicate, so a stuck historical event cannot starve newer events or controls. No event loss. `blocked_count`/`pending_count`/`delivered_count` are computed over `rows` (full scope), not the `visible` LIMIT 100, so counts are truthful; disposition stays "retain explicit blockers," no schema change. Good.

**3. Successfully retried event still reported blocked.** `prepareDelivery` filters `blocked` against `events` (`!events.some(e=>e.event_id===b.event_id)`) before deduping through the `Map`, so a retried-and-exported event is excluded. Covered by the "does not report a successfully retried event as blocked" test.

**4. Index leading column.** `pa_brain_delivery_scope(user_id, scope_key, producer_sequence)` now leads with `user_id`, matching the cursor loop's `user_id=… and scope_key=… and producer_sequence=cur+1` and the delivery-state join.

### Later fixes — confirmed present

- DB anchor: `pa_reader_context` emits `stored_payload_digest`; `projectResult` fails `hash_mismatch` on mismatch *and* on `digest(payload_manifest) !== payload_digest`.
- Batch prevalidation: `acknowledgeDelivery` fully validates all receipts (outbox lookup, `validateReceipt`, prepared `input_sha256` equality) before any `mark(...,'delivered')`.
- Import boundary: workspace equality via `readerContext`/`current.workspace_id`, plus `23505` re-read comparing `payload_digest` → `duplicate` vs `idempotency_conflict`.
- Gating: `requireReader` blocks unless `PA_READER_BRIDGE_DEPLOYMENT === 'local_conformance'`; cloud path is denied before any grant evaluation. Test grants remain fixtures.

### No P0/P1 remaining in these paths

### Concerns (P2/P3, non-blocking)

1. **`projectResult` citation loop can throw a `TypeError`** (`reader.js`): `context.sources.find(s => s.version_id === claim.source_ref.version_id)` may be `undefined`, then `source.raw_text` dereferences. It is inside the `try`, so it surfaces as `policy_blocked` (`e.code` undefined) rather than crashing — safe, but the status is misleading. Suggest an explicit `if (!source) return {status:'citation_invalid'}`.

2. **`importResult` only resolves `source_refs[0]`** for the version/alias/scope check. Multi-source packs with no content (`displayText === null`, no claim text/quotes, no candidates) skip the `projectResult` pass, so secondary refs aren't scope-checked at import. Not an exposure path — read time re-validates every ref — but the import-time guarantee is weaker than it reads.

3. **`blocked` array truncation**: `deliveryStatus` returns at most 100 `visible` rows, so the transfer's `blocked` list can be shorter than `blocked_count`. Counts stay truthful; consumers should treat the list as a sample, not the set. Worth a comment.

4. **`attempts` grows unboundedly on repeated retries** (each `prepare` marks `pending`, `attempts+1`). Intentional per the retry design, but there's no ceiling distinguishing "retried 4 times" from "retried 400."

5. **Migration parity unverified**: `supabase/migrations/20260922120000_pa_reader_bridge.sql` wasn't provided; confirm it is byte-identical to `0027-pa-reader-bridge.sql`, since divergence would silently change deployed function bodies.
