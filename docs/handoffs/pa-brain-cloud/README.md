# PA / cloud Brain integration checkpoint — 2026-09-23

## Delivered in this change

Integrates the previously unmerged `codex/pa-reader-s3` work with PA main at
`af6a880`. Retains canonical capture, current Reader/digest/translation, and the
newer durable reader outbox. Adds compatibility with the canonical database write
fence; historical S1/S3 evidence remains historical and is not cloud acceptance.

- Behavior feedback delegates to `knowledge_legacy_reader_status`, then commits
  its CAS revision and immutable Brain outbox in the same transaction.
- Source links must resolve to the current, owned canonical item. Bridge writes
  require an active per-user canonical write fence and a captured source version.
- Legacy and bridge request IDs share a collision-checked namespace. Duplicate
  retries return stored receipts without replaying later state changes.
- Terminal rejections have immutable negative receipts, so a lost response followed
  by a definite conflict can be resolved without late retries resurrecting the event.
- Offline queues preserve unresolved requests; legacy and bridge intents cannot
  overtake earlier unresolved actions. Session expiry permits retry after login.
- New bridge enqueues wait for older reader requests to drain. Confirmed legacy
  receipts advance the locally known bridge revision.
- The readiness endpoint requires canonical integration. No pre-canonical bridge
  deployment can pass the new application gate.
- Fixes direct CLI entry detection on macOS symlinked temporary paths so blank
  legacy-consumer mode configuration correctly fails closed.

## Verification

Use Node 22 for the repository checks. The local PostgreSQL harness creates and
removes only its own disposable database at `127.0.0.1:55439`; it does not read
application credentials or access a production database.

```sh
npm ci --ignore-scripts
npm test --workspace human-calendar
npm run build --workspace human-calendar
node apps/web/scripts/test-pa-bridge-canonical-db.mjs
```

The database check covers an active fence, bridge/legacy interleaving, CAS,
no-op feedback, duplicate/concurrent replay, atomic outbox failure, canonical
identity preservation, new captures, rollback retention and reinstallation.
The full Node 22 web suite passed 4,940 tests in 222 files. The production build
and workspace CI checks passed.

Claude CLI Opus 5.5 independently reviews the integration; findings and their
resolution are recorded in the change description. Private raw review receipts
are retained outside Git.

## Deployment order and current limits

Do not enable the bridge flags merely because this merge builds. Apply the S1,
S3 and `20260923090000_pa_bridge_canonical_reader.sql` migrations together in a
reviewed deployment transaction before enabling the bridge. Confirm the existing
owner's canonical write fence and import state; this migration does not activate
or repair a user fence automatically. Keep `PA_BRIDGE_ENABLED`,
`PA_READER_BRIDGE_ENABLED` and their public UI counterparts off until those checks
and the intended transport have passed.

Rollback disables bridge RPC execution/readiness and preserves source snapshots,
receipts, outbox and canonical Reader operation. Reapplying the forward integration
migration restores the bridge capability after verification. Never roll back by
dropping retained source or receipt tables.

The Reader still requires `PA_READER_BRIDGE_DEPLOYMENT=local_conformance`. Cloud
transport, least-privilege service authentication, cloud-specific authorization,
actual model processing/result adaptation and end-to-end acceptance remain a
separate unfinished increment. Do not set local_conformance on Vercel to bypass
that requirement. Existing local-only material grants do not authorize cloud or
external-model use. No production PA flag or database was changed in this work.

The cloud Brain service itself was started and boot enablement verified in a
separate operator step. It remains paused with private networking while model
identity and transport are being connected. No host reboot or complete processing
loop is claimed by this checkpoint.
