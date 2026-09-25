# Article personal records and Today availability

## User-facing change

The existing /knowledge article pane now has private keywords (up to 12), a
4,000-character note and an explicit judgment (unrated/useful/not useful/verify).
It is available before AI analysis, stores on PA, and does not feed analysis,
workspace sharing or recommendation preferences. Clearing fields clears content;
revision metadata remains for concurrency. Archive retains records, hard source
or account deletion cascades, and ownership reassignment purges old notes.
Ordinary application backups include these records; restoring an older backup can
restore older content. They are not covered by the independent recommendation
profile deletion ledger. No account export integration is introduced here.

An uncertain save retries the same command, or reloads the current saved version
while retaining the draft. Conflicts require an explicit reload before resaving;
the latest server content can be compared with the retained draft. Switching
articles/closing the pane warns about unsaved or uncertain input. Full-page
navigation uses the native unsaved-change warning. Article opening no longer
marks it read after 30 seconds. Explicit read controls remain.

Today now describes an unenrolled dark launch as not yet available instead of
invoking an unconfigured ledger and showing a backend failure. It offers retry
and a library link, hides unusable controls, and does not imply zero articles.
Once ledger enrollment exists, disabled-state access still invokes that ledger,
retaining the existing protected clearing behavior. First-use question/keyword
settings expand automatically. A request is bounded at 30 seconds.

## Storage and deployment

Migration: `20260925150000_article_personal_notes.sql`. Private RLS table with no
direct API-role access; service-role-only RPC. HTTP resolves only a user session,
rejects cross-origin writes and binds the authenticated owner. GET uses one
ownership-checked MVCC snapshot; PUT serializes per source with NO KEY UPDATE,
3-second lock timeout, expected revision and latest-command replay. Invalid
Unicode is rejected before PostgreSQL JSONB parsing. No changes to machine or
recommendation payloads, general tasks, Sidebar flags or old migration files.

Apply only as part of the next exact pinned pending-migration bundle, after fresh
encrypted backup/isolated restore. This new migration expands the previously
rehearsed six-file pending bundle; that older receipt does not approve this one.
No production SQL, deployment or feature activation was performed for this change.
Rollback UI by reverting the release; retain dormant private rows. Do not drop
notes to roll back an application. Existing article and account deletion paths
continue to own their respective lifecycle.

## Verification

- Node 22: 249 Web suites, 5,214 tests passed.
- Production build and workspace checks passed.
- Native local PostgreSQL: ownership, RLS/ACL, replay, conflicting duplicate,
  real simultaneous CAS writes, read without FK blocking, clear contents,
  owner reassignment and source deletion passed. Disposable synthetic DB only.
- Native browser synthetic fixture: edit keywords/judgment/note, save, reload;
  widths 320/768/1024/1440 show no horizontal overflow. Today unavailable state
  and retry/library affordances checked. This is not a production session test.
- Initial run on host Node 26 hit existing localStorage runtime incompatibility;
  reran on the supported CI Node 22. Translation test now selects the intended
  status message because the article pane legitimately has multiple statuses.

## Opus 5.5 review disposition

Actual Claude CLI `claude-opus-5-5`, tools disabled, empty MCP; code/synthetic only.
First review requested changes: invalid Unicode plus locked uncertain saves,
GET row locking, ownership lifecycle and missing concurrent tests. All addressed.
Archive is intentionally not deletion and is now explicit in UI. Clear means
content clearing, not erasure of revision metadata. Cache-Control remains private
no-store with Vary Cookie/Authorization. Second review reports no unresolved code blockers. Its additional test-evidence request (FOR UPDATE NOWAIT during the open GET transaction) was added and passed. Raw reviews are in ARTICLE-PERSONAL-OPUS-1.md and ARTICLE-PERSONAL-OPUS-2.md.
