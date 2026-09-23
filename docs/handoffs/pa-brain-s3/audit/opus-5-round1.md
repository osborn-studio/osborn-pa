# Independent Audit — PA Station S3 (Brain reader / result cache / file delivery / candidate packs)

**Mode:** read-only, no tools, no execution. Findings are derived solely from the eight artifacts pasted into the request.

---

## 0. Assumptions and blind spots (stated, not invented)

I was not shown the following, and every finding that depends on them is marked conditional rather than asserted:

| Not provided | Depended on by |
|---|---|
| `bridge/json.js` — `canonicalize`, `digest`, `parseStrict`, `sha256`, `fail` | every integrity and idempotency check |
| `bridge/pack.js` — `authorize`, `verifySourcePack`, `safePath`, `MAX_*` | S1 authorize predicate, candidate source leg |
| `bridge/repository.js` — `exportOwnedSource`, `sourceVersion` | the entire candidate export authorization |
| `bridge/service.js` — `requireBridge`, `bridgeError` | status codes, error leakage |
| `auth/resolve-user.js` — `resolveAuthorizedUser` | the stated "rejects inbox token/cron" property |
| `result-pack.schema.json`, `candidate-pack.schema.json` | field-level constraints (enums, `minimum: 0`, uuid formats) |
| S1 migration: `pa_bridge_outbox`, `pa_bridge_grant`, `pa_bridge_scope`, `pa_bridge_immutable()`, the `bridge_revision` trigger, **and the prior `pa_bridge_event` signature** | F-1, F-5 |
| `supabase/migrations/20260922120000_pa_reader_bridge.sql` (second copy of the migration) | drift risk, F-6 |
| The passing PG tests and `test-brain-consumer.mjs` | I take the "5 values + ack gaps, 5 PG events, restart replay duplicate" result as reported, not verified |

I did **not** verify the 1694-test baseline, and I treat the new fixtures as code fixtures only, per the brief.

---

## 1. Verdict

**No confirmed P0 in the code provided.** The core trust decisions are structurally correct: display re-derives authorization from live DB state on every request and never trusts the pack's self-issued grants; the cursor is advanced locally and `receipt.next_cursor` is validated-then-ignored; every direct PostgREST table read in `reader.js` and `delivery.js` carries `.eq('user_id', userId)`; the new tables are RLS-on / no-policy / service-role-only; `scope_key` is server-composed with `userId` as a prefix, so a client-supplied `workspace` cannot reach another owner's queue.

Two findings **escalate to P0 conditionally**, depending on code I could not read (F-1, F-2). Seven P1s follow. The most consequential systemic risk is F-3: the trust model rests on exact canonical equality across a JS↔`jsonb` boundary, and the only test of that path constructs the "trusted" set from the pack itself, so it proves nothing.

---

## 2. Conditional P0 / confirmed P1

### F-1 — Candidate export never consults the withdrawal/revocation signal it already has
`knowledge-brain/route.js`, `action === 'candidate'`

The branch calls `readerContext` (which returns `sources[].withdrawn` and `sources[].scope_revoked`), then calls `exportOwnedSource(...)` and builds the pack. The withdrawal state is used **only** to decide whether to attach `wikiReference` (via `view.status === 'current'`). A source whose `content_item.bridge_withdrawn_at` is set, or whose scope is revoked, is still exported in full — `source/snapshots/raw.txt` and all — unless `exportOwnedSource` independently blocks it.

- **P1 as written** (S3 holds the signal and discards it).
- **Escalates to P0** if `repository.js:exportOwnedSource` does not itself check `bridge_withdrawn_at` and `pa_bridge_scope.revoked_at`. Please confirm this directly; it is the single highest-value thing to check in this audit.

Fix regardless: gate the branch on `context.sources.find(s => s.saved_id === body.id)` having `withdrawn === false && scope_revoked === false`, and fail `source_withdrawn` / `scope_revoked` before calling the exporter.

