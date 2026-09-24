# Suspended editing drafts (R42)

Durable mode remains opt-in (`NEXT_PUBLIC_APP_STATE_DURABLE=on`). The original
ProjectPriorityMatrix, MilestoneView and nested Landscape use this recovery.
Default-off and account-scoped legacy persistence retain their existing behavior.
The audited outbox core, HTTP API and SQL are unchanged.

## Lifetime and identity

Drafts exist only in JavaScript memory owned by one mounted account boundary.
They do not survive a full reload, process termination or boundary disposal.
There is no draft localStorage, sessionStorage, IndexedDB, BroadcastChannel,
global account map or legacy-cache import. Submitted operations still use the
existing durable outbox, independently of this memory-only editing feature.
There is one latest record per editor identity; cancellation and completed local
save remove that record. Unrelated editor records remain. The handoff is bounded
by this boundary lifetime and uninterrupted same-principal verification, not by
a fixed byte quota. Large original lists therefore increase memory use.

On visibility hidden or pagehide, the lifecycle copies plain draft data and any
ambiguous local submission input before permanently revoking the old capability.
The existing synchronous private-DOM hidden/inert/dialog-close fence remains.
Controllers and outbox are disposed/closed. No saved callback, function, DOM
node, controller, outbox or capability enters the handoff. The old epoch cannot
write into the new memory or submit through the new controller.

Resume requires fresh successful getUser proof. Only the same verified principal
receives a data copy with a new capability, outbox and controller. Different or
null identity, SIGNED_OUT, non-preserving events, malformed hints, verification
failure or 15-second timeout, retry and disposal discard continuity. A hidden
A→B→A hint sequence discards it even if the eventual proof is A. Same-principal
TOKEN_REFRESHED, SIGNED_IN and INITIAL_SESSION hints can preserve a pending
handoff, but are never identity proof. The synchronous SDK callback and its
microtask chain invoke no SDK methods. Verification generations fence late
results. A boundary first opened in a hidden tab has no authority or drafts.

## Editing and stale bases

Recovered fields include project-add title, independent table/canvas title
editors, importance, urgency, next review date, and all milestone modal fields
(name/date/status/note). Landscape location is retained so its nested milestone
draft can reappear. Other legacy calendar, workbench, boards and Gantt editing
are outside this feature.

The first change (or title/modal open) captures the complete original candidate
list, observed local generation and cloud revision. Restoration never rebuilds
that candidate from a newer peer list. Missing, archived or filtered project
targets with drafts remain displayed using their original row. Milestone modals
remain independent of the current list/filter. Submitting a restored editor
uses the new controller with this original data-only observation, allowing the
existing core to retain a stale candidate as conflict instead of silently
rebasing. Conflict previews and decisions are not restored; a fresh preview is
required.

Escape/Cancel clears the intended editing record; a completed local save clears
its corresponding record. Blur submission is deferred past native visibility
and window-blur events and checks the original epoch, connected input and draft
identity again. A canceled/replaced draft cannot be submitted by a queued blur.
Restored title editors do not autofocus/select; newly opened titles do. Cleanup,
resume and focus alone do not submit. Explicit ordinary blur/Enter and Save
remain editing actions.

## Failed or ambiguous local saves

A controller handoff contains the exact original key, operation ID, candidate
value, observed generation and expected revision. Editable fields remain locked
while that request needs recovery. Original retry labels remain unchanged:
`重试本机保存` and `重试本机保存（原提交）`.

The new controller reads the audited IDB snapshot and reconciles the original
operation ID before retaining a failure. A transaction may have committed even
though its old callback completed after suspension. If the ID exists, local
completion clears only its corresponding draft; otherwise explicit retry uses
the same immutable input/ID through the core's existing idempotence. It never
turns restored fields into a new operation. Canceling the editor does not undo an
already submitted operation; its controller recovery remains available.

## Validation

New tests: `app-state-draft-memory.test.js`, `app-state-draft-lifecycle.test.js`,
`app-state-draft-recovery.test.jsx`. They cover data copies/epoch fencing, hidden
A/B/A and signout/error/null/timeout, initial hidden state, pending resume hints,
all editing fields, missing targets, stale original bases, nested Landscape,
cancellation, original-ID retry, committed-before-delayed-completion, delayed
blur, and StrictMode disposal. Components and outbox run together with
fake-indexeddb; auth and HTTP fixtures are synthetic.

Run `npm test --workspace human-calendar`. The two parameterized baseline cases
at `app-state-durable-gui.test.jsx:122` now require retained unsubmitted text after
fresh same-account verification, plus permanently revoked old authority, zero
operation rows and no PUT. This is the explicitly authorized acceptance change;
their existing synchronous fence, old-click and same-user DOM checks remain.
The other baseline tests are unchanged. Additional regressions check initial
rename focus/selection and ordinary blur saving through the new controller while
preserving unrelated drafts.

Run `node apps/web/scripts/test-app-state-draft-recovery-browser.mjs`.
CI includes this command; native `--headless=new` needs no DISPLAY. It bundles
actual original components, uses native IDB, starts an owned temporary Chromium
profile with minimal arguments, and connects using `connectOverCDP` with
`{noDefaults:true}`. History back waits for `commit`, because a BFcache restore
does not emit a new load event. Native tab visibility and native pagehide are asserted;
BFcache recovery is asserted only when Chromium actually preserves the page.
Auth/HTTP are explicitly synthetic, not backend/service acceptance. The parent
runs the separate actual-service verifier.

In the coding sandbox the browser script bundled successfully but its HTTP
listener failed with `listen EPERM: operation not permitted 127.0.0.1`. Native
browser execution therefore needs the unrestricted outer verifier/CI; no native
browser pass is claimed from this environment.

Final local run: all 178 test files / 3,919 tests passed (3,892 baseline plus 27
new regressions); `git diff --check` and native script syntax checking passed.
All four requested browser scripts were attempted; each was blocked at localhost
listening by the sandbox. The complete shell verifier therefore remains pending
unrestricted browser execution.


## Native Chromium cleanup regression (2026-09-19)

Main f91a190 Node22 completed all native visibility/pagehide/BFcache assertions,
then failed deleting its owned temporary profile with ENOTEMPTY. This is a
fixture shutdown failure, not evidence of a business assertion failure. The
failed CI result remains failed; it is not replaced by the preceding passed JSON.

The fixture now registers its process `close` promise immediately after spawn,
waits for process/stdio closure before profile removal, and uses Node rm's
bounded transient-error retry (five retries, 100ms linear delay). Sending a kill
is not treated as completed shutdown, and exhausting removal retries still
fails the run. It only removes the profile created by this run's mkdtemp.

`node apps/web/scripts/test-app-state-browser-cleanup.mjs` runs every original
native business assertion and injects the observed ENOTEMPTY into the real Node
rmdir path twice. Both injections must occur, the original assertions must pass,
and final removal must succeed. CI uses this wrapper on Node22/24. No product
code, browser focus/visibility emulation or business assertion is changed.

Node contracts: [child close versus exit](https://nodejs.org/docs/latest-v22.x/api/child_process.html#event-close),
[rm retries](https://nodejs.org/docs/latest-v22.x/api/fs.html#fspromisesrmpath-options).
