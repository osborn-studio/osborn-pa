# Canonical Markdown materialization v1

> **2026-10-06 update (knowledge loop item 2, phase 1)** — see "Imported bodies and scheduled runs" below.
> Unverified import/capture bodies are now eligible (labelled in the document), a per-device pending scan
> exists, device grants may last 90 days, and an hourly LaunchAgent runs the scoped consumer.

Cloud renders the current, complete `public-web-extractor-v1` revision into a deterministic Markdown document. The local consumer writes that exact document, then acknowledges the same account epoch, item, revision, row version, path and document hash. A successful acknowledgement means **this device observed those bytes at that time**. It does not mean every device is synchronized or that the local file cannot subsequently change.

This release is OFF by default, not installed as a cron job, and has no production migration/activation in the PR. It does not solve real publisher completeness, phone sharing, or retire all old writers.

## Data contract

`knowledge_materialization_list(p_user,p_epoch,p_after,p_limit)` returns at most 100 eligible IDs using UUID keyset pagination. Acknowledged items remain visible so future scans detect local edits or deletion. Unverified capture/import, partial, blocked, missing, removed and unresolved items are ineligible. Their original Cloud data is preserved. A complete revision alone does not imply any score threshold; scores and activity are untouched.

`knowledge_materialization_snapshot(p_user,p_epoch,p_item)` returns `canonical-markdown-v1`, stable IDs, epoch, row version, Cloud canonical path, exact Markdown, SHA-256 document hash and opaque snapshot token. JSON-quoted YAML scalars preserve title/source metadata. The raw immutable body is appended without normalization. The document includes canonical ID, revision ID/body hash, source/channel/saved time and extraction provenance. The snapshot refuses unsafe/NFC-colliding paths and active/failed legacy queue rows at that item/path.

`knowledge_materialization_ack(...)` re-renders under account → item → queue locks and refuses any stale epoch/pointer/version/path/hash. It appends a `synced` canonical queue projection at the current row version (or validates an identical existing projection), then upserts a device-specific historical receipt. Old `waiting_for_body` versions, saved_urls, revisions, collection events and capture receipts remain unchanged. It never exposes a `pending` row to the unsafe old consumer. Queue conflicts roll back the entire ACK. An unexpected waiting row at the already-published current row version is a reconciliation error: do not auto-promote it or delete its contents. Inspect its producer and retained bytes, reconcile the old writer, then explicitly retry. Ordinary duplicate re-capture of a complete item does not create this row (database regression included). `synced_at` records the acknowledged projection time, not continuous filesystem truth.

All RPCs require service_role. Receipts cascade away if their owning revision/item/account is erased; they are historical while that source exists, not an immutable compliance ledger. The new receipt table denies direct anon/authenticated/service_role access; SECURITY DEFINER RPCs own the scoped writes. This CLI is for the trusted local integration host, not a browser/mobile app. Never distribute its service-role credential to capture clients.

## Filesystem behavior and recovery

Python 3 standard library on macOS/Linux. The root must already exist, be absolute/real, and contain no symlink components. First binding requires an **empty dedicated vault**; do not point it at the current legacy vault. If Finder added .DS_Store or an interrupted first binding left a hidden temp, use a different empty directory or inspect that exact artifact before manually removing it; the worker never cleans a prefix indiscriminately. The binding fixes root, project, user and device. A per-root advisory lock excludes another instance of this worker.

Directory descriptor traversal with `O_NOFOLLOW` refuses parent/file symlinks. Files are published with a same-directory temporary file, file fsync, atomic hard link without replacement and directory fsync. New notes are mode 0600, new folders 0700. Existing equal bytes are replayed without altering the note. Different bytes, including an older canonical revision, are a reported conflict and never overwritten. Concurrent independent note creation is protected by no-replace publication.

- Crash before publication: an exact invocation-owned hidden temp may remain; it is not a note or acknowledged. No broad prefix cleanup deletes unknown files.
- Crash/network loss after publication: the next scan verifies identical bytes and repeats the fenced ACK safely.
- Cloud changed after local write: ACK fails. The old local snapshot remains unacknowledged; do not delete it automatically. Account erase cannot revoke offline copies.
- Local edits after ACK: the next full scan reports conflict; old Cloud receipts remain historical facts. Local deletion is recreated on the next scan.
- New complete revision at the same occupied path: conflict, requiring a future explicit merge/replacement workflow. This version intentionally does not auto-replace originals or user edits.

