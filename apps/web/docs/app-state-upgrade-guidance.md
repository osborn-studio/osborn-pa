# R42 upgrade guidance and candidate preservation

Baseline main: `051ed50557ba3069a8dbfd382dd2a4d3393ad8b1`. This bounded slice preserves the existing UI while explaining rejected saves and retaining candidates. No production deployment, policy/flag mutation, dependency addition, or schema change. Fixed-source independent audit and GitHub source/main CI must be checked in the corresponding release evidence; this document does not substitute for those checks.

## Contract

`saveSyncedList` and scoped `session.save` still return booleans. The scoped session adds `getStatus(key)` (`null` or `upgrade_required`) and `subscribe(key, listener)` (unsubscribe return). The hook observes this fixed status; it never replaces input or initiates network work.

Only HTTP 409 with exactly `{error:'upgrade_required', required_protocol:'cas-v2'}` and a matching authenticated `X-PA-Principal` is classified. The route adds that principal header to its existing PAF01 response using the existing response helper. No protocol/ETag/operation receipt is fabricated. Other success, authentication, CORS, and status contracts stay intact. Generic 409, malformed JSON, extra/missing fields, mismatched identity, and 500 remain conservative failures.

The scoped transport parses the bound rejection inside the original PUT's **full 15-second deadline**, including headers and body. Only a settled result outside that race can notify. Key/read-generation checks and invalidation fence both late bodies and observers, including reentrant revocation during notification. Diagnostics contain fixed categories/status only, never candidate text, response bodies, tokens, or native error messages.

An exact rejection establishes a sticky session/key fence before notifying the UI. Further initial consolidation, matrix hydration, and edit legacy PUTs are suppressed. New reads cannot remove the fence or replace the retained unconfirmed list. The session retains both an initial union and subsequent edits in memory independently of best-effort cache success; a delayed older rejection cannot replace a newer edit. No cache is claimed for another account. A new authenticated epoch has its own capability; A→B→A cannot revive the old callbacks. The scoped account boundary also hides private DOM synchronously on revocation.

## Retained interface

Matrix, milestone, and the matrix's shared Landscape status reuse the existing JARVIS styling and extracted, behavior-preserving `BusinessList`. The original calendar, workbench, nine boards, navigation, task entities, and editing controls remain present.

Scoped guidance explicitly says cloud save was rejected, automatic saving is paused, a compatible version supporting the new save functionality is required, and the visible candidate is **not evidence of durable local persistence**. Product copy uses “新版保存功能／兼容版本”; cas-v2 remains a transport/developer detail. Copy is a user-clicked, current-capability-gated JSON copy of that visible list, including all fields. Clipboard failure leaves content unchanged and displays failure. Existing unfinished form state is retained across rejection; copying the list does not silently include unsubmitted form fields.

Durable outbox uses `blocked / UPGRADE_REQUIRED`. ID, original body, expected revision, protocol, receipt, and history are unchanged. Existing claim/scheduling logic prevents sending a blocked head again; no rekey, automatic conflict conversion, arbitrary unblock, retry-to-overwrite, receipt mutation, or background policy change is added. Existing protocol/receipt checks and the post-response live identity check remain in force.

Status and history show the reason and radio selection for one committed candidate at a time. Copy exports only that selected candidate. A locally uncommitted recovery candidate is separately labeled and copyable when an upgrade block is present. True conflicts and generic blocked operations retain their existing handling. Choosing a different candidate never rewrites the queued operations. The existing explicit retry of an uncertain **local commit** is unchanged; it is not a retry of the blocked cloud write.

## Validation and evidence

`app-state-upgrade-guidance-red.txt` retains actual pre-implementation failures: missing scoped observation, `HTTP_409` rather than `UPGRADE_REQUIRED`, retained-panel guidance/copy failures, and the later reproduced reentrant observer revocation bug. Tests were written and failed before the corresponding implementation.

Focused coverage includes exact/generic/malformed rejection, full headers-plus-body deadline, late bodies, key/read-generation/account epochs, sticky suppression after another load, quota failure, initial union, newer edits during a pending rejection, no false saved state, unfinished form retention, immutable durable operations, blocked replay suppression, post-body identity mismatch, retained React panels, current selection copy, clipboard failure, and account revocation. Existing route, receipt, conflict, lifecycle, calendar/shell, and account suites are retained.

Historical builder validation (before parent native execution):

- Full web Vitest suite: **180 suites / 4,003 tests passed** using `vitest run --configLoader runner` (the runner avoids writing configuration bundles into the borrowed read-only dependency directory).
- Revision focused tests: **4 suites / 237 tests passed**, including synchronous scoped DOM hiding after Landscape, a retained copy callback after revocation, and clipboard completion after B renders. The preceding genuine focused RED for the product guidance adjustment is appended to `app-state-upgrade-guidance-red.txt`.
- `git diff --check` and native script syntax check passed.
- The revised native fixture bundled successfully, then failed to bind `127.0.0.1` with sandbox `listen EPERM` (Node 26.5.0). The unchanged durable and cleanup native fixtures were also attempted and blocked by the same restriction. **This sandbox attempt is not a browser pass.** Subsequent parent execution is recorded below.
- No production, staging, real account, physical-device, or real BFcache acceptance is claimed.

