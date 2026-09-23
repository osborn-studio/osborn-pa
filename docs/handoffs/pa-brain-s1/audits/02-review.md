# Claude CLI Opus 5 — review

# Independent audit — S1 PA→Brain handoff

Tools were disabled, so this is a read-only review of the diff and new files as given. Everything below is derived from the supplied text; where a finding depends on a file I was not shown, I mark it **[verify]** and give the exact predicate to check rather than asserting it.

## Verdict on the stated evidence

| Claim | Assessment |
|---|---|
| Transaction rollback after forced outbox failure | **Genuinely proven.** `postgres-test.sql` injects a `BEFORE INSERT` trigger on `pa_bridge_outbox` and asserts both `saved_urls.bridge_revision` and `pa_bridge_scope.sequence` are unchanged. That is a real subtransaction rollback on real PostgreSQL, not a mock. |
| CAS / idempotency / immutable versions | Proven for `pa_bridge_event` and `pa_bridge_snapshot`. Immutability tests `UPDATE` only — the `DELETE` half of the trigger is never exercised. |
| Owner isolation | **Overstated.** Only `pa_bridge_snapshot` is tested with a foreign owner. `pa_bridge_event`, `pa_bridge_capture` and outbox reads have no cross-owner test. |
| "Local real PostgreSQL" | **The weakest link.** `test-postgres.sh` hand-builds `auth.users`, `public.saved_urls`, `public.workspace` and bolts `workspace_id` onto `content_item` by hand, then applies 0020 and 0026. It therefore proves the RPCs' *internal* semantics but proves **nothing** about whether 0026 applies to the production schema (NOT NULL columns, existing triggers, real `workspace` column names, RLS interactions). See P0-2. |
| Mocks do not prove transactions | Respected — no such claim is made in the code, and `canonical-store.test.js` stays on the mock/legacy branch. |

Net: the SQL core is the strongest part of this change. The failure modes are concentrated at the **enablement boundary** (what happens on the first day the flag is on, with pre-existing data) and in the **client queue**, both of which are currently untested.

---

## P0

### P0-1 — Turning the flag on makes every pre-existing article unactionable, and the failure is silently permanent
`apps/web/scripts/migrations/0026-pa-bridge.sql` (`pa_bridge_event`), `apps/web/lib/local/outbox.js`

`pa_bridge_event` hard-requires a `pa_source_version` row:

```sql
select * into v from public.pa_source_version where content_item_id=c.id ... limit 1;
if not found then raise exception 'source_unavailable'; end if;
```

The migration backfills `pa_source_link` but **never backfills `pa_source_version`**. Versions are only created by `pa_bridge_capture` (new saves) or a per-item `action:'snapshot'` call. So for the entire existing corpus: mark-read → `source_unavailable` → `bridgeError` maps it to **503 `recoverable:true`** → the outbox retries to `MAX_ATTEMPTS` → dead → the new `blockedKnowledge` set makes every later action on that item `continue` **forever**, with no user-visible state. Meanwhile `knowledge/page.js` has already surfaced a raw Chinese string via `setMutationError`.

This inverts the S1.3 acceptance criterion in the other direction: the user sees "failed", nothing is recorded, and the gap is never explicitly reported.

Minimal fix (two lines, no new migration semantics): the contract already anticipates this — `FeedbackEnvelope.source_ref` is `anyOf [SourceRef, null]`. Drop the hard failure:

```sql
select * into v from public.pa_source_version where ... limit 1;
sr := case when v.version_id is null then null else jsonb_build_object(...) end;
```
and set `history_completeness` to `'unknown'` when `sr is null`. Plus: add a bulk repair command (`bridge-cli snapshot --all`) and an acceptance test "linked item with no version can still be marked read, emits `source_ref:null`".

### P0-2 — `pa_bridge_capture` is the default ingest path under the flag and has zero coverage; its INSERT may not satisfy `content_item`'s constraints
`apps/web/app/api/lib/knowledge/canonical-store.js` (`persistCanonical` bridge branch), `0026-pa-bridge.sql` (`pa_bridge_capture`)

