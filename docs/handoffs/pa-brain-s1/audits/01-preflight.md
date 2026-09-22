# Claude CLI Opus 5 — preflight

## Preflight audit — S1 (no tools used; analysis of the plan text + the three files provided)

### Blockers (plan assumes something the code does not provide)

**1. "重命名保持 ID" is impossible with the current identity function.**
`deriveCanonicalIdentity` keys on `title:${titleNorm} ${corroborator}`. A retitle produces a different `canonical_id`, so `upsertContentItem`'s `onConflict: user_id,canonical_id` inserts a *second* row. The S1.1 acceptance criterion contradicts shipped behavior. Two options: (a) flip to URL-primary — re-mints every existing id, needs a mapping migration; (b) additive `canonical_alias(derived_key → item_id)` table so derived ids become *lookup keys*, not identity, and URL resolves a retitle onto the existing item. Recommend (b). Either way you now need a merge/split story: the exporter must emit the surviving id plus superseded ids, or Brain will silently fork.

**2. Identity is unstable across capture-time field availability.** The signal ladder (`url > content > author > title-only`) means the same article saved first without a URL and later with one yields two different ids. Same for the content-hash branch when extraction fails once. Expect duplicate `content_item` rows in real data *today*; the exporter will emit them as distinct SourceRefs. Audit the existing table for this before designing the pack.

**3. Normalizer drift silently re-mints all ids.** Any future change to `normalizeUrl`/`normalizeTitle`/`contentHash` in `dedup.js` changes every derived id. Persist `canonical_key` and a **keying-scheme version** on the row, never recompute for existing rows, and have the exporter emit the *stored* id — never call `deriveCanonicalIdentity` at export time.

**4. There is no version entity.** The plan says "复用 PA 既有 canonical item/version ID"; migration 0020 has `content_item` + `source_asset` only. Worse, `upsertContentItem` **overwrites** `title_norm`/`url_norm`/`content_hash` in place — the exact fields an immutable `source_version` would snapshot. Prior state is already lost on every re-save. New `source_version` rows must be written in the same statement/transaction as the upsert, or you snapshot post-mutation state and "旧版本摘要不变" is untestable.

**5. Status + event + outbox cannot be made transactional by wrapping the existing code.** `knowledge-read/route.js` uses `getSupabase()` for the UPDATE and `getServiceSupabase()` for the append — two clients, two PostgREST round-trips. This has to become one SECURITY DEFINER RPC. Two traps there: set `search_path` explicitly, and **do not trust a passed-in `user_id`** — derive from `auth.uid()` or re-verify ownership inside the function, or the RPC is a cross-tenant escalation reachable by anything holding `INBOX_TOKEN`.

### Real bug in existing code

**`recordSourceAsset` duplicate path never finds the row.** Insert writes `uri || null` / `byte_hash || null` (NULLs), but the conflict fallback queries `.eq("uri", uri || "")` and `.eq("byte_hash", byteHash || "")`. `= ''` does not match NULL, so a genuine duplicate returns `null`. The DB index dedups (via `coalesce(...,'')`) but the app can't read back the id. Since the exporter's "snapshot present" check will lean on `source_asset`, fix this first (use `.is()` for nulls, or match on coalesce). Related: error classification by `/duplicate|unique/i` on the message is locale/driver-fragile — switch to PG code `23505`.

### Concurrency / idempotency traps

