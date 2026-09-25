# Reader article links — 2026-09-24

## Problem and implementation

`/knowledge?open=<saved UUID>` could erase its own `open` parameter on mount. An article outside the first 20 list results never opened. This blocked access to completed Brain processing from shared reading links.

The Reader now hydrates URL selection before syncing it back to browser history. Selection does not depend on list pagination. Off-page metadata comes from the existing owner-authorized, no-store content response, including source URL, read/star state and mutation revision. Missing articles show an explicit message. Closing an article clears selection without reopening it. Off-page archiving does not blindly decrement a filtered list count; the next server list fetch supplies the authoritative count.

No source content, schema, authorization rule or model configuration changes.

## Verification

- Before-fix real Chromium regression: off-page heading never appeared.
- After-fix Chromium at 390 and 1440 px: off-page uppercase UUID, query/hash retention, read/star toggles, closing, missing/invalid IDs, and off-page archive count.
- Existing durable status browser suite: both widths pass, including lost response, reload, ordered opposite intent and persistence failure.
- Unit tests cover StrictMode URL hydration, retained router history state, wrong-selection late updates, and authorized content metadata.
- Local full web suite and Next production build passed. Node 26 test runs use `NODE_OPTIONS=--no-experimental-webstorage`; the unmodified navigation suite otherwise encounters a Node global `localStorage` mismatch. CI validates Node 22/24 separately.
- OSStack task `task_6ff0ef4e` completed a finite verification loop. Follow-up changes are reverified before landing.
- Actual Claude CLI `claude-opus-5-5` review challenged missing `read_at` evidence, optimistic state, ownership, archive count, and test claims. `read_at` already existed; tests now assert both it and the saved UUID. The filtered count issue is fixed.

## Acceptance boundary

This is Reader access, not evidence that a person read or approved an article. The existing 30-second automatic read marker is unchanged and must not count as genuine feedback or completion of the three human reading loops. The browser fixture starts with an already-read article; its open-time no-write assertion makes no claim about that timer.

The existing bridge mutation revision semantics are unchanged. No investment action is performed. Deployment evidence and batch outcomes are recorded separately; passing local checks does not establish production rollout.

## Batched CI operation

Article processing and private per-article receipts do not produce Git commits or Actions runs. Keep related code, migration, test and documentation work local until a complete reviewable increment passes local verification and audit; push that increment once. Do not push individual article results, intermediate logs or documentation-only progress reports.

PA CI runs on pull requests and pushes to main, rather than running the same branch push and pull request in parallel. Superseded runs of the same PR/workflow are cancelled. Main and manually dispatched running checks are not cancelled by that setting. Existing test commands and the Node 22/24 database/browser matrix remain intact. Brain already restricts push checks to main and has a concurrency group, so it does not need a separate CI-only push.
