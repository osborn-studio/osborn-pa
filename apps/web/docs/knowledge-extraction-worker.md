# Trusted public-web extraction worker (P15 increment)

Bounded increment that closes the capture → verified extraction → pinned
scoring → reader loop for **public HTTPS web pages only**. It reuses the
existing immutable `knowledge_content_revision`, `knowledge_job`,
`knowledge_capture` RPC and `knowledge-score-worker.mjs`; no new content store,
route, GUI change, package, flag default or production activation is included.

Files: migration `supabase/migrations/20260920150000_knowledge_extraction_jobs.sql`
(+ rollback), extractor `apps/web/app/api/lib/knowledge/public-extractor.js`,
parser isolation `public-extractor-isolation.js` + thread entry
`public-extractor-parser-thread.js` (same directory), worker
`apps/web/scripts/knowledge-extract-worker.mjs`, unit tests
`knowledge-public-extractor.test.js` / `knowledge-parser-isolation.test.js` /
`knowledge-extract-worker.test.js`, and the PostgreSQL harness
`apps/web/scripts/test-knowledge-extraction-db.mjs`.

## What this does and does not claim

- It publishes trusted revisions for pages this worker can fetch itself over
  HTTPS from a globally routable address. Paid OCR/ASR stays **OFF**; nothing
  here calls a paid provider.
- The three protected channels (WeChat `mp.weixin.qq.com`, Xiaohongshu
  `xiaohongshu.com` / `xhslink.*`, Xiaoyuzhou `xiaoyuzhoufm.com`) are honestly
  published as `blocked` with `reason_code=protected_channel:<name>`. That is a
  **remaining product gap**, not one-share acceptance. No challenge bypass,
  private-session scraping or cookie forwarding exists or is planned here.
- All test fixtures are synthetic HTML served from memory. They prove the
  contract and the database transitions. They are **not** real phone-share or
  publisher acceptance evidence.
- A client-supplied `full_page` body remains an unverified candidate. The worker
  never reads it as proof; it fetches the page itself.

## Database contract (service_role only)

| RPC | Purpose |
| --- | --- |
| `knowledge_extract_jobs_claim(batch≤5, lease 1–300s)` | Claims due `extract` jobs for resolved items with a URL only. Text notes and `pending_resolution` short links are never claimed. Removed items, missing candidates and epoch mismatches are cancelled; unsupported payloads and attempt≥5 are dead. |
| `knowledge_extract_job_input(job, token)` | Metadata only: URL, channel, title, frozen epoch, candidate/current revision ids, formats and hashes. No body text. |
| `knowledge_extract_job_renew(job, token, seconds)` | Heartbeat. |
| `knowledge_extract_job_fail(job, token, code)` | 1/5/30/120-minute backoff with jitter; fixed codes only (`EXTRACT_WORKER_FAILED`, `EXTRACT_FETCH_FAILED`, `EXTRACT_INPUT_INVALID`). |
| `knowledge_extract_job_complete(job, token, result)` | Atomic publication (below). |

Lock order is the same as capture and removal/erase: account row → item row →
job row. Every fenced call re-reads the account `capture_epoch` and compares it
with the job's frozen `capture_epoch`; an erased or revoked epoch cannot read,
renew, fail or publish even with a live lease. Removed items fence the same way.

Publication validates the result against the pinned extractor contract
(`extractor_version=public-web-extractor-v1`, outcome ∈ complete/partial/
blocked/failed, `format` markdown/text, body hash recomputed in SQL, BCP-47-ish
language, six-domain enum or null, reason code required unless complete,
`article_format` required only when complete, no reserved metadata keys, 2 MiB
body cap, blocked/failed carry no text), then in one transaction:

1. Inserts an immutable trusted revision, or reuses an existing same-item
   revision with identical bytes, format, state, extractor, language, domain
   and provenance labels (`reused_revision=true`).
2. Moves `content_item.current_revision_id` only when appropriate: a `complete`
   revision replaces current only when the locked item row version equals the
   version captured at claim/reclaim. Any intervening version change, including
   a newer unverified capture, means `stale=true` (recorded but not current).
   Partial/blocked/failed also require this fence and no current revision.
   An unverified capture candidate is therefore never hidden by a failure and a
   complete original is never downgraded.
3. Enqueues **exactly one** `score` job for a complete revision, keyed by
   revision id + pinned engine/config/normalization hashes, so the existing
   score worker consumes it unchanged.
4. Marks the job `succeeded`, keeping `extract_completed_token/until` for a
   read-only replay of the same commit; after that deadline or with any other
   token the call is `EXTRACT_LEASE_LOST`.

