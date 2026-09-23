# Independent Audit — S3 PA Reader (revised code)

Read-only review of the pasted artifacts. I ran nothing; every statement below is derived from the code and the pasted transcript.

## 1. Remaining bugs

**P1 — `pa_reader_context` returns *all* of the user's grants as trusted display configs**
`0027-pa-reader-bridge.sql:pa_reader_context` → `reader.js:projectResult` → `requireDailyBaseline(...,{trustedDisplayConfigs:context.configs})`
`configs` is `select … from pa_bridge_grant g where g.user_id=p_user` — no source filter. The sibling function `pa_reader_event_context` *does* filter (`and g.source_id=v.source_id`); that asymmetry is the tell. Trigger: user owns sources A and B; B has a permissive `{rights,grant}` pair; a pack for A carries B's pair in its per-source config. Display is then authorized iff S2's frozen `requireDailyBaseline` independently binds `grant.input_selector.source_ids` to the source — which I cannot see. Fix on the PA side regardless: filter `configs` to grants whose `source_id` is in the returned source set, mirroring `pa_reader_event_context`.

**P1 — cursor-advance loop omits the index's leading column**
`0027:pa_reader_delivery`
`exit when not exists(select 1 from pa_brain_delivery where scope_key=e.scope_key and producer_sequence=cur+1 and status='delivered')` — no `user_id`, which is the leading column of `pa_brain_delivery_scope(user_id,scope_key,producer_sequence)`. Each iteration risks a full scan, and the loop runs once per contiguous delivered event while holding `pg_advisory_xact_lock` on the user. Invisible at the 110-event scale of the test; quadratic at library scale. Fix: add `user_id=p_user` to the predicate.

**P1 — retry export reports the same event as both exported and blocked**
`delivery.js:prepareDelivery`
`blocked` is seeded from `state.deliveries` *before* the loop. With `retry=true`, `pa_reader_pending` returns those same rows; any that now authorize are pushed into `events` while still sitting in `blocked`. Trigger: block an event, fix the grant, click 重试未送达反馈 → response contains the event twice and the UI reports "已导出 1 个事件，1 个被阻止". Fix: build `blocked` after the loop, excluding event_ids that reached `events`.

**P1 — permanently unauthorizable events pin the cursor with no quarantine path**
`delivery.js:authorizeEvent` + `0027:pa_reader_delivery`
Most reachable trigger: a user with no `local_brain_processing` grant. Every `knowledge.*` event fails the configs loop → `policy_blocked` → marked `blocked` once and excluded from `pa_reader_pending` thereafter. Same for any `knowledge.*` event with `source_ref: null`, which `pa_bridge_event` explicitly permits (`if not found and p_type not like 'knowledge.%'`). These can never reach `delivered`, so the contiguous cursor stops at the first one forever and `blocked_count` grows monotonically with no dismissal affordance. Eligibility itself no longer starves — that part is fixed — so this is liveness and operator noise, not delivery loss. Fix: an owner-initiated terminal `skipped` status that the cursor loop treats as passable.

**P2 — import rejects legitimate transient states and misreports them as 503**
`reader.js:importResult` (`fail(projection.status)`) → `service.js:bridgeError`
`version_mismatch`, `withdrawn`, `citation_invalid` are not in any `bridgeError` bucket → HTTP 503, `recoverable:true`, "Retry after checking bridge readiness", and `BrainResult.api()` surfaces the raw code with no label. Trigger: re-snapshot a source after Brain generated its result, then import. Fix: classify these codes and add labels; consider storing the pack and surfacing the non-current status at display rather than refusing the import.

**P2 — prepare and ack derive the transfer hash from differently-sourced objects**
`delivery.js:prepareDelivery` hashes `validate('FeedbackEnvelope', row.envelope)`; `acknowledgeDelivery` hashes the raw `pa_bridge_outbox.envelope` read via PostgREST. They agree only while `validate` is an exact identity on valid input. If it ever coerces, defaults, or strips, every ack fails `unprepared_receipt` and every receipt Brain already produced becomes unusable. Latent, not currently observable. Fix: hash the same derivation on both paths.

**P2 — `attempts` counts export preparations, so three downloads lock the scope**
`delivery.js:prepareDelivery` → `mark(...,'pending')`; `0027` upsert `attempts+1` on pending
Trigger: click 导出待送反馈 three times without importing a receipt (lost file, blocked download) → all pending events hit `attempts>=3`, `pa_reader_pending` excludes them, normal export returns zero events. Recovery needs the retry button, after which `attempts` keeps climbing and the status view keeps calling them blocked until acked. Fix: separate "prepared" from "attempts", or only count an attempt once the operator confirms the file left the machine.

