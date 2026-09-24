# Opus 5.5 audit dispositions

Round 1 ran successfully as `claude-opus-5-5` after the initial authentication
failure. Its verdict was REQUEST CHANGES. Full text and model receipt are kept
alongside this document. Round 2 rechecks current sources and omitted invariants.

| Finding | Disposition / evidence |
|---|---|
| B1 notify auto-start | Fixed: authenticated GET defaults disabled; NOTIFY_CRON_ENABLED=on requires the separate reminder migration decision. Tests cover unauthorized, disabled and enabled delivery with mocked Telegram. |
| B2 automatic bundle gates | Fixed: runtime registry membership + both package preflight; SQL checks provided bundled artifact set and generation/manifest before changing a pinned artifact. Real migration test rejects missing candidate. Minimal policy-change receipts survive aggregate pruning; explicit clear still erases owner-linked learning receipts. |
| B3 stub-only SQL | Fixed: real migration test imports 60 canonical synthetic sources, uses real source_authorized and reducer events, exercises exposure, promotion, rollback, missing bundle, clear. HTTP negative schema tests and real Chromium -> SQL exposure checks pass. |
| B4 exposure/clear race | Original claimed interleaving was already excluded by the global lock shared with Reader clear (not supplied in round-1 diff). Added account FOR UPDATE as defense. Clear/restore trigger purges exposures and pauses learning; real clear verifies no residual exposures. |
| B5 stuck clear | Fixed: local rows erased inside clear_begin; durable pending ID is returned and reused. A fresh service resumes ledger advancement on state/read. Successful clear receipts replay after lost response. Real SQL + restarted service test passes. |
| B6 ledger collision | Fixed: LH and Reader namespace/index-key collision fails closed in both directions, no process-env fallback; route negatives cover collisions. |
| B7 generic generator | Scope clarification: pre-change Today also requested only date/timezone/now, so it did not supply personalized observations. Current v2 preserves that fallback transport scope. Rich-source product usefulness remains NOT accepted; LH feedback never feeds W4b. Default-off 503 is the approved protocol, not an echoed persistence success. |

Additional changes: server-issued generation time; timezone alias normalization;
HMAC purpose labels; lock-free learning status; re-exposure preserves current
valid feedback; pagination compares actual page limit; strict energy caller
inventory found no in-repo string-valued writer; rollback runbook uses existing
baseline control; decision verdict readback; per-target in-flight coalescing;
independent retention jobs with busy-owner skip/report; clear purges personal
learning receipts and aggregate data. A runtime-generation bump is destructive
reconciliation after a restore, never a routine release/version bump.

Remaining product/operational limits are explicit in P0-P1-ROLLOUT.md: no inferred
historical first capture, fixed-template LH transport only, unknown actual
writer host and permissions, no verified production deletion provider/account
restore closure, reminder decision pending, real-material benefit not accepted.
These are not closed by model review or synthetic tests.

## Round 2 and local follow-up

Opus 5.5 approved a **default-off merge**, not production activation. Full review
is in P0-P1-OPUS-ROUND2.md. Its source coverage limits remain part of the receipt.

- C1/M2: erasure takes precedence over retaining owner-linked learning audit.
  On the operator's epoch/runtime reset, purge exposures and learning receipts,
  revert the artifact to `last_good`, increment generation, pause learning and
  expose `learning_disabled_reason=owner_epoch_reset`. Other users' epoch
  changes cannot silently disable the operator's learning. Both SQL harnesses
  assert candidate reset and reason. This is a follow-up after round 2.
- C2: inspected the actual v1 daily-decision route. It resolves a session for
  authorization and maps only request fields to `buildCloudSafeDecision`; it
  has no per-user data acquisition. Today supplies only date/timezone/now.
  Nevertheless v2 is explicitly transport-only; identical prose/product
  usefulness is not claimed.
- C3: timezone identity follows deployed Intl/ICU `resolvedOptions()` behavior;
  this is not a cross-engine guarantee that every alias maps identically.
- M1: failed feedback readback retains persisted v2 suggestions and shows prior
  feedback as unavailable. Real browser harness injects this failure.
- M3: per-decision save/error status is separate from daily feedback; a different
  pending choice gets an explicit retry-the-prior-choice message.
- L2: old non-hold receipts are rewritten only while they still contain stats.
- T1: added JS control test for stale runtime, trusted registry/manifest override,
  both-artifact preflight and incompatible-artifact rejection before learning RPC.
- G3: seven daily/weekly cron entries are below Vercel's documented 100 per
  project; all meet Hobby's daily-frequency limit. See
  [Vercel cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing).
- G4: metrics cap fix, strict numeric energy callers and destructive runtime
  restore warning are checked locally and covered in the verification/runbook.

Residual nonblocking limits: concurrent distinct clear requests can return stale
for the loser despite completed erasure; clients can refresh. LH does several
RPCs plus a ledger read per action and remains an owner canary. Concurrency
isolation of exposure/clear is established by a shared transaction lock, not a
separate race stress test. Synthetic DB auth fixtures are not Supabase login.