Neither `postgres-test.sql` nor any vitest file calls `pa_bridge_capture`. The new unit test in `canonical-store.test.js` only exercises the legacy branch. Three concrete problems in the untested path:

1. **[verify]** The insert lists only `user_id, canonical_id, title_norm, url_norm, channel, identity_signal, saved_url_id, workspace_id`. The legacy `upsertContentItem` also passes `contentHash`. Check 0020 for `content_item.content_hash` / `canonical_key` / any `NOT NULL` without default — if one exists, every save under the flag throws, is swallowed by `persistCanonical`'s outer `catch { return null }`, and degrades silently.
2. `update public.content_item set ... url_norm=p_url` **nulls out an existing canonical URL** when a re-save carries no URL. Use `coalesce(p_url, url_norm)` (and the same for `channel`).
3. `ambiguous_identity` has **no repair path**. Legacy rows excluded by the `having count(*)=1` backfill can never be linked: the `snapshot` route calls `persistCanonical` → `pa_bridge_capture` → raises → swallowed → `fail('source_unavailable', 'resolve ambiguous canonical mappings')`. The error tells the operator to do something the system provides no command for, and `ambiguous_identity` is not in `recordBridgeEvent`'s `known` list so it surfaces as a retryable 503.

Minimal fix: add `pa_bridge_capture` to `postgres-test.sql` (new item, re-save, renamed re-save, ambiguous item), `coalesce` the update, add `ambiguous_identity` to the non-retryable error set, and ship a `bridge-cli ambiguous --list` + explicit `--link <saved> <item>` repair.

Related, same file: when capture fails, `buildCanonicalMetadata` still emits `canonical_id: identity?.canonicalId` — a derived UUIDv5 that exists in no table. `bridge_state:'snapshot_required'` mitigates it, but the guardrail is "不能仅凭字段名称宣称 canonical 已就绪". When `bridgeEnabled()` and `canonicalRecord === null`, emit `canonical_id: null` and `bridge_state: 'blocked'`.

### P0-3 — The reader never refreshes `bridge_revision`, so the second action on an item deadlocks the queue
`apps/web/app/knowledge/page.js` (`toggleRead`/`toggleStar`/`archiveArticle`), `apps/web/lib/local/knowledge-bridge.js`, `apps/web/lib/local/outbox.js`

`enqueueKnowledgeAction` derives `expected_revision` from `article.bridge_revision` plus `+1` for each queue row still present for that `ref_id`. Nothing ever writes the server's new `state_revision` back — not the optimistic update, not `knowledgeRepo.patchArticle`, not the replay success handler (`outbox.replay(...).catch(()=>{})` discards the result entirely).

Consequences:
- **[verify]** If synced rows are pruned from the outbox table, the *next* action after a successful flush sends a stale `expected_revision` → `revision_conflict`.
- Independent of pruning: a second tab, a second device, the legacy fail-soft path, or an `archive` performed elsewhere bumps `bridge_revision` server-side. The client's cached value is only refreshed on a full list refetch.
- `bridgeError` marks conflicts `recoverable: true` and the outbox retries **the identical body** — a `revision_conflict` can never succeed on retry, and `idempotency_conflict` provably never can. Five attempts later the entry is dead and P0-1's `blockedKnowledge` permanently silences the item.

Minimal fix:
1. `recordBridgeEvent` already returns the envelope; have the replay success path write `event.state_revision` into the local article and rebase any remaining queued entries for that `ref_id`.
2. In `bridgeError`, set `recoverable:false` for `idempotency_conflict`/`scope_denied`/`policy_blocked`/`source_withdrawn`, and have the outbox treat 409/403 as immediately dead rather than burning attempts.
3. On `revision_conflict`, trigger a list refetch and re-enqueue with the fresh revision.
4. Surface blocked items: `summary.blocked` from replay + a per-article `handoff_blocked` flag in the UI. Today the block is invisible, which violates "旧数据覆盖缺口能显式报告".

---

## P1

