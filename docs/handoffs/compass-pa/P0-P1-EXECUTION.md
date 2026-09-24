# P0/P1 completion ledger

Current outcome: [production release and remaining gates](../../deployments/2026-09-24-production-release.md). The dated inventory below is historical.

Baseline: main b14dff6 (PR55/56/57 merged). Scope authorized: all P0/P1;
P2 excluded. Existing six-station contracts and v1 CLI stay compatible.
Only synthetic engineering fixtures are authorized at this point.

## Ordered work and acceptance

1. **Runtime inventory / P0**: verify Vercel Bot and GCP reminder independently;
   inventory local writer processes and holders without logging secrets. Stop
   obsolete schedulers only when ownership is proven. Record before/after and
   reversible recovery commands. Production status separate from source status.
2. **CP4A strict energy**: reject non-number/non-integer/out-of-domain values;
   preserve genuine zero; report invalid historical samples without rewriting
   them. Service, aggregation and UI tests; data definitions.
3. **CP3 generation** (depends on baseline): opt-in v2 protocol, strict bounded
   same-origin session requests; owner-scoped server IDs and input HMAC;
   Postgres generation idempotency; tests with two owners and expiry.
4. **CP3 feedback** (depends on 3): atomic event/state transaction, CAS,
   idempotency receipts, reads, clear/retention/restore fences, disabled by
   default. Real database concurrency/replay tests before rollout.
5. **CP3 UI/CLI** (depends on 4): durable receipts only, stable retry IDs,
   reload/cross-session verification, no Reader outbox pollution; v1 unchanged.
6. **CP4B source states**: unknown/zero/empty/failed/stale distinct in Summary,
   Review and explicit v2 Life Horizon adapter. Domain and browser negatives.
7. **CP4C metrics v2**: owner-scoped bounded pagination, canonical entity units,
   proven first capture, explicit partial coverage/null denominators. Test
   >1000 records, boundaries and duplicates; v1 shape unchanged.
8. **W4b**: exposure/outcome provenance, deterministic promotion/rollback gates,
   revision and runtime fences; synthetic traffic cannot prove personal benefit.
   Postgres/HTTP/browser tests and version-pinned packages.
9. **CP2 migration / P0**: identified old worker stop + permission revocation,
   drain/quarantine, exclusive empty directory, restore drill. Requires real
   host evidence; never claim a code flag stopped a deployed process.
10. **Reading acceptance**: independent deletion ledger + backup restore,
    configuration, authorized-material multi-day acceptance. Synthetic evidence
    alone cannot satisfy personal usefulness acceptance.
11. **Release**: focused tests then full suites/build/governance; frozen hashes;
    Claude Opus 5.5 review and dispositions. Expand migrations, separately gated
    features, owner canary, monitor, record deploy IDs and rollback evidence.

Each item stays open until its acceptance evidence exists. Code, test, audit and
production completion are separate. No private payloads/tokens enter this ledger.

## Current status

- Working branch: codex/p0-p1-completion; isolated checkout.
- Runtime: previously verified @Gosborn_bot -> https://osbornpa.com/api/webhook
  (Vercel tidecalendar-web); old GCP webhook token invalid, reminder independently
  verified valid for the same Bot. Replacement decision remains open.
- Code candidate submitted as [PR #58](https://github.com/osborn-studio/osborn-pa/pull/58).
  Local verification: 5,124 Web tests, production build, real DB/browser checks.
  See candidate and production status separately below.

### Evidence 2026-09-24

- Initial Claude invocation failed OAuth. Later two actual `claude-opus-5-5`
  audits completed: request changes, then approve default-off merge with gates.
- **Correction to old inventory:** reminder function independently verified via
  Telegram getMe: valid Gosborn_bot credential. Only the GCP webhook credential
  was invalid. Do not stop reminders until replacement behavior is verified.
- CP4A red run reproduced five coercion failures (null/false/true/empty/string).
  Strict domain + historical mean fix green: 29 tests. Summary/Review regressions
  plus domain/service: 64 tests. Later full suite and four-width GUI checks passed.

### Local P0 retirement containment

2026-09-24: installed LaunchAgent wrapper points to
`/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/web/scripts/knowledge-vault-backfill-http.mjs`.
The installed script lacks `assertLegacyKnowledgeConsumerActive`, even though
`~/.config/osborn-pa/legacy-knowledge-consumers.retired` exists. No matching
loaded LaunchAgent appeared in `launchctl list`.

Explicitly disabled `gui/<current uid>/com.osborn.knowledge-vault-sync` with
launchctl; verified the launchctl entry reports `disabled` afterward. This blocks that LaunchAgent's
future activation only; it does not prove all processes/other hosts are stopped
or revoke filesystem permissions. No notes were read or changed. Re-enabling
requires an upgraded guarded worker and the CP2 exclusive-root acceptance;
do not simply restart the unsafe installed copy.

### Candidate status (not production closure)

CP3 and W4b now have gated end-to-end implementation candidates, migrations,
transaction tests and browser integration; CP4 energy/source states and explicit
metrics v2 are implemented. Missing historical first-capture evidence remains
unknown by design. Richer LH server generation currently remains date/timezone
only; no private source ingestion has been added. CLI v2 prepares envelopes and
does not upload. See P0-P1-VERIFICATION.md and P0-P1-ROLLOUT.md for limits.

P0 local legacy auto-start is contained. Cross-host writer isolation, permission
revocation, in-flight drain, GCP reminder disposition and cloud deployment remain
open. Independent production ledger/restore acceptance, global account erasure,
real-material three-day acceptance remain release gates. External audit results
and subsequent locally verified follow-ups are recorded in the audit disposition.