This is not an OS sandbox. A malicious local actor concurrently relocating directories outside the vault is outside the trusted single-user filesystem contract. Filesystems must support regular files, directory descriptors, hard links and fsync. No network/cloud-synced filesystem guarantee is made.

## Explicit operator run (after rollout gates)

Keep secrets in the already configured integration host environment; never in tracked files or command arguments. Required environment names:

- `KNOWLEDGE_MATERIALIZER_V2=on` (anything else exits before network)
- `KNOWLEDGE_MATERIALIZER_VAULT`: precreated empty dedicated real directory
- `KNOWLEDGE_MATERIALIZER_USER_ID`: exact approved owner UUID
- `KNOWLEDGE_MATERIALIZER_DEVICE_ID`: stable UUID unique to this binding
- `KNOWLEDGE_MATERIALIZER_EPOCH`: explicitly approved current epoch; never automatically rebase after rejection
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`: existing trusted backend credentials
- Optional `KNOWLEDGE_MATERIALIZER_AFTER`: previous report's `next_after`; omit to start a fresh full scan

Run `python3 apps/web/scripts/knowledge-materialize.py`. Each run scans up to 100 IDs. If `more=true`, resume with `next_after`; a later full scan must start without the cursor to check earlier files for drift. Output contains counts, item IDs and fixed error codes, no body/path/provider error/credential dumps. Exit 2 means errors or more work; zero means this bounded full scan completed, not that the whole PA product is accepted. Known server refusal codes remain distinct; response messages outside an exact allowlist are discarded. Network/epoch failure stops with accumulated counts and a cursor before the uncertain item, so the next run can recover it. No implicit network retries or paid calls.

## Activation gates

1. Apply and verify only this migration plus its prerequisite knowledge migrations in isolated test/staging first. Do not push unrelated repository migrations.
2. Actual complete publisher extraction must pass source acceptance; synthetic fixtures are not evidence of this.
3. Use only a separate empty vault for the initial owner pilot. Existing `sync-queue.mjs` scans saved_urls and can overwrite canonical paths; its retirement/fencing and old queued work reconciliation are mandatory before the current production vault is used. Querying queue state is not a global fence against old deployed writers.
4. Normal owner login, deployed service-role access controls and real local filesystem acceptance remain separate. No production cron, source worker or alias activation is implied by passing CI.
5. To stop: unset the materializer flag/stop the invocation; revoke its credential if needed. Do not drop receipt history or remove local notes as rollback.

## Verification

`python3 apps/web/scripts/test_knowledge_materialize.py`: temporary filesystem tests for exact replay, edits, revisions, crash/ACK recovery, binding, process lock, unsafe paths, symlinks/FIFO, creation races, output privacy and gate/cursor behavior.

`node apps/web/scripts/test-knowledge-materialization-db.mjs`: disposable PostgreSQL 17 at loopback port 55439, real capture and extraction publication, server-generated Markdown written by the real Python writer to a temporary vault, concurrent/idempotent ACKs and owner/epoch/version/path/queue rejection. No private production notes, mobile share, publisher request or paid model is used.

## Imported bodies and scheduled runs (2026-10-06)

Owner decision: imported bodies are materialized too, into a fresh folder of the existing vault
(`/Volumes/AIMATE_WORK/osborn knowledge/PA-Canonical/`), by an hourly LaunchAgent. Design:
`docs/superpowers/specs/2026-10-06-materialize-imported-design.md`. Migration `20261006150000`.

- **Eligibility** (`knowledge_materialization_eligible`, shared by list, list_pending and snapshot): a complete
  `public-web-extractor-v1` revision (unchanged), or a `capture-unverified-v1` / `partial` revision whose item has
  no `articles_queue` row at its current row version other than this revision's own `synced` projection. A
  same-version `waiting_for_body` row keeps the item out (ACK would refuse it) until queue reconciliation.
- **Rendering**: public-web documents are byte-for-byte unchanged. Unverified documents keep the same
  `canonical-markdown-v1` frontmatter (`extractor_version`, `extraction_state: "partial"`) and start with
  `> 正文来自导入或剪藏，尚未经 PA 核实；以 PA 为准。`
- **`knowledge_materialization_list_pending(p_user,p_epoch,p_device,p_after,p_limit)`**: eligible items this device has
  not acknowledged at the current revision, row version, path and epoch. `list` remains the full audit. Both return
  at most 100 ids; `device_access` and `/api/knowledge-materialization` accept `list_pending` for the granted device only.
- **Grants**: at most 90 days (database `device_grant_window_check` and the deployment window both apply). Only a
  database operator enrolls; revocation (`revoked_at`) refuses every later call with `MATERIALIZATION_GRANT_INACTIVE`
  (already returned bodies and local files cannot be recalled). Removing the Vercel variables is a second gate,
  not a substitute for database revocation.
- **Consumer**: `KNOWLEDGE_MATERIALIZER_SCAN=pending|full` (default full) and `KNOWLEDGE_MATERIALIZER_MAX`
  (pending 500, full 2000, at most 5000). A persistently conflicting item never blocks later ones. Writes remain
  no-replace: a changed revision or a user edit is a reported conflict, never an overwrite or a deletion.

### Activation (owner + operator)

1. Remove the retired crontab line `*/5 … tidecalendar-web/scripts/knowledge-sync-cron.sh` (its `sync-queue.mjs`
   predates the retirement guard). Confirm no legacy writer targets `PA-Canonical/`.
2. Owner: `OSBORN_PA_USER_ID=<owner uuid> OSBORN_PA_EPOCH=<epoch> ops/bin/osborn-pa-materializer-enroll.sh`.
   It writes `~/.config/osborn-pa/materializer.env` (0600) and the empty vault folder, and prints only the token hash,
   device id and window.
3. Operator: insert the `pa_materializer_private.device_grant` row with exactly those values; set Vercel
   `PA_MATERIALIZER_ENABLED=owner`, `PA_MATERIALIZER_DEVICE_ID`, `PA_MATERIALIZER_EPOCH`, `PA_MATERIALIZER_TOKEN_SHA256`,
   `PA_MATERIALIZER_NOT_BEFORE`, `PA_MATERIALIZER_EXPIRES_AT`; redeploy.
4. Install `ops/launchd/com.osborn.pa-materializer.plist` and kickstart once; read
   `~/Library/Logs/osborn-pa-materializer.log`. The first full materialization takes a few hourly runs.
5. Rotation before expiry: `OSBORN_PA_RENEW=1 ops/bin/osborn-pa-materializer-enroll.sh` issues a new token for the
   same vault/user/device (the vault binding must match), then enroll its grant and Vercel values and revoke the old grant.
   Epoch change: runs fail closed; re-enroll explicitly.
6. Bounded scans: the wrapper keeps a cursor per scan mode in `~/.config/osborn-pa/materializer-state/` and resumes
   the next hour; a completed scan starts again from the beginning.

Not in this phase: replacing notes after a revision change, cleaning old paths, readable file names for
`<uuid>.md` paths, the 53 body-less items, and the IMA-KB folder consolidation.


## canonical-markdown-v2 (2026-10-07)

Design: `docs/superpowers/specs/2026-10-07-canonical-markdown-v2-design.md`. Migration `20261007120000`.

- **Fields** (all JSON-quoted, fixed order; v1 keys unchanged): `materializer_version`, `type` (`knowledge-item` |
  `note-clip`), `title`, `canonical_id`, `content_item_id`, `revision_id`, `body_hash`, `canonical_path`,
  `source_ref` (`<canonical_id>@<revision_id>`, a body-revision reference), `source`, `source_url` (http(s) only),
  `channel`, `source_type`, `saved_url_id`, `saved` (µs UTC), `saved_at` (ms UTC), `created` (Asia/Shanghai date),
  `tags` (controlled `source/<channel>`, always an array), `extraction_state`, `extractor_version`, `corpus_state`.
- **Deterministic inputs only**: the item row (bounded by `row_version`), its current revision and that revision's
  `source_metadata`. `saved_urls` is never read, so `pa_tags` and `external_id` wait until free tags and external ids
  live in the canonical layer.
- **In-place format migration**: snapshots carry `replaces_document_hash` (the v1 document of the same revision).
  The consumer replaces a local file only when its bytes hash to exactly that value, after an independent verified
  backup at `<vault>/.pa-materializer-replaced/<item_id>/<sha256>.md`; anything else is still a conflict. ACK upgrades
  a projection only when it equals that v1 rendering (exact fence UPDATE permit for `content`, `synced_at`). Receipts
  record `materializer_version`; `list_pending` re-lists v1-acknowledged items once.
- **Deploy order**: update the consumer checkout to this release first, then apply the migration (an older consumer
  only reports `SNAPSHOT_INVALID` for v2 snapshots and writes nothing).
- Residual risk: an editor saving by replacing the file in the instant between the final check and the rename loses
  that save. Backups are never cleaned automatically.