**P1-1 — Two different auth resolvers for the same request. [verify]**
`apps/web/app/api/knowledge-read/route.js`: the bridge branch uses `resolveAuthorizedUser(request)`; three lines later the legacy branch uses `resolveUserIdOrOwner(request)`. The reader sends `hdrs` built from `TOKEN` (`components/knowledge/helpers`). If `resolveAuthorizedUser` does not accept that bearer credential, **every** reader mutation 401s the moment the flag is on. Check the two resolvers and add a route test that sends the reader's exact headers.

**P1-2 — Status→event-type mapping is reused without verification. [verify]**
Same file: `KNOWLEDGE_STATUS_EVENTS[status]` is fed straight into the RPC, whose enum is `knowledge.read|unread|starred|unstarred|archived|unarchived`. The reader emits statuses `read|unread|star|unstar|archive|unarchive`. If the existing map's values are, say, `knowledge.star`, all star events fail pre-commit with `invalid_schema`. Add a table-driven test asserting every accepted `status` maps to a value in the SQL enum — this is cheap and closes a whole class of silent breakage.

**P1-3 — `requireBridge` failure takes down the article list.**
`apps/web/app/api/knowledge-list/route.js`: `if (bridgeEnabled()) await requireBridge(getServiceSupabase());` throws a bare `Error` with a `code`; there is no `bridgeError` handling in this route, so a missing/revoked RPC or a transient Supabase error breaks reading entirely. Blocking *handoff* on readiness is correct; blocking *reading* is a reader regression. Wrap it: on failure, drop `bridge_revision` from `baseCols` and return `history_completeness:'unknown'`. Also note `bridgeEnabled()` is evaluated twice and `requireBridge`'s result is discarded — an extra RPC round-trip on every list request.

**P1-4 — Workspace-shared rows become unactionable under the flag. [verify]**
`pa_bridge_event` requires `saved_urls.user_id = p_user`. A workspace member acting on a row owned by someone else gets `scope_denied` (403) where the legacy `applyReadScope` path permitted it. Also confirm the workspace branch of `knowledge-list` selects `bridge_revision` — if it doesn't, shared rows arrive without a revision and `enqueueKnowledgeAction` throws the Chinese error for every action on them.