### F-2 — Export consent state survives article navigation in the UI
`BrainResult.jsx`

The mount effect resets `view`, `citation`, `receipt`, `error`, `notice` on `[article.id]` change. It does **not** reset `grant`, `confirmed`, `candidateReason`, `company`, or `reason`. Consequences when the reader switches articles:

1. `confirmed` stays `true` — the consent checkbox remains ticked for a source the operator never consented to export.
2. `grant` keeps the previous article's grant UUID. Because that UUID is almost certainly not in the new `view.export_grants`, the `<select>` renders the "请选择已批准的 Alpha 本地导出许可" placeholder **while the stale UUID is still the submitted value**. The displayed consent and the transmitted consent disagree.
3. `candidateReason` — free text written about article A — is exported attached to article B.
4. `disabled={busy||!confirmed||!grant}` is satisfied, so the export button is live with zero fresh interaction.

This directly contravenes the S3 requirement of an *explicit source/domain selector* plus per-export purpose+recipient confirmation.

- **P1 as written** (2, 3 and 4 are real regardless of server behavior; item 3 is a genuine content-leak-into-export path).
- **Escalates to P0** if `exportOwnedSource` does not reject a `grantId` whose `input_selector.source_ids` excludes the newly selected source.

Fix: reset `grant`/`confirmed`/`candidateReason`/`company`/`reason` in the same effect; and clear `grant` whenever it is absent from `view.export_grants`.

---

## 3. P1

### F-3 — The trusted-grant equality check spans a `jsonb` boundary, and its only test is circular
`reader.js:projectResult` → `result-pack.js:requireDailyBaseline` → `trustedDisplayConfigs.some(trusted => same(trusted, config))`

Display requires `canonicalize({rights, grant})` from the imported pack to be byte-identical to `canonicalize({rights: g.policy, grant: g.processing_grant})` read back from `pa_bridge_grant`. Those two objects are produced by two independent systems and one of them has been through Postgres `jsonb`. `jsonb` is not a JSON round-trip:

- numeric renormalization — `1.0` parsed by JS becomes `1`, while `jsonb` preserves it as `1.0`; exponent forms likewise;
- `\u0000` in any string is rejected outright by `jsonb`;
- any key present on one side and absent on the other breaks equality.

This is the correct security posture (it is precisely what stops a pack self-issuing its own grants), and it **fails closed** to `policy_blocked`. But it is brittle by construction, and a failure mode where Brain results simply never display is an acceptance-blocking outcome.

The reason this is P1 and not P2 is the test: `bridge-reader-result.test.js:fixture()` builds
```js
configs: pack.references.sources.map(s => ({ rights: pack.rights.find(...), grant: pack.grants.find(...) }))
```
— the "trusted" set is derived from the pack under test. The test proves `same()` is reflexive. It cannot detect drift, and the negative case (`configs = []`) only proves the check is *present*. There is no test that a grant written through `pa_bridge_event('rights.changed')` and read back through `pa_reader_context` still matches a Brain-produced pack. **Until that round-trip is tested end-to-end with a real DB row, the "current grants on every display" acceptance criterion is unproven.**

Recommended: match on a normalized subset (`policy_id`+`version`+the decision-relevant fields) rather than whole-object canonical equality, or normalize both sides through a single documented canonicalizer before comparison. Add a PG-backed test that inserts the grant via the RPC and displays a pack carrying the Brain-side copy.

### F-4 — Delivery cursor: head-of-line starvation plus a window mismatch
`delivery.js:deliveryStatus` / `prepareDelivery`

Two independent bugs that compound:

1. **Starvation.** `pa_reader_delivery` advances the cursor only over a contiguous run of `status='delivered'`. Any permanently-blocked event pins the cursor forever. Permanent blockers exist and are reachable: `authorizeEvent` fails `source_unavailable` for any `knowledge.*` event whose envelope has `source_ref: null` — and the SQL explicitly *permits* such events (`if not found and p_type not like 'knowledge.%'`). So every read/star/archive on an item with no snapshot creates an event that can never be authorized. `prepareDelivery` then reads `.gt('producer_sequence', cursor).limit(100)`. Once ~100 events accumulate behind the pin, **no newer event is ever exported again**, silently, with no UI signal.

