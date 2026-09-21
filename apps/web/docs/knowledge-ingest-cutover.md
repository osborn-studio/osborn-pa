# Knowledge ingest / consumer cutover

Legacy `/api/knowledge-save` callers use the shared runtime service. If the
caller qualifies for `KNOWLEDGE_LEGACY_INGEST_V2`, that service dispatches to
canonical ingest with no fallback after failure. Otherwise it checks the same
legacy consumer policy as `/api/knowledge-sync` before constructing a database
client or starting extraction/enrichment.

| Legacy ingest selection | Legacy consumer | Result |
| --- | --- | --- |
| Canonical enabled for this principal | Any | Canonical RPC; its own activation/schema/epoch gates apply |
| Legacy path | Active | Existing saved/queued/duplicate contract |
| Legacy path | Retired or local retirement marker present | HTTP 503, `KNOWLEDGE_INGEST_PAUSED`; no legacy save side effects |
| Legacy path | Invalid configuration or unreadable marker | HTTP 503, `LEGACY_KNOWLEDGE_CONFIGURATION_ERROR`; no legacy save side effects |

Authentication and input validation precede the guard at the HTTP boundary.
Unauthenticated callers still receive 401. This does not delete existing queued
records or change the saved/queued/duplicate semantics of a successful request.
It deliberately rejects the whole legacy save operation, including duplicates,
while paused, rather than reading the database to manufacture a success.

This is a local admission guard, **not** an atomic database writer fence or a
consumer liveness probe. It cannot stop older deployments, direct writers,
in-flight requests, or remote cron processes. An enabled canonical entry point
does not prove its worker or materializer is running. PR32's database fence and
explicit consumer inventory remain separate requirements.

## Release gate

The earlier reader-only acceptance deployment selected legacy ingest OFF,
legacy consumer RETIRED, and new workers OFF. It must not be promoted as an
operational capture release. This patch makes that inconsistency visible as a
failed save; it does not repair or activate the downstream pipeline.

Before a capture-capable owner release:

1. Pin source commit, migration set, principal scope and enabled routes. Verify
   the actual runtime configuration, not just the presence of environment keys.
2. Drain/reconcile the legacy queue and identify local, remote and older deployed
   writers/consumers. Do not reactivate unsafe legacy vault writers merely to
   make a smoke test pass.
3. Test an authenticated real save and duplicate through the selected path,
   extraction/score outcome, reader revision and expected materialization ACK.
   Distinguish a durable pending receipt from completed processing.
4. Verify owner/non-owner isolation, retained workbench/nine boards/calendar,
   and data-preserving rollback. Reader-only access or anonymous 401/503 checks
   do not satisfy this gate.

## Local verification

`knowledge-ingest-consistency.test.js` tests the real service dispatch and HTTP
handler with isolated I/O; the legacy consumer policy itself is not mocked.
Other legacy happy-path suites explicitly select an active consumer so the
operator's home-directory retirement marker cannot change their fixtures.
On macOS, use a canonical (non-symlink) `TMPDIR` for the existing direct-CLI
fixture: `/var` versus `/private/var` otherwise makes its direct-entrypoint
comparison skip execution. This remains a separate CLI-path portability debt.

Legacy client inspection: Chrome and Safari popup code displays `data.error`
and re-enables Retry without clearing its in-memory `pageData`; Telegram's
helper returns failure for non-2xx. None of these observations establishes a
durable retry outbox across popup/browser restart. That client durability is a
release prerequisite before intentionally exposing a prolonged ingest pause.
The unset consumer mode retains legacy compatibility; it is not a liveness
assertion. Empty/invalid values intentionally remain errors rather than silently
reactivating a retired writer.