**P2 — Origin check compares against `new URL(request.url).origin`**
`knowledge-brain/route.js:POST`
Behind a proxy that terminates TLS or rewrites Host without honored `x-forwarded-*`, the reconstructed origin differs in scheme or host from the browser's `Origin` and *every* POST returns `scope_denied` 403 — including the offline outbox replay. The `Content-Type: application/json` check already defeats the form-post CSRF vector on its own, so the origin check carries the deployment risk without carrying the security load. Fix: prefer `Sec-Fetch-Site: same-origin`, or compare against an explicit configured origin.

**P2 — polling blanks the result and closes the open citation every 60 s**
`BrainResult.jsx:refresh` — `setView(null); setCitation(null)` run before the fetch on every interval tick. Trigger: open 查看出处, wait 60 s → the quote vanishes and the panel flashes 正在核对来源与权限…. Fix: revalidate without clearing (`revalidating` flag); drop the citation only when the revision actually changes.

**P2 — withdrawal hides but does not erase; `purge` exists but is unreachable from the UI**
`route.js action:'purge'`, `BrainResult.jsx`
`source.withdrawn` makes `projectResult` return `withdrawn` while the derived interpretation stays in `pa_brain_result` indefinitely. The new delete path is API-only. Fix: purge cached results inside `pa_bridge_event` on `source.withdrawn`, or expose the control and state the retention rule in the UI copy.

**P2 — account deletion may still be blocked (conditional on 0026)**
`0027` table `pa_brain_delivery`
`pa_brain_result` and `pa_brain_cursor` now cascade from `auth.users`, but `pa_brain_delivery` has no `auth.users` FK and its composite FK to `pa_bridge_outbox(user_id,event_id)` has no `on delete` action. If S1 cascades outbox rows on user delete, that cascade is blocked. Fix: `on delete cascade` on the outbox FK.

**P3 — error codes still inferred from `error.message` substrings with attacker-chosen input.** `reader.js:valueEvent` / `readerContext`, `repository.js:exportOwnedSource`. Trigger: `{action:'value', id:'revision_conflict', …}` → the uuid cast error text contains the literal → 409 `revision_conflict`, `recoverable:false`, which the local outbox treats as dead-letter. No privilege gain; a client can only mislabel its own failures. Fix: `raise … using errcode` and match `error.code`.

**P3 — `jsonb_agg` without an internal `order by`** in `0027:pa_reader_delivery_state`. The SQL assertion `deliveries->0->>'producer_sequence' = 6` depends on CTE ordering surviving aggregation, which is not guaranteed.

**P3 — `generated_at` is unbounded and pack-declared.** `reader.js:projectResult` selects the first of `results` ordered `generated_at desc`; `previous_revision_id` is never checked against stored revisions. A pack with a far-future timestamp permanently shadows later genuine ones (owner-only, recoverable via `purge`). Reject far-future `generated_at` at import.

**P3 — `importResult` dereferences `source_refs[0]` before any length check** (TypeError → opaque 503 if the frozen schema permits an empty array; `projectResult` now handles empty correctly). Same function: `owner_scope.workspace_id` is still unchecked at import, and the check-then-insert race returns `revision_conflict` instead of `duplicate`.

**P3 — a pack containing `\u0000` in any string fails the `pa_brain_result` insert** with a non-23505 PostgREST error → `bridge_unavailable` 503 with no diagnosis. `jsonb` rejects NUL.

**P3 — `readResult` dereferences `c.grant.input_selector` and `c.rights.valid_until`** after only optional-chaining `c.grant`; a malformed `pa_bridge_grant` row makes every read of that source 503. Only reachable via writers that skip `validate('ProcessingGrant')` — `pa_bridge_event` does not validate grant shape itself.

**P3 — consent copy asserts locality the deployment won't have.** "导出到本机 Alpha 候选包" / "本机 Brain" in `BrainResult.jsx`. The `brain-local` / `alpha-local` identifiers are frozen contract values and can't move; the Chinese copy can, and it sits inside the text the operator reads before ticking the export checkbox.

**P3 — missing UI labels** for `version_mismatch`, `hash_mismatch`, `build_provenance_required`, `fixture_not_operational`, `invalid_receipt`, `unprepared_receipt`, `explicit_export_confirmation_required`, `offline`; `api()` throws the raw code as the user-facing message. Also `labels[view.status]` is an unguarded object lookup (`constructor` would render a function). Also `acknowledgeDelivery` still commits partially before failing on a later malformed receipt, and `identity()` returns `scope_denied`→403 where 401 is meant.