2. **Window mismatch.** `deliveryStatus` fetches deliveries `.order('producer_sequence', {ascending:false}).limit(100)` — the *newest* 100. `prepareDelivery` fetches outbox rows `.order('producer_sequence').limit(100)` — the *oldest* 100 after the cursor. With more than 100 events after a pinned cursor, these windows do not overlap, so `previous` is `undefined` for every event examined: already-delivered events are re-exported on every prepare, and the `attempts >= 3` / `status === 'blocked'` gate is bypassed entirely.

The DB saves you from corruption (`pa_reader_delivery` returns early on `status='delivered'`, so attempts are not inflated and delivered rows are not reopened), and Brain dedupes by `event_id`. The damage is liveness and operator confusion, but it is total and silent.

Fix: make the delivery-status lookup keyed to the same ascending window (`.in('event_id', ids)` after the outbox select), and add an explicit skip/quarantine path so a permanently-blocked event can be moved past without being marked delivered.

### F-5 — `create or replace function public.pa_bridge_event(...)` may create an overload rather than replace
`0027-pa-reader-bridge.sql`

The migration replaces the S1 function with signature `(uuid, uuid, uuid, text, bigint, jsonb DEFAULT NULL, timestamptz DEFAULT NULL)`. `CREATE OR REPLACE FUNCTION` cannot change a function's argument list — if S1's version had a different arity (e.g. no `p_occurred_at`, which the S1 code would not have needed), Postgres creates a **second overload** and leaves the old one in place. PostgREST's named-argument resolution then either throws `function public.pa_bridge_event(...) is not unique`, or binds to the old function, which lacks `reading.value.*` in its type allowlist — every value event would fail `invalid_schema`.

I cannot determine S1's signature from what I was given. This is fail-closed either way, but it is a deploy-time break of the primary S3 write path.

Fix: add an explicit `drop function if exists public.pa_bridge_event(<old signature>);` before the `create or replace`, or confirm the signatures are identical and record that in the migration header.

### F-6 — No erasure path for cached derived content; `auth.users` deletion is blocked
`0027-pa-reader-bridge.sql`

```sql
user_id uuid not null references auth.users(id)   -- pa_brain_result, pa_brain_cursor
create trigger immutable_brain_result before update or delete on public.pa_brain_result ...
```

- The FK has no `on delete cascade` and the default action is `NO ACTION`, so **deleting a user account now fails** with an FK violation on both `pa_brain_result` and `pa_brain_cursor`. This is a concrete regression to account deletion introduced by this migration.
- `pa_brain_result` rows can never be deleted **by anyone**, including `service_role`, because the immutability trigger covers `DELETE`. There is no purge RPC in the migration.
- Therefore `source.withdrawn` does not remove the derived interpretation of that source from PA's database — it only hides it at projection time. Withdrawal here means "stop displaying", not "stop retaining". If the product promises the latter, the promise is not kept.
- Combined with no per-user row cap and an 8 MiB-per-row ceiling, an authenticated operator can grow the table without bound with no available remediation.

Fix: add a `security definer` purge function that suspends or bypasses the trigger for an owner-initiated deletion (e.g. a session-local flag the trigger honors), `on delete cascade` the FKs, and decide explicitly whether withdrawal purges or merely hides — then say which in the UI copy.

### F-7 — `pa_reader_context` returns the operator's entire corpus, including `raw_text`, on a 15-second poll
`0027-pa-reader-bridge.sql:pa_reader_context` + `BrainResult.jsx`