Capture receipts, collection events, `saved_urls` and the `articles_queue`
projection are never touched. Source metadata records `content_kind`
(`original` for complete/partial, `none` otherwise), `original_title`,
`capture_method=public-web-extractor`, `reason_code`, job/receipt/candidate/
epoch provenance, the requested URL, final URL, HTTP status and every
completeness check.

## What `complete` verifies (positive contract)

`complete` is asserted only when all of the following hold on the whole,
untruncated document. A fully received HTML document is never by itself
evidence of a full article.

1. Exactly one explicit article container: one top-level `<article>`, else one
   `<main>`, else one `[itemprop=articleBody]`. Otherwise `partial` with
   `no_explicit_article_container` / `multiple_article_containers`.
2. Readability yields at least two real paragraphs and 200 visible characters.
3. No password login form, no JSON-LD `isAccessibleForFree=false`, no
   paywall/regwall/metered markup.
4. No continuation marker (`阅读全文`, `展开全文`, `Continue reading`, `Read
   more`, `Next page`, `剩余 N%`, pagination/load-more classes, `rel=next`) in
   the **source container before pruning**, in the extracted article, or in the
   head. English markers are matched on space-preserving normalized text; CJK
   markers on whitespace-stripped text.
5. `og:type`, when present, names an article/news/blog/post page.
6. Full text coverage in both directions on a whitespace-, punctuation- and
   Markdown-insensitive alphabet, **order- and multiplicity-aware**: the source
   container's visible text blocks, in document order, must each be found in
   the extracted text at or after where the previous block ended, and every
   extracted block must be found in the container the same way. Merging
   adjacent blocks is fine; reordering, dropping one copy of a repeated block
   (e.g. a disclaimer shown twice), or dropping a short block whose text also
   occurs inside a longer paragraph all make the page `partial`
   (`container_text_not_covered`). Every non-empty visible block participates,
   including text inside `header`, `aside`, `footer`, `nav`, `button` and
   `form` **of the selected container** and single characters such as a
   standalone `不` or `0`; only `script`/`style`/`template`/`noscript`,
   drawn or embedded media, form-control values and unrendered (`hidden`,
   inline `display:none`/`visibility:hidden`) subtrees are excluded.
   `aria-hidden` text is still visible and is not excluded. Readability
   normally removes an `h1` equal to the page title; that title is preserved
   in `original_title`, so exactly ONE missing title block is accepted, and
   only when the title occurs nowhere in the extracted text. Markdown syntax
   cannot inflate coverage; a dropped final paragraph is detected.
7. If JSON-LD declares `articleBody`, every non-empty comparable sentence segment is present in order and with its full multiplicity, including single-character content. Length ratios are not used.
8. The container has no `img/picture/svg/canvas` or embedded media. A text
   placeholder is not the original image, so such pages are `partial` with
   `images_omitted` / `media_omitted` and the text is still kept.
9. The Markdown body fits 2 MiB; larger bodies are `blocked: oversize`, never
   truncated.

Anything ambiguous stays `partial` (text kept, reason recorded) or `blocked` /
`failed` (no text). Readability remains a heuristic: the contract proves the
extracted text equals the page's own single article container, not the
publisher's intent. `article_format=longform` needs ≥1000 visible characters
and ≥4 substantial paragraphs; otherwise `short`. HTML is converted to inert
Markdown text (headings, lists, quotes, code fences, tables, `[image: alt]`
placeholders, `https` links only); scripts never run and no subresource loads.

Provenance is explicit: `language` comes only from `<html lang>` (or the
operator `--language` override); `domain` is `null` (`not_applicable` for the
scorer) unless the operator passes one of the six enum values. Nothing is
silently labelled finance or high quality.

`extractor_version` stays `public-web-extractor-v1`: the result shape, reason
code grammar and every existing reason code are unchanged, and the coverage
rule now checks visible and declared text more carefully. Explicitly hidden markup is excluded from visible-source evidence; this can also remove prior false negatives. Because activation has been OFF throughout, no
production revision was produced by the earlier rule; if any pre-existing
`complete` revisions exist in a staging copy they remain valid rows and are
simply not re-evaluated. A version bump would force a schema-side allowlist
change for no contract change, so it is deliberately not done.

## Parser isolation (jsdom + Readability off the worker event loop)

`extractPublicArticle` never parses HTML in-process. After the bounded fetch it
calls `extractArticleIsolated`, which runs the pure `extractArticleFromHtml`
contract inside a fresh `node:worker_threads` Worker
(`public-extractor-parser-thread.js`) and there is **no in-process fallback**:

| Bound | Value | Enforced by |
| --- | --- | --- |
| Input | ≤ 4 MiB HTML (`LIMITS.maxHtmlBytes`) | parent, before any thread is spawned (`blocked: oversize`) |
| Wall clock | 20 s spawn + module load + parse (`PARSER_ISOLATION.timeoutMs`) | parent timer → `worker.terminate()` → `failed: parser_timeout` |
| Heap | 768 MiB old generation, 64 MiB young, 8 MiB stack (`resourceLimits`) | V8; `ERR_WORKER_OUT_OF_MEMORY` → `blocked: parser_resource_exceeded` |
| Environment | `env: {}`, `execArgv: []`, `argv: []` | Worker options; the thread has no `process.env`, no service key, no exec flags |
| Scripts / network | disabled | jsdom defaults (no `runScripts`, no `resources`); thread has no transport |
| Output | validated shape, `body_text` ≤ 2 MiB, ≤ 48 primitive `checks`, title ≤ 1024 chars, BCP-47 language, fixed reason grammar | parent `sanitizeParserResult` → otherwise `failed: parser_result_invalid` |
| Logs | thread stdout/stderr captured and discarded; jsdom uses a listener-less VirtualConsole | no page-derived text reaches worker logs |
| Cleanup | every terminal path clears timers, terminates the thread and waits (≤ 2 s) for its exit | `checks.parser_exit_code` records 0 (exited by itself) or 1 (terminated) |

The thread reports `ready` only after `public-extractor.js`, `jsdom` and
`@mozilla/readability` are loaded (a shared atomic flag the parent reads
synchronously, plus a message), then posts exactly one `result`. Failures
before `ready` (missing module, heap too small to load jsdom, wrong entry) are
an environment problem and are thrown as a retryable
`ExtractionTransientError('parser_unavailable')`, never published as a page
outcome. Failures after `ready` are attributed to the page and published with
no text: `parser_timeout`, `parser_error` (parser exception caught in the
thread), `parser_crashed` (uncaught), `parser_exited` (no result),
`parser_result_invalid` → `failed`; `parser_resource_exceeded` → `blocked`,
like `oversize`. Exception messages never leave the thread. The thread entry
module refuses to run on the main thread or without the isolation module's
`workerData.kind`, and it imports only the pure parser, so a thread can never
spawn threads. The pure `extractArticleFromHtml` stays exported for tests and
harnesses; production callers must not use it directly.

Cost: one thread per parse (~0.3–0.5 s of module load on a laptop). Deeply
nested markup makes Readability superlinear; a synthetic 4 000-level nesting
that would block an in-process loop for minutes returns `failed:
parser_timeout` within the deadline plus grace. Tests inject only the thread
entry (`isolation.workerUrl`) or limits; the spawn path, options and
validation are always the production ones.

## Network safety

- HTTPS only, default port, no credentials in the URL, no IP-literal hosts,
  reserved/metadata host names refused (`localhost`, `.local`, `.internal`,
  `.arpa`, `.onion`, `metadata.*`, `instance-data.*`, `kubernetes.default.svc`).
- Every hostname is resolved with `dns.lookup({all:true})` under a 5 s
  deadline; late resolver callbacks are ignored. **All** returned addresses must
  be globally routable. Rejected: IPv4 private/loopback/link-local/CGNAT/
  documentation/benchmark/multicast/reserved; IPv6 unspecified/loopback/
  IPv4-mapped and IPv4-compatible/NAT64/6to4 (classified by the embedded IPv4),
  ULA, link/site-local, multicast, discard, documentation, and the whole IANA
  special-purpose block `2001::/23`.
- The connection is pinned: the socket's `lookup` returns exactly the validated
  address, TLS SNI and certificate checks use the hostname. DNS rebinding
  between check and connect is therefore impossible.
- Redirects: max 3, each hop re-validates the URL policy, re-checks protected
  channels and re-resolves/pins DNS. No cookies, headers or credentials travel
  between hops.
- Timeouts: 5 s connect, 10 s absolute headers (including slow-drip peers), 15 s body. Caps: 4 MiB wire, 4 MiB
  decompressed, 2 MiB published text. Overshoot is `blocked: oversize`, never
  silent truncation. Unsupported `Content-Encoding` is refused and the socket is
  torn down immediately; every early terminal path destroys request, response
  and decoder.
- Errors carry fixed codes only. No article body, URL or provider message is
  logged; the worker logs aggregate counts.

## Running it (flags OFF by default)

The worker refuses to start unless the operator sets the explicit launch gate
and service credentials in the launched process environment. No `.env` loader,
no shared API service import.

