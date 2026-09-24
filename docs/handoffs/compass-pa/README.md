# Compass PA — write-safety delivery

The CP1a record below is the first independently reviewable slice of the Compass implementation plan. Operational CP0, CP2–CP8 and production release are not claimed complete. CP1b implementation and its unresolved activation gate are tracked separately in [CP1b rollout](CP1B-ROLLOUT.md), [verification](CP1B-VERIFICATION.md) and [audit disposition](CP1B-AUDIT.md). See [baseline and writer inventory](BASELINE.md).

## Change

`POST /api/obsidian-write` now treats only ENOENT as a missing note. Read permission, I/O and other failures abort every write mode instead of replacing the old contents with an empty-buffer result. Both HTTP errors and server logs use the fixed `vault_write_failed` error and cannot echo filesystem error messages. The stale public-token comment is corrected to match existing privileged auth; auth itself is unchanged.

Existing successful append/replace/section/append-to-section semantics stay intact. Replace on an unreadable note now fails even if it would have been writable. If a read fails before a missing-section validation, the operation now returns 500 instead of reaching the later 400. No strict-mode, size, concurrency or durable-host claim is made.

## Validation

- RED before fix: 14 failed / 6 passed in the new route suite, including truncation risk and raw error disclosure.
- Final focused suite: 39 passed (route failure/success, path security, integration auth).
- Full Node 22 suite and build: see VERIFICATION.md for the exact final result.
- Real temporary filesystem notes, an actual chmod permission failure (skipped only for root), and actual ENOTDIR path resolution are exercised. EIO/EACCES/ENOTDIR read faults and ENOSPC write faults are injected around real file operations; these are not production fault tests.
- 47 frozen schema/golden files match baseline bytes: [manifest](COMPATIBILITY.json). No database or frozen bridge protocol changes.

## Independent audit

[Opus round 1](OPUS-ROUND1.md) found a weak Error-serialization test. Fixed with exact logger argument assertions, positive write-spy controls and a real path-resolution failure case. The permission test now asserts the response body. The existing section separator formatting remains explicitly documented.

Raw filesystem code/message logging was not reintroduced for diagnostics. Suggestions about atomic rename, UTF-8, input validation and concurrent symlinks belong to later reviewed work; in particular, rename does not promise safety against uncooperative editors. [Opus round 2](OPUS-ROUND2.md) found no blocking defects within CP1a. Accepted scope clarifications: injected ENOSPC tests prove error redaction, not preservation after a real partially completed write; directories can be created before a read fails. No atomicity or concurrency guarantee is made. The path-failure test title was narrowed to “before writing”. An ordinary Error without code also follows the existing non-ENOENT branch; the reviewer’s optional extra case remains non-blocking.

The suggested dangling-leaf-symlink concern is already rejected by the current resolver’s lstat/isSymbolicLink check; concurrent replacement remains a separate limitation. A temp+rename strategy alone would not protect uncooperative editors, so no such migration was silently added.

## Rollout boundary

No production deploy, filesystem migration, writer shutdown or secret inspection was performed. CP1a may be released independently after the actual target host and a safe rollback deployment are identified. Do not enable a new materializer or revive broad legacy writers as part of this patch. Disable the affected writer rather than rolling back to unsafe read-failure handling.

## CP2a direct-writer migration

The independent [private writer client slice](CP2A-PRIVATE-WRITER.md) removes public-token fallback and preserves queue fallback on network failure. See [verification](CP2A-VERIFICATION.md). It does not retire legacy consumers or authorize production activation.

## CP2b legacy Telegram writer retirement

[Source retirement and operational gates](CP2B-BOT-RETIREMENT.md): old in-place writes are disabled, Telegram/cloud command replies preserved, manual-save notice explicit. [External review is pending](CP2B-AUDIT-REQUEST.md), not claimed passed.