The `sources` aggregate has **no `p_saved` filter**:
```sql
... from public.saved_urls s join public.pa_source_link l ... where s.user_id = p_user
```
Every reader request serializes every snapshot the user owns — `raw_text` included — into a single `jsonb`. The `results` aggregate is worse: an `EXISTS (SELECT 1 FROM jsonb_array_elements(r.pack->'result'->'source_refs'))` over every stored pack, with no index available, scanning up to 8 MiB per row.

`BrainResult.jsx` fires this every 15 s per open article, plus on every `visibilitychange`. `pa_brain_delivery` also has no index for its `(user_id, scope_key, producer_sequence DESC)` access path (PK is `(user_id, event_id)`).

For a co-hosted PA + Brain deployment this is the dominant resource consumer and a self-DoS at modest library sizes. The wide `sources` set is only needed because the citation loop does `context.sources.find(s => s.version_id === claim.source_ref.version_id)`; restricting the aggregate to `p_saved` plus the version_ids in `result.source_refs` removes the problem.

Fix: filter `sources` to the requested item and the pack's referenced versions; drop `raw_text` from the payload and resolve quote bytes in a second targeted query; add `create index on pa_brain_delivery (user_id, scope_key, producer_sequence desc)`; lengthen or event-drive the poll.

### F-8 — No CSRF defense on `POST /api/knowledge-brain`
`knowledge-brain/route.js`

The handler reads `request.body` without ever inspecting `Content-Type`, `Origin`, or `Sec-Fetch-Site`. Given the stated auth model accepts a session (cookies), a cross-origin `<form method="POST" enctype="text/plain">` using the standard name/value JSON-smuggling trick reaches the handler with the victim's credentials. Preflight does not protect a form post, and Next.js route handlers have no built-in CSRF protection.

Impact is blind (no CORS headers, so the response is unreadable) and bounded by unguessable UUIDs:
- `action:'candidate'` and `action:'ack'` need unguessable `grant_id` / `input_sha256` — not practically reachable.
- `action:'value'` needs the saved-URL UUID — not practically reachable.
- **`action:'prepare'` needs nothing.** A forged prepare marks pending events, increments `attempts`, and after three hits pushes every pending event into `explicit_retry_required`. That is off-intent state mutation on the delivery ledger from an attacker-chosen page.

Whether `parseStrict` tolerates the trailing `\r\n` and padding key that the `text/plain` trick produces is the one thing I could not check — if it rejects them, this drops to P2.

Fix: reject any `POST` without `Content-Type: application/json`, and additionally require `Origin` to match or `Sec-Fetch-Site: same-origin`.

### F-9 — `download()` writes to disk with no `refresh()`, and `prepare` targets a silently-wrong scope
`BrainResult.jsx`

`workspace_id` for `prepare`, retry, and delivery-status all come from `view?.owner_scope?.workspace_id`. Three ways this is `null` when it should not be:

1. `refresh()` does `setView(null)` at the top of **every** 15-second poll, so there is a recurring window where `view` is null;
2. when the response is not `ok`, `setView({status: data.error})` — no `owner_scope` at all;
3. immediately after mount.

In all three, the operator exports the **`personal` scope queue** while believing they exported their workspace queue, and the empty result reads as "nothing pending." There is no explicit scope selector and no way anywhere in the UI to enumerate which scopes have pending deliveries — which also means that if a `content_item` ever moves between workspaces, its old-scope events become permanently unreachable (the scope_key is derived from `c.workspace_id` at event time).

Related: that same `setView(null)` on every poll blanks the whole panel and shows "正在核对来源与权限…" every 15 seconds, which makes the result unreadable in practice.

Fix: carry `owner_scope` in component state independent of the transient view; do not null `view` during revalidation (use a separate `revalidating` flag); add an explicit scope selector; add a scopes-with-pending-deliveries listing.

---

## 4. P2