```sh
# Unit tests (no network, synthetic fixtures)
node node_modules/vitest/vitest.mjs run --root apps/web --configLoader native --no-cache \
  __tests__/knowledge-public-extractor.test.js __tests__/knowledge-extract-worker.test.js

# Real disposable PostgreSQL 17 harness on 127.0.0.1:55439 (no application credentials)
PGUSER=postgres node apps/web/scripts/test-knowledge-extraction-db.mjs

# Apply the migration to a target that already has the foundation..capture stack
psql "$TARGET_DB_URL" -f supabase/migrations/20260920150000_knowledge_extraction_jobs.sql

# Launch (explicit gate; credentials only in this process)
KNOWLEDGE_EXTRACT_WORKER=public-web SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
  node apps/web/scripts/knowledge-extract-worker.mjs --once
KNOWLEDGE_EXTRACT_WORKER=public-web SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
  node apps/web/scripts/knowledge-extract-worker.mjs --continuous --concurrency=2 --domain=technology --language=zh-CN

# Then the existing scorer consumes the score jobs it enqueued
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node apps/web/scripts/knowledge-score-worker.mjs --once
```

Flags: `--once` / `--continuous` (default continuous, 5 s poll), `--concurrency`
1–3 (default 2), `--batch` 1–5, `--domain=<finance|biopharma|technology|socio-political|linguistics|mindset>`
(default none → `not_applicable`), `--language=<BCP47>` (default page-declared).
Leases are 120 s with a 30 s heartbeat; a renewal precedes commit and the
database enforces real expiry. `KNOWLEDGE_EXTRACT_WORKER` must equal
`public-web`; any other value exits with `EXTRACT_WORKER_DISABLED`.

## Failure recovery

| Symptom | What happened | Recovery |
| --- | --- | --- |
| Job `retry_wait`, `EXTRACT_FETCH_FAILED` | 5xx/429/408, DNS or transport timeout | Automatic backoff (1/5/30/120 min), dead after 5 attempts. |
| Job `retry_wait`, `EXTRACT_WORKER_FAILED` | Extractor crash, invalid result shape, RPC failure | Same backoff. Inspect worker logs (counts only) and unit tests. |
| Job `retry_wait`, `EXTRACT_FETCH_FAILED` with every job affected | Parser thread cannot start (`parser_unavailable`: module missing, heap limit too small to load jsdom) | Deployment problem, not page content. Fix the install/limits; jobs retry automatically. |
| Revision `failed: parser_timeout` / `blocked: parser_resource_exceeded` | Page exceeded the finite parse deadline or heap | Truthful terminal result for hostile or pathological markup; do not raise limits per page. |
| Job `cancelled`, `EXTRACT_TARGET_UNAVAILABLE` | Item removed or candidate deleted | Intentional; restore via capture creates a new job. |
| Job `cancelled`, `EXTRACT_EPOCH_CHANGED` | Account epoch moved (erase/revocation) | Intentional; a new capture under the new epoch re-enqueues. |
| Job `dead`, `EXTRACT_PAYLOAD_UNSUPPORTED` | Payload version/shape not v1 | Requires a reviewed migration; do not edit rows by hand. |
| Revision `partial` with a reason code | Page failed a completeness check | Read `source_metadata.checks`; nothing is scored until a complete revision exists. Supply a trusted original later via a future adapter, never by relabelling. |
| Revision `blocked: protected_channel:*` | WeChat / Xiaohongshu / Xiaoyuzhou | Known gap; requires an authorized channel path (see below). |
| Worker exits `EXTRACT_WORKER_DISABLED` / `EXTRACT_WORKER_CONFIG_REQUIRED` | Gate or credentials missing | Set `KNOWLEDGE_EXTRACT_WORKER=public-web` and service credentials in the launched environment only. |
| Stuck `leased` rows after a crash | Worker died mid-lease | Reclaimed automatically once `lease_until` passes; old tokens cannot publish. |
| Structural rollback refused (`nonempty`) | Trusted revisions or extraction work exist | Stop workers, keep data; rollback is for an empty foundation only. |

Never delete revisions, receipts or score rows to make rollback pass.

## Remaining activation gates (not done here)

1. **Actual channels**: WeChat, Xiaohongshu and Xiaoyuzhou need an authorized
   first-party path (X01–X06 spikes). This worker will keep reporting them
   `blocked`. Public-web `complete` is a contract on the page's own container,
   and still needs the real-sample acceptance run (≥29/30 normal samples, zero
   false `complete`) before any product claim.
