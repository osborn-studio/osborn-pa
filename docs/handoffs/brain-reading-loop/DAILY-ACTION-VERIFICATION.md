# Daily reading / execution verification

Scope: code and synthetic fixtures only; no personal source payloads or production
SQL/flags changed. Built on merged PR68 and PR69, commit `8900ed7`. Pending local
CI de-duplication and Jev RLS readiness repair are included in the same push batch.

## Checks

- Web: 246 files / 5,205 tests pass on the final local source.
- Next production build: pass. Production dependency audit: zero vulnerabilities.
- Workspace checks and 58-unique migration version check: pass.
- Brain machine real PostgreSQL test: pass with PR69 and the renamed RLS fix.
- Reader real PostgreSQL and native browser: final run passed at 320/768/1024/1440.
  Includes daily failure fallback/retry, response loss, reload, cross-tab late
  response discard and convergence, loop-off withdrawal warning, actual pg_dump
  restore, concurrent clear/create, midnight finish, two recovery bumps preserving
  results, suspended intent edits withdrawing results and ordered schema rollback.
- Claude CLI `claude-opus-5-5`: four review/challenge rounds completed. Final review condition: no-broadcast
  stale-payload test plus loop-state read ordering. Both conditions passed the
  final native PostgreSQL/browser run, including no-broadcast clears while each
  private payload is delayed.
  Reviews run with `--tools ''`, slash commands disabled and empty strict MCP config.

## First audit disposition

| Finding | Resolution |
|---|---|
| B1 public.tasks bypass | Removed general-task writes entirely. Private execution is exposed only through Reader's session + independent-ledger boundary. |
| B1 claimed reading.state omits ledger | Disputed: actual service.state calls sync -> ledger.latest -> restore. Included full service in second review. |
| B2 runtime restore destroys outcomes | Restore now suspends executions/results, clears old receipts, and requires draft reacceptance plus explicit execution confirmation. Same execution/result resumes; no duplication. |
| B3 SQL lacks account lock/fence | Existing reading_access state already locks/checks account epoch/runtime. Added explicit output comparisons and policy-before-capture lock ordering; real wrong-epoch/generation and clear/create race checks. |
| B4 midnight | SQL chooses day and persists plan ID. Finish locates attempt across midnight, not current_date. Real fixture shifts run day to verify original-attempt completion. |
| B5 daily failure blocks manual Reader | Isolated daily preparation and loop-state errors from normal plan loading. Browser fixture injects daily 503 and checks manual plan plus visible retry. |
| Withdrawal replay / receipts | Withdrawal erases private outcome receipts. Recreated intent gets a new execution ID, so an old result cannot complete the new action. Active receipts capped at 5,000. |
| Accidental withdrawal | UI confirms loss of execution/result before reopening or deleting a linked draft. Clear already requires explicit confirmation. |
| Source behavior contradiction | Standardized on merged draft semantics: unavailable source hides action/result and rejects new completion. No general-task copy remains. |
| Coarse error / cron pause | Public errors remain sanitized. Paused/clearing/no-profile cron states return non-error status; infrastructure failures remain 503. |
| Lease bounds | Lease is 120 seconds; interactive and cron routes are bounded at 30/60 seconds respectively. |
| Flags-off copy | Execution-specific draft/clear copy conditional on loop flag. New panel only appears with that flag. |
| Exposure inference | Scheduler calls plan only. Exposure remains opt-in browser visibility; read/value/result are separate explicit events. No implicit learning from execution. |
| UUID validation | New SQL UUID inputs use structured RFC variant/version patterns; HTTP uses existing strict UUID validation. |

## Production boundary

This delivery makes the four product steps testable together. It does not certify
personal usefulness or activate a private namespace. Production ledger enrollment,
a fresh encrypted backup/restore before pending migrations, and explicit personal
trial scope remain required. Sidebar remains off. See DAILY-ACTION-ROLLOUT.md.

## Second/third audit disposition

- Repeated suspension is idempotent (`new.confirmation_required`, `not suspended`).
  A second recovery before reconfirmation preserves the same execution/result.
- Draft list returns owner-scoped `has_execution` and `execution_suspended`, even
  with the loop flag off. Edit, dismiss, reopen and delete all warn on result loss.
  The browser verifies cancellation while the panel is disabled.
- Third review's claim that cross-tab clear cannot increment actionFence omitted
  the existing BroadcastChannel listener from its prompt. Full UI was supplied
  for closure review. Added active stale-state/list reconciliation as well, and a
  non-vacuous test with a visible old plan, a held response, clear in another tab,
  then successful first-tab reload using the new epoch.
- A third runtime bump followed by an edited draft now has an explicit DB test:
  old result is erased, reacceptance creates a different execution ID. Source
  revocation does not update drafts; existing tests cover hiding/rejection.
- Added daily-wrapper schema rollback and exercised it before PR68 rollback.
  This destructive script is for disposable validation or separately approved
  data-loss rollback; ordinary production rollback remains flag-only.
- General event undo cannot alter action acceptance: its validator and reducer
  accept only the existing explicit profile/read/value event types.
- Verified current Vercel team plan is Hobby. Schedule is once daily, with page
  catch-up and manual retry, matching the documented platform restriction.
- Future reading migrations must preserve the actions-list execution markers;
  wrapper implementation is retained as `reading_access_v3` beneath the new RPC.

## Final closure conditions

The fourth review closed restore and rollback findings and required two last
checks: cover a clear without BroadcastChannel, and fetch loop_state before the
final state re-check. The UI now collects both payloads, validates the latest
epoch/runtime/pause state, then commits both together. The browser test holds
`plan` and `loop_state` separately, with a visible synthetic result before each
server-side clear; after release, both result and plan disappear, drafts are
empty, and the next manual plan uses the new epoch. No mutation of production
data or external model processing is involved.