**F-10 — `requireDailyBaseline` does not re-anchor to the stored `payload_digest`.** It recomputes each `payload_manifest` entry's `sha256` from the re-canonicalized pack, but never re-checks `digest(manifest.payload_manifest) === manifest.payload_digest`. Coordinated tampering of a payload *and* its manifest entry passes. The correct anchor — `pa_brain_result.payload_digest`, captured at import — is stored but never read back: `pa_reader_context` returns only `r.pack`. Add `payload_digest` to the context row and compare it in `projectResult` before calling `requireDailyBaseline`. (P2 because the immutability trigger and service-role-only grants already make write access hard.)

**F-11 — The pack is stored parsed as `jsonb`, not as bytes.** `importResult` persists the verified object. On read, `requireDailyBaseline` re-derives hashes from the round-tripped value. Same `jsonb` normalization hazards as F-3 (numeric scale, `\u0000` rejection on insert, non-BMP escaping). Verification is sound only because canonicalization is re-applied — but any drift means a correctly-imported pack becomes undisplayable. Storing the original file bytes (bytea, or the canonical text) and re-verifying against those would make this airtight and remove the whole class.

**F-12 — `trustedConfig` in the candidate route is circular.** `route.js` passes `trustedConfig: {rights: record.rights, grant: record.grant}` and `scope: record.source_ref.owner_scope`, both parsed out of the pack `exportOwnedSource` just produced. `verifyCandidatePack`'s checks against `trustedConfig` are therefore a self-consistency check, not independent verification. It is safe *iff* `exportOwnedSource` resolved those from the DB under `userId` — but the independence the function signature advertises does not exist. Pass server-resolved `{user_id: userId, workspace_id: <from content_item>}` and a DB-read grant. The candidate test has the identical circularity (`trustedConfig` built from the mutated `record`), so it cannot detect this either.

**F-13 — `export_grants` are offered without validity checks.** `readResult` filters `context.configs` by `purpose`/`recipient_system`/`source_ids` only — no `valid_until`, no `confirmed_at`. Expired grants populate the dropdown. It also returns `export_grants` unconditionally, including when the projection status is `withdrawn` or `scope_denied`, so the export UI stays live for a withdrawn source (see F-1). Also, `c.grant` is dereferenced without a null guard; a `pa_bridge_grant` row with `processing_grant IS NULL` throws a `TypeError` into `bridgeError`.

**F-14 — Gapless `producer_sequence` is load-bearing and unguarded.** The cursor loop advances only on `producer_sequence = cur+1`. Gaplessness per `scope_key` currently holds because `pa_bridge_event` bumps `pa_bridge_scope.sequence` under `pg_advisory_xact_lock` *after* validation and any later failure rolls the bump back. Nothing enforces that invariant. Any future path that bumps the sequence and commits without inserting an outbox row stalls the cursor permanently and silently. Worth a comment in the SQL at minimum, and a constraint or reconciliation check ideally.

**F-15 — Naming asserts locality the deployment will not have.** `recipient_system: 'brain-local'`, `'alpha-local'`, `receipt.consumer === 'brain-local'` are hard-coded in the verifier, and the UI tells the operator "导出后交给本机 Brain 消费" and "导出到本机 Alpha 候选包". Under the stated plan — PA and Brain as independent services on the same cloud server — "本机 / local" is false, and it appears inside the consent text the operator reads before ticking the export checkbox. That is a materially misleading consent string, not just a cosmetic label. Either rename the recipient identifiers before any real export, or change the UI copy to state the actual destination.

**F-16 — `PA_BRIDGE_PRODUCER_COMMIT` has no readiness check.** Unlike `PA_READER_BRIDGE_ENABLED`, it is read directly in the candidate branch. If unset, `producer_commit` becomes `undefined`, `canonicalize` drops it, and `buildCandidatePack`'s self-verify fails with a bare `invalid_schema` that gives the operator no hint. Add it to `requireReader`.

**F-17 — `acknowledgeDelivery` commits partially on batch failure.** The loop marks each receipt delivered in its own transaction, then `fail()`s on the first malformed one. The operator gets an error with no indication of how many were applied. Re-submission is idempotent so it is recoverable, but the report is wrong. Validate all receipts before marking any.

