# PA production release — 2026-09-24

The later [PR63 application release](2026-09-24-path-contract-release.md) supersedes
the Web deployment below. Database and operational gates remain as recorded.

## Database: committed and verified

The 21 pinned migrations were committed atomically using the reviewed runner.
Exact applied versions, stored SQL/name and application definer/caller permissions
were checked after commit. The application feature flags were not enabled.

The fresh application backup was restored inside a temporary encrypted PostgreSQL
cluster before release. Archive, manifest and restore-report hashes are committed
in [the attestation](2026-09-24-release21-attestation.json). The private production
release receipt SHA-256 is `cb878be97f587cca72a876b4bf7218e06561e4d741aae3f482d6d443d1f24768`.
Private data, raw receipts, row counts, role inventory and credentials remain
outside Git and were not supplied to Claude. Storage objects/managed schemas and
full-host disaster recovery remain outside this application backup's coverage.

## Web deployment: promoted and verified

- Source: `58fa4f5766c195a11dc7486abf9f9d9f609844f7`, including PR60 and PR61.
- Candidate: `dpl_7vTza3htjo84B9d8cA7rDjjcyTUY`.
- URL: https://tidecalendar-obfsa2vdr-gilosbornhellos-projects.vercel.app
- Deployment metadata: READY, regions `["iad1"]`.
- Built with `--prod --skip-domain`, then promoted after both PR CI matrices passed.
- Vercel alias API confirms `osbornpa.com` points to the candidate deployment ID.
- Anonymous probes: login/Safari bundle 200 (manifest matched); local writer
  health 503; LH v2/capture/retention/learning routes 401; Reader
  `403 SESSION_REQUIRED`. No note payload or Telegram message was sent.

Initial staging candidate `dpl_FrrgnbqBRKB11DAcdTjcqy7M2kqu` did not include PR61
and must not be mistaken for the final candidate.

## Validation

PR60 CI Node22/24 and workspace passed. PR61 local Web suite: 5,137 tests, zero
failures; 71 focused cases passed. PR61 CI Node22/24 and both workspace checks passed. Claude CLI Opus5.5 reviews and explicit dispositions are retained in the
release and CP2 audit documents; source-only review is not production acceptance.

The release fixture initially needed two Ubuntu environment corrections: an
owned Unix socket directory and pg_config's binary directory on PATH. The final
native fault tests pass on both CI versions, including client interruption before
and after DDL and atomic rollback of DDL/history. No production DDL was attempted
while those CI failures were unresolved.

## Old writers and retained reminders

The active Telegram webhook was verified as `https://osbornpa.com/api/webhook`.
The old GCP webhook's anonymous Cloud Run invoker binding was removed; authenticated
or in-flight calls were not thereby proven stopped. The valid GCP reminder and
two daily schedules remain enabled; Vercel notifications remain off.

Local AST inspection of the actual GCP reminder source (daily_reminder, June20
revision) confirmed a reachable cmd_summary -> obsidian_sync_summary ->
obsidian_write path. Its resolved writer base is osbornpa.com. The promoted writer host guard is active. An empty-body request using the existing reminder writer credential returned 401; the credential cannot enter the writer route. No path or note content was sent. No source credentials or private payloads were printed.

The installed local legacy LaunchAgent remains disabled. That is containment,
not complete filesystem permission revocation or proof about every host.

## Remaining P0/P1 activation gates

| Item | Current boundary |
|---|---|
| CP2 safe local materialization | Exclusive destination decision, dedicated OS identity/permissions, old holder revocation, drain/quarantine and restore acceptance remain open. Current shell has no noninteractive sudo. Existing notes were not moved or overwritten. |
| CP3 feedback persistence | Code and schema are available; owner activation remains off until its independent deletion namespace and recovery acceptance exist. |
| CP4 semantics and metrics | Code is deployed; private-material production product acceptance has not been performed. |
| Reader feedback and W4b | Code/schema implemented, learning stays off. Brain's separate provider exists, but its latest rollout record still lacks production HTTPS enrollment and actual PA caller acceptance. |
| Deletion/restore acceptance | Application restore passed; independent-ledger reconciliation, global erasure and authorized multi-day product acceptance are not replaced by it. |

The earlier completion/readiness files are historical snapshots. This document
is the current production outcome; neither merged code nor a successful deploy
means every P0/P1 activation gate is complete.

## Post-promotion checks and recovery boundary

Formal-domain login and clipper health returned 200; clipper manifest matched.
Writer health returned 503. Anonymous capture/LH requests returned 401, Reader
returned 403. The actual old reminder writer credential returned 401 with an
empty body. No Telegram message or private product material was submitted.

Production environment inventory confirms LH_V2_ENABLED, BRAIN_READING_ENABLED,
BRAIN_LEARNING_AUTOMATION, NOTIFY_CRON_ENABLED and KNOWLEDGE_MATERIALIZER_V2 are
unset, therefore default off. This is a deployed baseline with gated features,
not personal learning activation or completion of every operational gate.

If capture safety needs rollback, the earlier staged application deployment
`dpl_FrrgnbqBRKB11DAcdTjcqy7M2kqu` retains the new writer denial. It is a candidate
forward-compatible fallback, not a tested rollback exercise. Do not automatically
return to the September23 deployment that reported the legacy writer available.
No rollback or destructive database restoration was performed.

## Sidebar presentation follow-up

A later user report identified the legacy-looking layout. Read-only verification
confirmed the formal alias still targets the release above and the current
project environment inventory contains no `PA_SHELL_V3` setting. The deployed
source retains AppShell/ResizableShell, but RootLayout defaults to the legacy
layout without this setting. Sidebar code is not retired. Prior deployment
configuration history has not been established. This release's smoke checks
did not cover authenticated sidebar presentation; do not describe them as
complete UI continuity acceptance. No UI flag was changed in response to this
informational question.
