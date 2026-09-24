# P0/P1 candidate verification

Environment: isolated codex/p0-p1-completion worktree, Node 22, local disposable
PostgreSQL, synthetic fixtures, Chromium. No private corpus/model processing.

| Check | Observed result |
|---|---|
| Web suite | 239 files, 5124 tests passed after round-2 follow-up |
| Account-switch race | Added focused passing test: a prior-revision read from account A cannot dispatch A's pending action as B |
| Workspace governance + shared domain/SDK/prompt-kit | Passed |
| Production build | Passed |
| LH CLI | 8 passed, v1 stable and explicit v2 prepared/not_configured |
| LH real PostgreSQL | Passed: two owners, replay, conflict, concurrent CAS, ACL, clear, runtime restore, expiry, cascade |
| LH real browser + PostgreSQL | Passed 320/768/1024/1440: readback failure keeps generated suggestions, failed receipt, same-ID retry, reload, no page errors/overflow |
| Review browser | Passed 320/768/1024/1440: failed vs empty vs zero, invalid sample count, accessible missing labels |
| Full existing Reader DB + browser | Passed actual source authorization, old-generation rejection, dump/restore reconciliation, responsive UI, undo/clear, lost receipt retry |
| W4b learning SQL | Passed default-off, owner ACL, minimum-evidence hold, dedupe, promotion/rollback, synthetic rejection, undo exclusion, clear purging |
| Six-station frozen artifacts | 47 hashes unchanged |
| Production release | Not performed; required environment/ownership/ledger gates remain open |

First full run found a new empty translation; fixed. A later run reproduced the
previously reported review-goal-ui timing failure. Replaced its fixed-delay
success assertion with a bounded wait for committed/rendered state; subsequent
full suite passed. This changes the test synchronization, not product behavior.

New database/browser/CLI checks are wired into the existing Node 22/24 GitHub
workflow. Remote CI results are separate from the local results above.

Claude: initial requested Opus 5.5 challenge returned OAuth expired with no model
usage. Final full-diff audit subsequently ran successfully as Opus 5.5 and requested
changes. Dispositions and follow-up review are in the audit files. It is never
inferred from local tests.

After audit fixes: real W4b migration/canonical-source/reducer test passes with
60 fixtures; real Chromium exposure reaches SQL at all four widths. LH provider
failure erases local rows immediately, restarts resume the pending clear, and
lost successful clear responses replay a receipt. All pass locally.

Round 2: actual Opus 5.5 approved default-off merge, with production gates and
source coverage caveats. Follow-up C1/M1/M3/L2 changes are documented separately
and locally verified; do not attribute them to an additional model approval.
Real DB scripts use a minimal synthetic auth.users fixture and the actual app
migrations; Chromium uses fixture auth, not a live Supabase login. The Reader
browser covers actual plan commit-to-exposure. Dedicated learning criteria
fixtures also insert plans directly. All run against disposable local DBs.