## 2. Earlier findings — status

**Resolved:** F-1 (route re-checks `withdrawn`/`scope_revoked` from `readerContext` before `exportOwnedSource`). F-2 (mount effect resets `grant/confirmed/candidateReason/company/reason/syncScope`, plus `!view?.export_grants?.includes(grant)` on the button). F-4 (both legs: `previous=row` from `pa_reader_pending` kills the two-window mismatch; `pa_reader_delivery_state` sorts blocked-first with full counts and `pa_reader_pending` excludes blocked rows — residual is only the cursor pin, P1 #4). F-8 (Content-Type gate defeats the form-post vector; residual is the Origin comparison, P2). F-9 (explicit `action=scopes` enumeration + scope selector + sticky `syncScope`; residual is view blanking, P2). F-13 (`valid_until` on both grant and rights, `redistribution`, scope equality, withdrawn/revoked → `[]`, `c.grant?`). F-16 (`exportOwnedSource` fails `build_provenance_required` on a missing commit). F-19 (empty `source_refs` → `hash_mismatch`). F-20 (`sha256(normalized)` now verified against `normalized_text_sha256`). The P3 UUID regex is fixed; `revoke` now includes `public`.

**False positive / not a real defect:** F-12. `exportOwnedSource` resolves rights and grant from the DB through the atomic STABLE RPC and applies `authorize()` before the pack exists, and the route independently gates on live withdrawal/revocation state. `verifyCandidatePack`'s use of `trustedConfig` is a self-consistency check on pack assembly, not the authorization gate. Only the parameter name overstates it.

**Partially resolved.** F-6: the immutability trigger is now `before update` only, `auth.users` FKs cascade, and an owner `purge` action exists — but see P2 #10 and #11. F-7: the `sources` aggregate is now scoped to the requested item plus co-referenced sources, both indexes were added, and the poll moved to 60 s; the `results` aggregate still unpacks every pack the user owns per request. F-10: `digest(payload_manifest) !== payload_digest` is now re-checked at display; it still isn't anchored to the separately stored column, but both live in the same immutable row, so the residual value is small. F-18: the workspace check is still missing at import, but `purge` removes the "permanent pollution" leg.

**Addressed by assertion, unverifiable here.** F-5: the migration header now states the `pa_bridge_event` signature is identical to 0026 including `p_occurred_at`. I was not given 0026 and cannot confirm it; an explicit `drop function if exists` would remove the dependency on the comment being true.

**Unchanged.** F-11 (pack stored parsed as `jsonb`, not bytes), F-14 (gapless `producer_sequence` load-bearing and unenforced — now less critical since eligibility no longer depends on the cursor), F-15, F-17, F-21 (two migration copies; I saw only `scripts/migrations/`). F-3's structural brittleness remains, but both sides of the equality now traverse `jsonb` symmetrically and it fails closed to `policy_blocked`, which has a label; the actionable residual is P1 #1.

## 3. Limitations

- Not provided, so every dependent finding is stated conditionally: `json.js`, `pack.js`, `contracts.js` (`validate`), `result-pack.js` / `requireDailyBaseline`, `resolve-user.js`, `files.js`, both JSON schemas, migration 0026, and `supabase/migrations/20260922120000_pa_reader_bridge.sql` (drift against the reviewed copy is unverifiable).
- The JS test files were not pasted this round, so I could not check whether the circular-fixture and uncovered-path gaps from the first audit were addressed. No claim either way.
- The pasted PostgreSQL transcript ends in the S1 suite's `PASS` line. The new reader blocks in `reader-postgres-test.sql` raise on failure and print nothing on success, so their passing — including the 110-event blocked-gap scenario — is inferred from the absence of an exception, not positively attributed in the output. A `raise notice` per block would close that. I read the SQL assertions and they are internally coherent with the sequence arithmetic (5 value events → seq 1–5; seq 6 blocked; 7–105 delivered; 106–110 pending; `blocked_count=1`, `deliveries[0].producer_sequence=6`, `cursor=5`).
- `test-brain-consumer.mjs` still resolves the golden pack with `new URL(...).pathname`, which is not percent-decoded and is wrong on Windows.
- All evidence here is offline synthetic conformance. `local_conformance` gate is doing its job; no operational acceptance, no real sample display or export, and no user grant for one. Nothing in this review supports enabling cloud D1 transport.
