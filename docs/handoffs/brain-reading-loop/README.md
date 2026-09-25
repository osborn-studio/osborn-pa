# Brain reading loop — PA W2/W3

Source delivery on `codex/brain-reading-loop`, based on PA main `990e3a0` and Brain policy source `03f61d2`. No production migration, cloud flag, live worker or model configuration was changed.

## What is implemented

- `/knowledge/today`, linked from Knowledge and the PA shell: 60/90/120-minute reading plans; explicit topics; editable questions/keywords/expiry/deadline; personalization toggle; source block; useful/not-useful; completed/defer; target-safe undo; clear and interrupted-clear recovery.
- Session-only `/api/brain-reading`. User scope comes from verified `getUser`, never a body field, shared inbox token, cron or integration bearer. Owner beta only. Cross-origin requests and unknown/oversized fields reject.
- Private PostgreSQL state, event receipts and plans. Service role has RPC execute only, no direct private-table access. Epoch, runtime generation and whole-state CAS fence writes. Value, presentation and profile revisions have separate product semantics; one internal write revision serializes their transactions.
- Fixed Brain tarball, isolated Node worker with empty environment, finite heap/time and discarded stdout/stderr. Every worker checks the pinned bundle hash and golden fixture. No P/R model calls or passive interest inference.
- Recent-100 candidate retrieval, then at most 2 MiB/body and 64 MiB/snapshot transport. Existing canonical mapping, body hash, user, revision, capture epoch and title hash checked. Authorization of an old plan is independent of that retrieval window.
- Plans store source offsets, not quotations. Read-time authorization reconstructs quotes from current source bytes. Removed/revised sources lose titles, reasons and quotations. Personal plans are purged on clear. After 30 days, plan details are expired on subsequent plan commits; minimal request receipts remain to prevent accidental replay.
- Independent deletion-ledger HTTP client, fail-closed restore reconciliation, interrupted clear recovery and runtime-generation fencing. This is a provider contract/client, **not a deployed retention-enforced ledger service**.

## Verification and remaining gates

See [verification](VERIFICATION.md), [deployment and recovery](DEPLOYMENT.md), and [independent ledger contract](LEDGER-CONTRACT.md).

Both the HTTP feature flag and new database policy start disabled. The UI may expose settings/clear while recommendation is paused; it never bypasses ledger validation. Without a verified independent ledger the feature remains unavailable. Do not set a verification flag merely to make the page appear.

This delivery does not implement W4 policy activation/shadow dashboards, viewable exposure tracking, random experiments, implicit learning, external fact verification or W5 genuine daily reading outcomes. Existing eight-dimension/Curator contracts and Alpha/OSanalyst are unchanged. Article value stays PA-local; no second feedback projection was added.

## Developer commands

From repository root, use Node 22 (validated 22.22.1):

```sh
npm ci --ignore-scripts
npm test --workspace human-calendar
npm run build --workspace human-calendar
node apps/web/scripts/verify-brain-reading-artifact.mjs
node apps/web/scripts/test-brain-reading-db.mjs
BRAIN_READING_BROWSER=on node apps/web/scripts/test-brain-reading-db.mjs
```

The DB script accepts only local PostgreSQL `127.0.0.1:55439`; it creates a random disposable database, installs actual migrations, uses synthetic data, and drops only that database. Browser checks use the real component, HTTP handler, service, policy worker and SQL against that disposable database; authentication and the independent ledger are test doubles. They do not establish production auth/retention or reading quality.

Runtime source is `packages/brain-reading-runtime`. After changing it, bump its package version, `npm pack` into `apps/web/vendor`, install that tarball and rerun traced artifact verification. Do not import a development filesystem checkout into PA. The original Brain package is unchanged and carries its own Unicode and third-party notices.

W4a follow-up: [dual-policy control, shadow comparison and controlled rollout](../../brain-policy-control.md).
Source only; production enablement is still gated. W4b outcome learning is deferred.

## Read-to-action drafts

See [action draft contract and release notes](ACTION-DRAFTS.md) for the owner-only
reading-to-action slice, source authorization, retries and deletion semantics.

Daily preparation and confirmed execution follow-up: [product flow and rollout](DAILY-ACTION-ROLLOUT.md). Separate flags remain off until owner/ledger activation; execution outcomes stay within Reader’s deletion and restore boundary.
