# CP2b — retire legacy Telegram in-place Vault writes

Source-only draft on main `65cffab`; independent of PR55/56. The actual deployed Telegram host remains unknown. No deployment, webhook switch, scheduler change, token rotation, or messages to real users were performed.

## Product behavior

- `/journal` and its aliases echo the reflection with an explicit manual-save instruction and `Vault 未写入`. No new cloud diary store is introduced; never interpret the reply as a durable diary save.
- Daily summaries retain the existing PA Cloud review call and Telegram delivery, with the same visible Vault notice.
- Successful goal add/complete retains the cloud command result and adds the notice; failed commands retain their failure replies.
- The old `obsidian_write`, summary/journal sync and decision-log entrypoints return False without HTTP or filesystem writes. They remain callable for compatibility but have no environment reactivation switch. No note path/content/error is logged by those retired entrypoints.
- Help no longer promises automatic diary or knowledge-to-Vault synchronization. Knowledge capture itself remains unchanged.

## Verification

New regression tests first produced5 failures /23 passes. After implementation and delivery-path coverage: **30 Bot tests passed** using `bash scripts/test-bot.sh` (all tests in test_knowledge.py). Synthetic-only mocked cloud and Telegram endpoints; no actual Telegram messages. Tests cover all four old write modes, summary/journal/decision wrappers, command outputs, goal failure, help text, authorized webhook reply and scheduled summary delivery. Repository governance checks pass; frozen six-station artifacts remain unchanged. No web business code or shared schema changes.

## Operational gates — still open

This is a source fence, not a deployed-process or OS-permission fence. Old binaries/functions, queue workers, local sync scripts and offline clients can still write until separately inventoried/stopped/revoked. Reconcile in-flight work and validate restricted OS identities before any dedicated-root migration.

The repository's bot deploy.sh is explicitly deprecated in favor of the PA web webhook cutover runbook. Do not run it just to ship this patch. Identify the actual active handler and scheduler, then choose a controlled retirement/cutover path. No claim is made that apps/web's current webhook runs this Python code. No shared credential rotation or new Mac listener is authorized by this patch.

Rollback should preserve the no-write fence. Reintroducing the old arbitrary replace/section HTTP writer is not the default rollback. A future suggestion-draft or exclusive-root materializer is a separately reviewed feature. Product acceptance must acknowledge that `/journal` no longer automatically persists diary text; Telegram/cloud goal delivery remains available.

## External audit status

Claude CLI Opus5.5 final verification retry for the preceding CP2a PR failed with expired OAuth that could not be refreshed, with no model usage or review verdict. No new CP2b Claude review is claimed. Code and tests are ready for the read-only review described in CP2B-AUDIT-REQUEST.md after interactive reauthentication. Keep this PR draft until review and the relevant release gates are complete.