- **No revision column exists.** "乱序事件不能让最终状态倒退" is unachievable with timestamp writes — a delayed `unread` clobbers a newer `read`. Add a per-row revision, fence the UPDATE on `expected_revision`, return 409. Decide granularity now: a single per-row revision makes concurrent `star` and `archive` conflict even though they touch different columns; handle by re-reading and re-checking the action's precondition, never blind retry.
- **Ambiguous commit.** An RPC timeout means *unknown*, not failure. The response must be a retryable state; the client reuses the same `event_id`. Correspondingly: when probing "RPC not installed," match only the specific missing-function code (`PGRST202`/`42883`) once at flag-check and cache it. Falling back on *any* error will silently downgrade to fail-soft mid-incident and lose events — and may double-apply after a timeout that actually committed.
- **Idempotency key semantics.** Unique on `(user_id, event_id)`, store a request fingerprint so same-key/different-body is a 409, and store the response so retries return byte-identical output. Validate `event_id` as UUID with the same regex already applied to `id`. Add a retention policy — this table grows forever otherwise.
- **`archive` overwrites `read_at` unconditionally**, destroying the first-read timestamp and producing a `read_at` with no corresponding read event. That is the projection/event divergence the plan blames on legacy data — it is being created by new writes. Use `coalesce(read_at, now())`.
- **Define `read`→`read` (already read).** A fresh `event_id` for a repeat action currently emits a second `knowledge.read`. Decide no-op vs reaffirm event explicitly; downstream replay depends on it.

### Export pack traps

- **Deterministic digest** requires canonical JSON (stable key order, explicit Unicode normalization, no floats), fixed file ordering, LF-normalized text, and archive mtimes/modes zeroed — or hash a manifest of per-file SHA-256s rather than the archive bytes. Keep `generated_at`/exporter version *outside* the hashed region.
- **Path safety on macOS**: beyond `..`/absolute/symlink, reject case- and NFC/NFD-collisions between entries (they merge on extraction), NUL/backslash, and enforce per-entry + total size caps at write time.
- **Domain whitelist** must be public-suffix-aware (`evil-github.com` must not match `github.com`), punycode-normalized, and evaluated against the stored `url_norm`, never raw input.
- **Rights are evaluated at export, but files can't be recalled.** `source.withdrawn`/`scope.revoked` have no target once a pack is on disk. Keep a local export ledger (what left, when, under which grant) and embed grant expiry + "re-verify control events before use" in the manifest.
- **`content_unavailable`** must be structurally distinct from empty content, with a schema assertion that the fulltext field can never be populated from a summary field.
- **`persistCanonical` swallows everything and returns null**, so missing canonical rows are invisible. The exporter correctly blocks, but there is no queryable repair list — add a persisted canonical-state marker on `saved_urls` (or a reconciliation query) so "blocked" comes with the fix path the plan demands.
- **`content_item.saved_url_id` is a one-way, last-non-null link.** One canonical item reached via two channels has two `saved_urls` rows; behavior events keyed to one row will be missed by an exporter that joins the other. Model this as many-to-one before writing the exporter join.

### Scope / process

- **Service-role everywhere = no DB-level tenant defense.** The cross-user non-leak acceptance rests entirely on callers remembering `scope.userId`. The exporter is a new privileged path — route it through one scoped repository function and add a test that a scope-less call throws rather than returns rows. Keep the existing 404-for-other-users behavior (don't add "exists but denied") in the exporter too.
- **`privilegedAuth` + `resolveUserIdOrOwner` owner-fallback** collapses attribution to a single identity; verify `applyReadScope` is not a pass-through in owner mode before claiming per-owner rights grants mean anything.
- **Vitest against mocked Supabase cannot prove atomicity.** "模拟事件写失败不会出现状态完成且对外交接成功" needs a real Postgres harness for the RPC; a mock returning an error proves nothing about rollback. Budget for that harness in S1 or downgrade the claim.
- **Flag matrix is 2×2** (flag on/off × `event_id` present/absent). Test all four, and record `history_completeness` per item, not per deployment.
- Do **not** introduce any `ENABLE ALWAYS` write fence in S1 — it would break capture-v2 and the Safari/Chrome clippers. Ship reversible down-migrations even without production deploy.
- Move `KNOWLEDGE_STATUS_EVENTS` out of the route file into `lib/` before the exporter imports it, or you pull the Next runtime into exporter tests.