**F-18 — `importResult` does not check `owner_scope.workspace_id`,** only `user_id`. Display catches the mismatch, so this is storage pollution rather than a leak — but combined with F-6 (rows can never be deleted) it is permanent pollution. Also, the check-then-insert is racy; a concurrent duplicate returns `revision_conflict` instead of `duplicate`.

**F-19 — `projectResult` performs no source validation when `source_refs` is empty.** The loop body simply never runs, and both `validateLinks`' `containsContent` gate and `requireDailyBaseline`'s trusted-config loop iterate `references.sources`, which is also empty — so a zero-source pack with non-null `displayText` would display arbitrary text with no policy check at all. This is **not reachable via `readResult`**, because `pa_reader_context`'s `EXISTS (... source_refs ...)` never selects such a pack. But `projectResult` is exported and directly invoked by the candidate route and the tests. Add an explicit `if (!pack.result.source_refs.length) return {status:'invalid_schema'}`.

**F-20 — Normalized-text binding is assumed, not verified.** `projectResult` compares `source.normalized_text_sha256` to `claim.span.normalized_text_sha256`, then slices bytes out of `raw_text.replace(/\r\n?/g,'\n')` computed in JS. It never checks that `sha256(normalized) === source.normalized_text_sha256`. The hash agreement and the bytes actually quoted are linked only by the assumption that PA's writer normalizes identically. It fails closed (`citation_invalid`) if they diverge, so this is correctness/availability — but one `sha256()` call makes the binding sound instead of assumed.

**F-21 — Two migration files, one reviewed.** `apps/web/scripts/migrations/0027-pa-reader-bridge.sql` and `supabase/migrations/20260922120000_pa_reader_bridge.sql` both exist in the working tree; I saw only the first. If they have diverged, the environment that runs the Supabase copy has different objects than the one that was tested. Diff them and, if they must both exist, generate one from the other.

---

## 5. P3

- **`labels[view.status]` is an unguarded object lookup.** `projectResult` returns `{status: pack.result.validity}` — a pack-controlled string. `labels['__proto__']` yields an object and crashes the panel on render; `labels['constructor']` renders nothing. Not reachable through a schema-valid pack (assuming `validity` is an enum), but use a `Map` or `Object.hasOwn`.
- **Missing labels** for reachable statuses: `hash_mismatch`, `noncanonical_json`, `invalid_utf8`, `unsupported_version`, `contract_digest_mismatch`, `scope_revoked`, `source_withdrawn`, `revision_conflict`, `superseded`. All fall through to a generic "please refresh" that misdescribes an integrity failure.
- **Error-code spoofing via substring matching.** `valueEvent` does `['scope_denied','source_unavailable',...].find(c => r.error.message?.includes(c))`, and `body.id` is interpolated into Postgres's uuid-cast error message. A client sending `id: "revision_conflict"` forces that code back. No privilege gain, but the codes drive outbox dead-lettering on the client. Same pattern in `readerContext`. Match on `SQLSTATE`/`r.error.code`, or use `raise exception ... using errcode`.
- **`identity()` fails unauthenticated requests as `scope_denied`,** which presumably maps to 403 rather than 401.
- **`/^[0-9a-f-]{36}$/` is not a UUID check** — it accepts 36 hyphens. The DB cast is the real gate.
- **Per-citation retrieval is illusory.** `projectResult` already returns `quote` for every claim in the main response; the `?claim=` endpoint re-fetches data the client has. Harmless (same authorization boundary) but the UI implies on-demand disclosure that is not happening.
- **The import channel cannot carry non-UTF-8 bytes** — `Buffer.from(v)` on a JSON string, round-tripped through `JSON.parse(await file.text())`. Fails closed via `hash_mismatch`, but base64 would be the honest encoding.
- **No `refresh()` after import or ack,** despite the notice saying "刷新后按当前权限展示" — the operator waits up to 15 s.
- **`revoke ... from anon, authenticated` omits `PUBLIC`.** RLS-with-no-policies already denies, so this is belt-only; add `PUBLIC` for the braces.
- **`new URL(...).pathname`** in the test fixtures is not percent-decoded and is wrong on Windows; use `fileURLToPath`.

