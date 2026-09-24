# Retiring legacy knowledge consumers without stopping life sync

This guard is an operational preparation step. It is NOT a database write fence,
not account scoped, and does not cancel already executing work or older binaries.
Canonical capture/extraction/materialization remain independently default OFF.

## Updated consumer contract

`KNOWLEDGE_LEGACY_CONSUMER_MODE` accepts exactly `legacy` or `retired`. Unset keeps
legacy compatibility. Blank/unknown values fail closed. The existence of
`~/.config/osborn-pa/legacy-knowledge-consumers.retired` retires all updated local
knowledge consumers under that OS user even if an old environment says `legacy`.
The file is never read; even a symlink/directory retires. Inspection errors other
than ENOENT fail closed. No path, credential or marker content is returned by API.
On stateless deployments set the environment value explicitly to `retired`.
Home resolution is lazy and errors fail closed. A configuration error (including
whitespace/CRLF mode values) is not a reason to restore an old writer.

Guarded entry points:

- `sync-queue.mjs`: queue drain, WeChat extraction, image repair and knowledge drift
  materialization, including direct exported calls. Goals and schedule still run;
  retirement skips all knowledge queries, uploads, files and manifest updates.
- Both `knowledge-vault-backfill*.mjs` CLIs: rejected before remote reads or vault
  access (also for dry-run/force; use separate read-only inventory tools).
- Authenticated `POST /api/knowledge-sync`: 410 with `LEGACY_KNOWLEDGE_RETIRED`, or
  503 on invalid configuration, before dequeue. Unauthorized remains 401.

Goal/calendar file writing resolves the vault independently of the Supabase client.
The life services may still need their own configured storage credentials. Script
env loading preserves an explicitly blank mode so it fails closed. The direct
backfill `processRow` export is guarded as well as its CLI.

Retired combined sync returns successfully after its life phases. Invalid policy
sets a nonzero exit status after the life phases. Direct knowledge calls throw a
stable code. Existing life services retain their previous skip/error behavior;
this status does not prove goal/calendar credentials or production sync work.

## Required operational cutover order

1. Inventory ALL hosts and identities: crontab, launchd/systemd, running commands,
   wrappers, API deployments, HTTP backfills, vault watchers and manual exporters.
   Resolve actual executable checkout/hash, vault, credential *names*, scheduler
   and user; never copy credentials into evidence. Repository search alone is not
   runtime evidence. A missing process does not prove a scheduler is retired.
2. Back up the exact selected scheduler configuration privately; record hashes.
   Stop/disable ONLY knowledge-only schedules. Upgrade combined scripts and use
   retirement mode so goals/calendar remain. Do not change unrelated vault jobs.
3. Drain/terminate exact already running knowledge processes and verify none
   remain, then install the marker (0600) and retire each deployed API via env.
   The marker alone cannot stop N-1 binaries, other OS users or remote hosts.
   Changing it mid-run is not an atomic revocation boundary.
4. Reconcile pending/processing/failed legacy queue rows explicitly; never mark
   synced unless exact content was actually observed at the intended location.
   Verify per-account canonical DB write fences, direct writer migration, stale
   epoch/activation races and local file edit preservation before activation.
5. Pilot the canonical materializer in a NEW EMPTY dedicated vault. Do not point
   it at an existing vault merely because these consumers were retired. Existing
   vault ownership, collision/revision merge and rollback still require proof.

Rollback leaves retirement in place unless an operator explicitly reviews and
restores a selected legacy writer. Restoring a backup is not an automatic failover:
old writers can overwrite notes or bypass canonical authority. This change neither
rewrites original notes nor drains, deletes or mutates legacy queue rows.
