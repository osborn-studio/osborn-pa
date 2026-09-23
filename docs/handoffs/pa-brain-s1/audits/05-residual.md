# Claude CLI Opus 5 — residual

## Verdict: prior P1 resolved

**Discard fix — correct.** `r.seq >= seq` includes the target row itself, so the dead entry plus all later same-ref events are removed in one `bulkDelete`; no orphaned successor can replay against a revision that was never applied. Scoping by `ref_id` + `knowledge:event:` prefix + `['pending','dead']` leaves `synced`/`in_flight` and unrelated entities untouched, matching the stated invariant. Non-knowledge and non-dead rows fall through to the single-key delete, preserving the old behavior for plain dead-letter cleanup.

**Regression test — adequate but thin.** It exercises the real path (two chained events, exhaust to dead, discard, assert both queues empty) and the `retryable === true` assertion pins that exhausted transients stay user-retryable rather than being auto-culled. Two gaps worth a follow-up, neither blocking:

- P2: no negative control. Add a second `ref_id` enqueued alongside and assert it survives the discard — that's the property most likely to regress if the filter predicate is edited later.
- P3: no assertion that a `synced` row at a higher `seq` is preserved.

**`verifySourcePack` authorize — accepted, one guard missing.** Threading `options.scope/purpose/recipient/now` through while pinning `rights`/`grant` to `trustedConfig` is the right precedence: caller-supplied context, non-overridable authority. P2: `options.trustedConfig` is dereferenced unguarded; a caller omitting it gets a `TypeError` rather than a deny. Prefer an explicit throw naming the missing config, so a misconfiguration fails as an authorization error rather than a crash.

**Note (P3, non-blocking):** the discard label mixes a hardcoded Chinese string with what appears to be an otherwise untranslated UI. Flagging only; out of scope here.

No new P1s. Ship.
