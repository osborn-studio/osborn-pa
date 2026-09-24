# Legacy saved collection import

This bounded migration attaches old `saved_urls` records to PA Cloud identity and
makes their existing body available to the new reader. It preserves the original
row and ID. Body/date/path are copied into canonical records; tags, stars,
archive metadata, summary and author remain intact on the linked legacy row.
It does not rewrite or delete the Obsidian vault or the old queue.

The production read-only preflight on 2026-09-20 found 215 saved rows, 253 queue
rows and zero canonical items. These counts overlap and are not 468 articles.
The new knowledge foundation tables were absent. Applying this file alone is
therefore not an activation procedure: deploy the audited prerequisite schema
and inspect the actual schema before running the import.

## Protocol

1. `knowledge_legacy_import_plan(user, after, limit)` is service-only and read-only.
   It returns row IDs, original URLs, whole-row PostgreSQL SHA-256 fingerprints,
   import status and account capture epoch, at most 100 rows per call. No article
   body or title leaves the database through this RPC.
2. The CLI uses the exact `normalizeCaptureUrl` shared by capture-v2. It marks
   every member of a normalized URL collision and every unsupported non-web URL
   for review. It never chooses one old article and drops another.
3. `knowledge_legacy_import_apply` locks the account and original saved row,
   checks epoch and the whole-row fingerprint, then creates identity, alias,
   optional immutable unverified revision, source provenance and import receipt
   in one transaction. Existing ambiguous mappings are refused.
4. An uncertain network response stops the batch. Replaying the same manifest
   returns `already_imported`; it never creates a second identity. A changed
   original requires a new plan/review and cannot silently overwrite an import.

The original body is `partial`/`unverified`, represented as inert text, never
scored as verified full text. `read_at` maps to opened time, not completion.
No manual capture receipts, heatmap events, network, paid calls, scoring or
materialization jobs are fabricated. Safe existing relative `.md` paths are
retained; unsafe/absolute paths are preserved in provenance while the canonical
path uses the server's `00-inbox/<canonical-id>.md` policy.

## Operator run

Run with explicit server process credentials, not a browser key. No `.env`
loader or implicit owner identity. The target user is mandatory.

```
node apps/web/scripts/knowledge-legacy-backfill.mjs plan --user=<uuid> --out=<new-private-manifest.json>
KNOWLEDGE_LEGACY_BACKFILL=apply node apps/web/scripts/knowledge-legacy-backfill.mjs apply --manifest=<manifest.json> --out=<new-private-results.json>
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` must already be in the process
environment. Plans expire after 24 hours and bind to the exact project URL.
Files are created exclusively with mode 0600; result files contain IDs/statuses,
never bodies or credentials. Stdout reports aggregate counts only. Exit 2 means
review/conflict/uncertain rows remain. Never advertise those rows as migrated.

The structural rollback works only when the import ledger is empty. After any
import, stop the operator and retain data; do not delete history to allow rollback.

## Still required before capture-v2 rollout

- Review held collisions/non-web records and reconcile changed old writers.
- Match old `articles_queue` records and upgrade materialization to use trusted
  revisions; this importer deliberately leaves the old queue byte-for-byte intact.
- Coordinate old direct writers before final cutover; whole-row CAS detects
  changes during import but is not a permanent writer fence.
- Enable trusted extraction as a separate operation after explicit source policy;
  importing old content does not authorize a burst of network or paid activity.
- Real owner login/data ownership, multi-device and invited-user acceptance.

Verification uses disposable PostgreSQL 17 and synthetic legacy rows, including
concurrent replay, old-writer conflict, transaction rollback, raw-body/path/date
preservation, reader isolation, capture identity reuse and epoch fencing. It
makes no claim that production data has already been migrated.

## Audit corrections

Canonical path collisions return `LEGACY_PATH_REVIEW_REQUIRED`; the operator
never creates two canonical identities for one local file. Required legacy
columns are typed record accesses so schema drift fails loudly. Both RPCs pin
UTC for stable row fingerprints. Empty/unsafe-path records keep original path
provenance in their source asset even without a revision. An imported item's
ledger reference prevents a hard item deletion from silently enabling reimport;
account deletion can still cascade both rows in the same transaction. A future
whole-library erase must explicitly delete import receipts as part of its epoch
transaction. Synthetic null/oversize/path/collision/schema/epoch cases are tested.

Path comparison also checks lower-case NFC equivalence, including common APFS
case/decomposed-Unicode collisions; dot/repeated-separator paths fall back to
the UUID path. The eventual materializer must still verify a destination file's
canonical ID before any overwrite. Server review codes appear as review holds
in the operator report and do not stop unrelated rows.

## Legacy note clips

The owner preflight found 20 existing `note_clip` records with `note:` URLs.
These are imported using the existing `body-exact-v1` identity, with their full
original text preserved as an unverified text revision. Metadata-only planning
returns the body hash, never the body itself; the SQL imports the locked row.
Only that explicit source type and scheme qualify. Blank notes and exact-body
duplicates are held for review. A future manual text capture reuses the same
canonical identity. Notes enqueue no webpage extraction or article score.
The source asset retains the original note URI and path. Other unsupported
schemes continue to be held rather than guessed into articles.

The final note-identity regression includes leading/trailing whitespace and
CRLF: original bytes are retained and manual capture still resolves the same
item. The null URI guard is explicit even though the audited production
saved_urls.url column is NOT NULL. Repeated body validation was removed.
