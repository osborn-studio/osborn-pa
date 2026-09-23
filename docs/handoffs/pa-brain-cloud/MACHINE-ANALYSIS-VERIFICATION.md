# Machine analysis verification — 2026-09-23

Status: implementation verified locally; production remains disabled. This is the
PA side of the distributed channel, not evidence of a deployed Brain worker or a
completed corpus run. Synthetic test decisions are not real owner feedback.

## Executed checks

- Node 22: 4,974 tests across 224 files passed; production Next.js build passed.
- Disposable local PostgreSQL: concurrent claim/publication replay, source and
  owner fencing, immutable authorization requests, expiry/revocation, CAS feedback,
  outbox acknowledgement, unchanged originals and non-destructive rollback passed.
- Canonical Reader tests include a new capture with a legacy placeholder, a body
  above the model limit, and a concurrent account write lock. Reading does not
  wait for that lock or mutate analysis jobs.
- Actual Chromium at 320, 768, 1024 and 1440 pixels: retained ReadingPanel, eight
  dimensions, exact quotations, lost-response feedback replay, article races,
  session failure, keyboard reload and explicit authorization withdrawal passed.

All database tests create a disposable database on local port 55439. Browser
tests use synthetic local endpoints. These checks send no articles to a model.

## Independent Claude CLI review

Four actual CLI review receipts identify `claude-opus-5-5`. The first review
covered the implementation, followed by three bounded closure reviews. Reviews
did not independently execute tests; execution evidence above is separate.

| Finding | Disposition |
|---|---|
| Processing expiry incorrectly hides a stored published result | Processing and display lifetimes separated; exact publication receipt replay retained. |
| Terminal tasks cannot be recovered with new consent | Immutable authorization request IDs; explicit new consent may create a new job, with extra-call warning. |
| No UI for withdrawing task authorization | Per-task withdrawal control; displayed result is cleared immediately. |
| Legacy content may be only a placeholder | Read owned canonical revision and bind displayed bytes and analysis to the same hash. |
| Reader GET inherits processing size gate, locks and job updates | Separate read-only MVCC projection; long originals remain readable and job state stays unchanged. |
| Timeouts and stale UI content | Bounded requests, reload, account/article/body binding and session-error clearing. |
| UTF-8 evidence boundaries and consent race | Exact byte-span validation; authorization uses the pins loaded with the displayed body. |

The final review found no P0/P1 in the bounded Reader correction. This is not a
claim of an unrestricted audit of every repository or production deployment.
Remaining lower-priority limitations: imported canonical bodies that diverge from
legacy originals remain explicitly unverified; analysis status requests still use
short account serialization; some error-only Reader responses do not explicitly
set no-store. No private article or model receipt is included in this repository.

## Deployment boundary

No production migration, feature flag or credential was applied by these checks.
Before activation: verify the deployed worker/egress, retain recoverable database
evidence, apply only the reviewed additive migration, then complete one actual
PA → cloud Brain → PA canary. Batch counters must distinguish claimed, returned,
held, failed, unsupported and actually owner-reviewed articles.

The cross-host adapter review added PA execution fencing: concurrent identical start requests recover one execution identity; a different identity after a Brain rewind is rejected. Empty polling now reuses an unassigned claim ID without database growth. Publication requires a prior start; assigned claims and execution records remain immutable. The disposable PostgreSQL and HTTP authority tests cover this correction.