Parent verifier attempt 1 reached the native scoped matrix scenario after Landscape and reported old candidate DOM count `4 !== 0` at the A→B check. The original `ready()` searched all buttons, including enabled buttons inside the synchronously hidden revoked subtree. The revised fixture first asserts synchronous hiding/inertness and revoked copy authority in the auth callback's own turn, then waits for the old boundary to detach and a new visible, non-inert panel to finish loading. It separately verifies B's content, zero old candidate DOM nodes and no old unfinished input; returning to A must remove B's content. No old-content assertion was removed or replaced by a visibility-only check. Subsequent parent native execution passed this strengthened scenario, and screenshots were inspected. The original failure remains part of the evidence; no old-content assertion was relaxed.

Parent Node22 verification subsequently passed the full **180 suites / 4,003 tests**, the four upgrade-native scenarios at all five widths, the unchanged retained durable GUI fixture, and suspended-draft/BFcache/cleanup regression including two injected cleanup errors. The final fixture-only UTF-8 metadata correction reran all four upgrade scenarios successfully. Source tests preserve the earlier RED and first native readiness failure; parent evidence distinguishes each attempt. Browser screenshots show the new guidance inside the retained JARVIS components, not a full product redesign. All auth/HTTP and clipboard behavior in this fixture remain synthetic; native Chromium and IndexedDB are real.

The new fixture is `scripts/test-app-state-upgrade-guidance-browser.mjs`. It uses real retained React panels and native Chromium IndexedDB, with **explicitly synthetic HTTP/auth and controlled clipboard failure**. Assertions cover scoped and durable matrix/milestone flows, initial union despite quota failure, later edits, explicit selected-copy payloads, blocked operation immutability/no replay, history, Landscape, account switching, keyboard activation, and candidate layout at 320/390/768/1024/1440. Business assertions are never skipped on failure. CI runs it alongside prior fixtures on both configured Node versions.

Run from repo root after installing the existing lockfile dependencies:

```sh
npm test --workspace human-calendar
APP_STATE_UPGRADE_EVIDENCE=/absolute/path/outside/repo/r42-evidence node apps/web/scripts/test-app-state-upgrade-guidance-browser.mjs
node apps/web/scripts/test-app-state-durable-gui-browser.mjs
node apps/web/scripts/test-app-state-browser-cleanup.mjs
```

Screenshots are only written when `APP_STATE_UPGRADE_EVIDENCE` is supplied, and the script rejects repository paths (including symlinks). CI supplies `${{ runner.temp }}/app-state-upgrade-evidence` and uploads a separate artifact. No generated images belong in source control.

## Remaining activation and rollback gates

1. Verify the fixed-commit independent Kimi K3 review and source/main CI in release evidence, then complete synthetic-account staging upgrade/compatible rollback rehearsal. Use separately pinned old/new server worktrees; do not relabel a fast-forwarded workspace as an old build.
2. Deploy compatible authenticated scoped/durable clients and server **before** activating protection. The unscoped legacy branch cannot establish cache ownership and deliberately retains generic failure behavior. Already deployed old bundles do not acquire this UI retroactively. A server without the additive principal header remains a conservative generic failure in this client.
3. Owner confirmation of actual account, target devices, cache/candidate ownership, and disposition of old pending submissions. No bulk cache adoption or physical-device acceptance can be inferred from these synthetic fixtures.
4. Existing GUI/durable flags and per-account/key policies remain unchanged. Activation requires the separate owner release process, one short transaction per key, current-state verification, original-ID receipt replay verification, new saves, and rejected old-writer monitoring. A compatible current-state/receipt interface is required even if the GUI is disabled.
5. Capacity/retention for in-memory drafts, local operations, receipts, and history still needs measured design. No TTL, pruning, storage reset, or recovery guarantee for quota failure is introduced. Refresh, close, logout, and account change can lose page-only input.
6. Rollback must retain cas-v2, receipt reconciliation, database protection, and history. Old production `a9456a2` is not automatically a complete compatible rollback target. Protected-account deletion needs its own controlled process.

## Changed files

- Transport/account/controller: `lib/app-state-upgrade.js`, `lib/app-state-sync.js`, `lib/scoped-app-state-session.js`, `lib/use-app-state-sync-status.js`, `lib/app-state-account-lifecycle.js`, `lib/local/app-state-outbox.js`, `lib/durable-app-state-controller.js`.
- API: `app/api/app-state/route.js` (authenticated rejection header only).
- Shared/preserved UI: `components/AppStateBusinessList.jsx`, `AppStateCandidate.jsx`, `AppStateUpgradeGuidance.jsx`, `AppStateUpgradeCandidates.jsx`, `AppStateAccountBoundary.jsx`, `AppStateConflictPanel.jsx`, `AppStateDurableStatus.jsx`, `AppStateDurable.module.css`, `ProjectPriorityMatrix.jsx`, `MilestoneView.jsx`.
- Tests: `__tests__/app-state-upgrade-guidance.test.js`, `app-state-account-gui.test.jsx`, `app-state-durable-gui.test.jsx`, `app-state-outbox.test.js`, `app-state-write-fence.test.js`; `scripts/test-app-state-upgrade-guidance-browser.mjs`.
- Evidence/docs/CI: this document, `docs/app-state-upgrade-guidance-red.txt`, `.github/workflows/knowledge-reader.yml`.