2. **Legacy writers**: `sync-queue.mjs`, `/api/knowledge-sync`, vault upsert and
   the old `extract.js` path still write outside the canonical RPCs. The
   `articles_queue` `waiting_for_body` consumer has not been upgraded to read
   trusted revisions; materialization of published bodies remains parent work.
3. **Route inputs / GUI**: `/api/knowledge-save`, the reader UI, calendar and
   9-boards are untouched. Reader already shows the current revision and score;
   no new endpoint exposes extraction job state.
4. **Retry command / reprocessing**: no explicit fenced retry RPC exists; dead
   jobs need a reviewed operation, not row edits.
5. **Staging preflight**: apply on a staging copy with the real schema first;
   the harness uses a synthetic legacy schema.

## Verification record (this checkout)

- `vitest` unit files for the extractor and worker: 174 tests passed
  (2026-09-20). The parent review's six findings (timer initialisation on a
  synchronous request throw, unbounded DNS wait, background drain on
  unsupported encoding, length-ratio completeness, space-stripped English
  continuation markers, `2001::/23` acceptance) each have a regression case.
- `node apps/web/scripts/test-knowledge-extraction-db.mjs` against local
  PostgreSQL 17.10 on 127.0.0.1:55439 passed (2026-09-20) with 28 recorded
  checks. The harness runs the real `knowledge_capture`, the real extractor
  over synthetic pages, the real publication RPCs, the real JS pinned scorer
  through `runScoreBatch`, and the real reader queries over a psql shim.
- Full `npm test --workspace human-calendar` suite: 183 files, 4239 tests
  passed after the harness fixture stopped using a hardcoded timezone.
- No production database, deployment, `.env`, browser state or paid provider
  was touched. osstack owns implementation commits after verification.

Parent review correction: claim-time monotonic item-version fencing replaces timestamp ordering. The PostgreSQL harness covers a real recapture while an old fetch is leased, equal timestamps, same-pointer version changes, and a fresh claim after recapture. The GitHub Node 22/24 workflow runs the extraction harness.

## Fable audit corrections

Transport now enforces an absolute header deadline; socket idle time is not
sufficient. PostgreSQL clamps every heartbeat to five minutes from its claim,
so a stuck process cannot renew one lease indefinitely. An unfinished item
whose publication loses the row-version fence gets one fresh epoch/version
job unless another capture/extraction is already active. A complete current
original needs no refresh. Both paths have real database regressions.

The JSON envelope allows the worst-case escaping expansion of the separately
bounded 2 MiB body. Operator domain/language overrides apply to every claimed
job across users; do not use them on mixed-domain queues.

## Parser isolation and coverage follow-up (2026-09-20, activation still OFF)

Two activation blockers from the Fable audit are closed in code:

1. HTML parsing moved off the worker event loop into a per-parse
   `worker_threads` thread with an empty environment, finite heap/stack, a
   parent-enforced 20 s deadline, bounded input/output and termination on
   every path (section above). There is no in-process fallback.
2. Source coverage now counts every visible block of the selected container
   (header/aside/footer/nav/button/form text and single characters included)
   and compares order- and multiplicity-aware. A pruned byline, a pruned
   sidebar note, a disclaimer shown twice but extracted once, and a short
   pruned block whose text is a substring of a paragraph are all `partial`.
   Title preservation is consumed at most once and only when the title was
   actually pruned.

Verification (this checkout, synthetic fixtures only): `knowledge-public-
extractor.test.js` 160 tests and `knowledge-parser-isolation.test.js` 17 tests
pass, including a real-thread normal extraction whose result equals the pure
parser's, a 4 000-level nested page ending in `parser_timeout` inside the
bound, a busy-loop thread terminated at the deadline, a heap bomb ending in
`parser_resource_exceeded`, thread crash/exit/invalid-output paths with no
exception text in the result, an empty thread environment while the parent
holds a test secret, and clean exit (code 0) of a finished thread. The parent
completeness check (single-character evidence, one-use title preservation)
passes. No real publisher page or protected channel was fetched; capture and
worker activation remain OFF pending the separate real-page acceptance run.

### Final parent completeness correction

JSON-LD articleBody coverage also uses the ordered, multiplicity-aware sequence check over every non-empty normalized segment. Missing repeated paragraphs, reordering, and a missing single-character sentence no longer pass. These have actual synthetic parser regressions.

V8 heap limits are not total process RSS limits. A Worker shares its process and filesystem; an empty environment is not an OS security sandbox. Before activation, set host/container memory and concurrency limits as well as completing real-publisher acceptance. The natural deeply nested fixture verifies bounded execution without depending on which valid failure happens first on a particular CPU; the busy-loop fixture still verifies the exact timeout/termination path.