**P1-5 — Post-commit envelope validation converts a *successful* handoff into a client-visible, unretryable failure.**
`apps/web/app/api/lib/bridge/service.js`: `validate('FeedbackEnvelope', data?.event)` runs **after** the RPC has committed state + outbox row. If it fails (most likely trigger: a legacy `content_item.canonical_id` that isn't a v1–v8 UUID, since `source_id` is copied from it and the schema pattern is strict), the client is told 400, retries, gets `status:'duplicate'` with the same stored envelope, fails validation again, and dies after 5 attempts — while Brain has the event and PA has the state. This is the mirror image of the S1.3 criterion. Fix: validate the inputs pre-RPC and, on post-commit validation failure, return 200 with `delivery:'outbox_pending'` plus a server-side alarm; never re-validate a `duplicate`'s stored envelope into a client error.

**P1-6 — `occurred_at` is the server commit time, not when the user acted.**
`pa_bridge_event` sets `occurred_at = received_at = clock_timestamp()`. The entire point of the outbox is offline queueing, so an action taken at T0 and synced at T1 is recorded at T1. Every downstream reading-behaviour analysis in S2 inherits this error. Fix: the client stamps `occurred_at` at enqueue; the server clamps to `[received_at - maxSkew, received_at]` and records the basis.

**P1-7 — `state_after` timestamps are timezone-dependent.**
`jsonb_build_object('read_at', s.read_at, ...)` renders `timestamptz` using the session `TimeZone`, producing `...-07:00` offsets rather than `Z`. `state_after` is `{"type":"object"}` in the schema so validation doesn't catch it, but replay comparison and any digest over the envelope become connection-dependent. Fix: `to_char(... at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` for those fields too, matching `occurred_at`.

**P1-8 — Archiving destroys the original read timestamp.**
`pa_bridge_event`: `read_at = case when p_type in ('knowledge.read','knowledge.archived') then clock_timestamp() ...`. Archiving an already-read item **overwrites** `read_at`. The spec's rule is that archive has a read side-effect, not that it rewrites history. Fix: `coalesce(read_at, clock_timestamp())` for the `knowledge.archived` case. The current test (`read_at is not null`) cannot catch this.

**P1-9 — `first_observed_at` for repaired legacy items is the repair time, and the pack doesn't say so.**
`pa_bridge_snapshot` uses `clock_timestamp()` for `first_observed_at`. The `snapshot` route correctly returns `observation_basis:'repair_time_not_original_capture'` — but that flag is **dropped**; `sourceVersion()` in `repository.js` never carries it into `SourceVersion`, so the exported pack presents a repair timestamp as an observation time with no marker. Fix: persist a `first_observed_basis` column and emit it (or a frozen `pa.observation_basis` extension) in `SourceVersion`.

**P1-10 — New FKs and the immutability trigger break deletion. [verify]**
`pa_source_link.saved_url_id references public.saved_urls(id)` with no `ON DELETE`, and `pa_bridge_immutable` blocks `DELETE` on `pa_source_version`/`pa_bridge_outbox` unconditionally. Any existing delete endpoint for saved articles now fails with an FK violation, and user/data deletion is impossible. The rollback script does **not** drop these triggers or the FK, so rollback doesn't restore prior behaviour either. Fix: `on delete cascade` on `pa_source_link`, and a `service_role`-only purge function that is exempt from the immutability trigger (guarded by a session flag), plus drop the triggers in the rollback.

**P1-11 — `pa_bridge_ready()` does not check readiness.**
```sql
create function public.pa_bridge_ready() returns jsonb ... $$ select jsonb_build_object('version','1.0','ready',true); $$;
```
The entire "verify the migration before enabling" story rests on this returning `true` unconditionally. Only the function's *existence* is actually tested. Fix: assert `to_regclass` for all four tables, the two `saved_urls` columns, and the presence of the three RPCs; return a `migration_version` and have `requireBridge` pin it.

**P1-12 — Legacy-path regression in the non-bridge branch of `persistCanonical`.**
`canonical-store.js`, the new stable-identity lookup runs on **every save with the flag off** — i.e. the default path today:
- `.maybeSingle()` errors when more than one `content_item` shares a `url_norm` for one user; `if (error) throw error` propagates to the outer catch, so `persistCanonical` returns `null` and the canonical row is **not written at all**. Previously the upsert succeeded. Use `.order(...).limit(1).maybeSingle()` and treat a lookup error as "no stored identity", not as a fatal.
- The URL fallback can adopt a canonical_id belonging to a **different** `saved_url_id`. **[verify]** whether 0020 has a unique constraint on `canonical_id` — if so, the upsert now retargets the other row and overwrites its `saved_url_id`/`title`. Guard: only adopt when the matched row's `saved_url_id` is null or equals `savedUrlId`.
- Two extra round-trips per save.

**P1-13 — `contract_digest` equality freezes the contract permanently.**
`pack.js`: `if (m.contract_digest !== CONTRACT_DIGEST) fail('hash_mismatch')`. Any future additive edit to `contracts.schema.json` — including a typo fix — makes **every previously exported pack unverifiable**, which contradicts "未来消费者可增加命名扩展字段" as an evolution strategy. Fix: accept a set of known-good digests keyed by a `contract_version` field, and record both in the manifest.

**P1-14 — `producer_commit` cannot express a dirty build.**
`verify-postgres.mjs` runs `git rev-parse HEAD` — the working tree is dirty right now — and the Manifest schema pins `^[0-9a-f]{40}$`, so `-dirty` cannot be represented. The provenance field asserts a clean build that may not exist. Fix: widen to `^[0-9a-f]{40}(-dirty)?$` or add `build_clean: boolean` (required). Also `PA_BRIDGE_PRODUCER_COMMIT` being unset yields a bare `invalid_schema` with no recovery text — add an explicit check.

**P1-15 — Replay ordering depends on unspecified `listPending()` ordering. [verify]**
`outbox.js`: the new head-of-line blocking is correct *only if* `pending` is in enqueue order. Nothing in the diff guarantees it. Sort the reliable-knowledge entries by `created_at`/autoincrement id explicitly, and add a test with interleaved entities and out-of-order `updated_at`. Related P2: legacy (non-`knowledge:event:`) entries are not blocked and can overtake reliable ones after a flag flip-off.

**P1-16 — Bearer token is persisted into IndexedDB at enqueue time.**
`knowledge-bridge.js` stores `headers: hdrs` in the outbox row. Beyond storing a credential at rest, a rotated/expired token means every queued replay 401s → dead → permanent block. Build headers at send time in the replay fetcher instead.

**P1-17 — Duplicated migration source. [verify]**
`apps/web/scripts/migrations/0026-pa-bridge.sql` and `supabase/migrations/20260922090000_pa_bridge.sql` are both untracked-new. Only the former is executed by `test-postgres.sh`, while Supabase CLI applies the latter. Confirm they are byte-identical, or generate one from the other and test the one that actually ships.

**P1-18 — The PostgreSQL suite is not wired into any npm script.**
`package.json` gains only `ajv`. `test-postgres.sh` is manual-only, Mac/Homebrew-only, and pins port 55439 with no in-use guard. The only real transactional evidence in this change will rot. Add `"test:pg"` and reference it in `HANDOFF.md`.

**P1-19 — Scope migration silently breaks the outbox cursor.**
`producer_sequence` is per `scope_key` (`user:workspace`). If a `content_item.workspace_id` ever changes, subsequent events land in a different scope with a restarted sequence; a consumer polling `?workspace=` with an `after` cursor silently misses or re-reads. Either freeze `scope_key` at first event, or emit an explicit scope-move marker. No test covers it.

**P1-20 — `replaceOwned` is untested dead weight on a shipping surface.**
`knowledge-supabase.js` + `deps.__overwriteExistingId` in `knowledge-save.js`: no caller in the diff, no test, a private dunder dep, and it updates neither `url` nor `channel` (so an overwrite can silently diverge identity from content) while `obsidianPath === undefined` leaves the column unchanged, unlike `create`. Either remove it from this change or give it a test and explicit `saved/queued/duplicate` semantics.

---

## P2

- **`pa_bridge_scope.revoked_at` is irreversible** and blocks export for the *entire* scope, including unrelated sources, with no `scope.restored` control. Defensible, but it must be stated in `HANDOFF.md`.
- **`pa-text/1.0` is implemented four times** (SQL check constraint, SQL function, `pack.js` verify, `fixture.js`) and `fixture.js` only replaces `\r\n` while the others also fold lone `\r`. No test pins the three against a shared vector set.
- **`pa_bridge_outbox` can never be pruned** (immutability trigger covers `DELETE`) and has no retention policy or index other than the two keys.
- **`bridgeError` status mapping**: `policy_blocked`/`source_withdrawn` return 503, `hash_mismatch`/`unsupported_version`/`invalid_path`/`input_limit` return 503. Rights denials and malformed input are not service outages; return 403/400 so clients stop retrying.
- **`{...result, id, status}`** in `knowledge-read` lets the route's `status` ("read") overwrite the RPC's `status` ("accepted"/"duplicate"), so the duplicate signal is lost. Rename or spread `result` last.
- **`bridge-cli.mjs` `--workspace` omitted** yields `workspace_id: undefined` → `canonicalize` throws a bare `invalid_schema`. Default to `null`. Also `writePackDirectory` uses non-recursive `mkdir`, so a nested `--out` fails with ENOENT, and the export ledger lands in `dirname(--out)` (the repo root for a bare name).
- **`api()` in the CLI** parses the response body even on non-2xx; an empty error body surfaces as `invalid_schema` and masks the real status.
- **`ownedSource`/control actions** don't validate `savedId`/`id` as UUIDs before hitting PostgREST, so malformed input becomes a 503 `bridge_unavailable` instead of a 400.
- **`snapshot_ref` is free-form in the schema** but `verifySourcePack` hard-codes `'snapshots/raw.txt'`; a non-default value builds then fails its own internal verify with a confusing error.
- **`ajv: "8.20.0"`** is the only exact pin among carets — **[verify]** that version resolves in `package-lock.json`. Also **[verify]** that `import schema from './contracts.schema.json' with { type: 'json' }` survives the Next.js bundler for a route-adjacent module on the deployed Node version.
- **`error.message?.includes(code)`** for error classification is fragile; use SQLSTATE (`errcode`) via `raise exception ... using errcode=...`.
- **`readOutbox` `limit(100)`** with no `has_more`; a consumer can only infer truncation from the count.
- **`crypto.randomUUID()`** is undefined outside a secure context (plain-http LAN dev), throwing into `mutationError`.
- **`source_asset` is never written in the bridge branch** (`pa_bridge_capture` returns `assetId: null`). **[verify]** nothing downstream reads content from `source_asset`.
- **`ensurePersonalWorkspace(scope)` return shape** — `workspace?.id` may be `undefined` if it returns `{ workspaceId }` or a bare id; the bridge branch also returns before `stampPersonalWorkspaceIfUnassigned`, so items captured under the flag may never be stamped into the personal workspace and disappear from workspace-filtered lists.

---

## Missing acceptance tests, ranked

1. **`pa_bridge_capture` end-to-end in `postgres-test.sql`**: new save, re-save identical (no new version), re-save with changed content (new version + `supersedes`), renamed title (same `source_id` and `version_id`), URL-less re-save (must not null `url_norm`), ambiguous legacy row (`ambiguous_identity` + a working repair). *Currently zero coverage of the default ingest path.* (P0-2)
2. **Linked item with no `pa_source_version` → behaviour event succeeds with `source_ref:null`.** (P0-1)
3. **Post-sync revision propagation**: enqueue read → replay success → enqueue star → assert `expected_revision === 1`; and a second-client bump → conflict → refresh → re-enqueue → success. (P0-3)
4. **Conflict handling in `outbox.replay`**: 409 must not consume attempts and must not dead-block the item; blocked items must appear in the replay summary and in the UI.
5. **Status→event-type exhaustiveness** across all six reader statuses. (P1-2)
6. **`knowledge-list` with `pa_bridge_ready` failing** must still return articles. (P1-3)
7. **Owner isolation for `pa_bridge_event`, `pa_bridge_capture`, `readOutbox`**, plus `DELETE` on `pa_source_version`/`pa_bridge_outbox` against the immutability trigger.
8. **Out-of-order event replay** — the explicit S1.3 criterion "乱序事件不能让最终状态倒退" is currently only covered by CAS on the write side. Shuffle the exported events, fold them by `state_revision`, assert the projection equals the DB row.
9. **Migration applied to the real schema**, not the hand-rolled harness tables. Even a one-off `supabase db reset` + 0026 in CI would close the largest evidence gap.
10. **Workspace-shared row** behaviour under the flag, and scope-key/cursor stability when `workspace_id` changes.
11. **`pa-text/1.0` agreement** across SQL and JS on CRLF, lone CR, BOM, and combining sequences.
12. **`content_unavailable` from a real bookmark row** (today only fixture-level) reaching `content_unavailable` in a pack with no snapshot file.
13. **Post-rollback**: legacy reader path still functions after `0026-pa-bridge.rollback.sql` runs.

---

## What is solid

Worth keeping as-is: the forced-failure rollback proof; CAS + per-user advisory lock + `(scope_key, producer_sequence)` uniqueness in one transaction; the request-body comparison for idempotency (jsonb equality, so key order can't cause a false conflict); the `archive` test asserting exactly two `knowledge.read` events (no fabricated read); the deny-by-default grant posture (RLS on, `revoke` from `anon`/`authenticated`, `service_role`-only RPCs, `external_model_processing` requiring an explicit allowlist); `files.js`'s O_NOFOLLOW + inode-recheck + `nlink` handling; and the separation of `payload_digest` from `pack_id`/`created_at` so re-export is deterministic. The head-of-line blocking in `outbox.js` is the right shape — it just needs a guaranteed order and a visible blocked state.