---

## 6. What the tests do and do not establish

`bridge-reader-result.test.js` genuinely covers: trusted-config presence, withdrawal, scope revocation, owner switch, version drift, grant expiry, shadow-exposure rejection, receipt-to-event-byte binding, and candidate export consent. That is a reasonable spine.

It does **not** cover, and the gaps line up precisely with the findings above:

1. **The citation path.** `fixture()` sets `pack.references.claims = []`, so the quote-byte verification in `projectResult` — the most security-sensitive loop in the file — is never executed. `citation_invalid` is unreachable in the suite.
2. **The trusted-config round-trip** (F-3). `configs` is built from the pack under test. The assertion is reflexive.
3. **The candidate trust boundary** (F-12). `trustedConfig` is built from the same mutated `record` that produces the pack.
4. **All of `delivery.js`.** No JS-level test of `prepareDelivery` / `acknowledgeDelivery` — which is exactly where F-4 lives. The PG tests exercise `pa_reader_delivery`; they cannot see the two-window mismatch, which is a JavaScript bug.
5. **`importResult`** — no test of `scope_denied`, `idempotency_conflict`, or the `jsonb` round-trip from insert back through `pa_reader_context` to display. This is the single most valuable missing test, because it is the one that would catch F-3, F-10 and F-11 at once.
6. **Zero-`source_refs` packs** (F-19).

The fixture comment — "Explicit test doubles of authorized baseline data. Never relabel the S2 operational fixture." — is the right discipline and is correctly observed: the S2 frozen verifier is imported untouched, `FROZEN_RESULT_CONTRACT_DIGEST` is asserted at module load, and nothing in S3 mutates S2 semantics. I found **no S2 changes**.

---

## 7. Deployment posture (PA + Brain as independent co-hosted services)

**Clean:** there is no localhost HTTP dependency anywhere in this code. The transfer is browser-download → operator → browser-upload, which is host-agnostic. The only environment coupling is `PA_READER_BRIDGE_ENABLED`, `PA_BRIDGE_PRODUCER_COMMIT`, and the Supabase service key. The two services share no process, no port, and no filesystem path. This meets the stated constraint.

**Three deployment-specific concerns:**

1. **F-15** — the `*-local` identifiers and the 本机 UI copy will be untrue under co-hosting, and they appear inside consent text.
2. **F-7** — the reader context is the dominant resource consumer and will land on the same box as Brain.
3. The file round-trip now routes source material and reading-value free text through the operator's browser and Downloads directory **even though both endpoints are on the same server**. That is the deliberate trust boundary, and I think it is the right one, but it should be a documented decision rather than an artifact of the local-first origin — otherwise someone will "optimize" it into a direct service-to-service call and silently delete the consent gate.

---

## 8. Recommended order

1. **F-1** — confirm `exportOwnedSource`'s withdrawal check; gate the candidate branch regardless. *(P0 if unchecked)*
2. **F-2** — reset consent state on article change. *(P0 if `exportOwnedSource` ignores `input_selector`)*
3. **F-5** — resolve the `pa_bridge_event` signature question before any deploy.
4. **F-6** — restore account deletion; decide retain-vs-purge on withdrawal.
5. **F-3 / F-10 / F-11** — one PG-backed import→display round-trip test; anchor to the stored `payload_digest`.
6. **F-4** — fix the two-window mismatch and add a quarantine path.
7. **F-8** — Content-Type + Origin check.
8. **F-7** — scope `pa_reader_context` to the requested item; index `pa_brain_delivery`.
9. **F-9** — scope selector and non-blanking revalidation.

Given F-15 and the unresolved conditions on F-1/F-2, I would not authorize the first real sample display or export until items 1–5 are closed. That matches the brief's position that nothing here has operational approval yet.
