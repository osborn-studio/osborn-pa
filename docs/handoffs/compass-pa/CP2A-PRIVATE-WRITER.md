# CP2a — private direct-writer client

Current status (2026-09-24): PR55/56/57 are merged. The baseline and source-only statements below describe their original review scope. Later source review and capture safety corrections are recorded in [CP2 source audit](CP2-SOURCE-OPUS-2026-09-24.md); production activation is tracked separately.

Source-only, independent of the draft CP1b host-gating PR55. Base: main `65cffab`. No deployment, writer shutdown, credential rotation, private Vault access or database migration.

## Behavior

Canonical persistence still happens first. The legacy HTTP writer now requires a nonblank, whitespace-clean INTEGRATION_TOKEN distinct from both public-token settings. It never falls back to INBOX_TOKEN. Missing/invalid/conflicting configuration makes no writer health/POST call, then uses the existing queue path.

Existing saved/queued/duplicate semantics remain: direct HTTP success means saved, unsuccessful/unavailable direct writing goes through enqueue and means queued, duplicates use the unchanged path. A conditional additive `materialization.direct_write_blocked_reason` explains local configuration rejection with the generic `private_writer_unavailable` code (does not reveal whether public/private credentials collide). Existing `sync_status=pending_sync` and queue_id remain. This field applies ONLY to the direct HTTP channel, is not a global materialization fence, and does not claim that a queued worker is stopped. Both text and URL result assembly pass it through; duplicates do not claim fresh writer readiness.

Unsuccessful attempts also add `direct_write_outcome`: `not_attempted` (no POST), `rejected` (negative HTTP acknowledgement, NOT proof that the server made no changes), or `uncertain` (POST transport/timeout/redirect failure). `direct_write_failure` provides only `http_rejected`, `timeout`, or `network_or_redirect`; no raw exception is returned. Network and redirect errors are intentionally combined because Fetch does not reliably distinguish them. Successful/duplicate response shapes stay unchanged.

Health has a 3-second deadline and write has a 10-second deadline. Timers clear on success/failure; response bodies are cancelled without reading note data. Redirects fail instead of forwarding private headers or note content. Network failures, aborted requests and non-2xx writes return to enqueue rather than throwing after the canonical row was saved. No raw failure detail, token or note body is logged by this client.

## Explicit limits / release gate

- No automatic retry and no exactly-once end-to-end guarantee. If the writer commits but its ACK is lost, a queue entry may still be created; old queue consumers can replay it. CP2 ownership/idempotency migration remains necessary.
- Queue errors still propagate; this is not an outbox transaction or guarantee that canonical persistence and queue insertion are atomic.
- A 2xx legacy writer ACK is trusted, preserving the existing protocol; this patch does not certify durable storage or verify a file hash.
- The new no-overwrite canonical materializer, Telegram diary mutation shutdown, OS isolation, old worker fence, actual runtime/caller inventory and exclusive-root cutover are not implemented by this slice. Never enable a shared human Vault on the strength of these tests.
- Server auth is separate: the existing obsidian-write route calls privilegedAuth, which accepts private bearer or owner session, never public bearer fallback; existing integration-auth tests cover this. CP1b / PR55 supplies additional server host/collision controls and remains a separate draft.
- No maxDuration is declared in the knowledge-save route or its checked Vercel config. The actual deployment deadline is unknown. HTTP stages can use up to13 seconds plus extraction/classification/persistence time; this is not an end-to-end route deadline guarantee. Verify that budget and queue/outbox recovery before production activation.
- Before production rollout, verify HTTPS for non-loopback destinations (this patch does not enforce a new URL policy), the final explicit endpoint, private credential distribution (no surrounding whitespace/newline) on the actual producer/writer, queued-work monitoring and permitted consumer identities. Existing workers bypassing this HTTP client remain outside its protection.
- Legacy writer redirection is now rejected intentionally. Configure its final base URL explicitly. No service URLs were changed here.

## Validation and audit

Synthetic tests cover save status and canonical identity under config rejection/transport failure, deadlines and cleanup. Real loopback HTTP covers private headers/body, rejected redirects/503, and no request with only a public token. Existing capture-route tests explicitly configure a separate private writer token while continuing to authenticate capture with the public token. Frozen six-station schemas and samples are unchanged. Exact final counts and Claude Opus5.5 disposition are recorded in CP2A-VERIFICATION.md.
