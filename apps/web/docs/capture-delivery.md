# Resumable canonical capture delivery

This increment delivers **already prepared capture-v2 import requests** to the
existing `/api/knowledge-save` endpoint. It adds no database writer, migration,
authentication scheme, source scraper or scheduling service. It is off by default.
The IMA shadow report is not a delivery manifest and cannot be passed to this CLI.

## Guarantee and limits

- Freeze endpoint, principal, epoch, source references, event UUIDs, timestamps and
  complete request bytes before attempting HTTP. The library does not generate IDs.
- Check protocol metadata, expected principal and epoch before each bounded batch.
  Never rebase an epoch, change principal, downgrade to legacy ingest or follow a
  redirect with the private bearer credential.
- Post at most five unacknowledged entries per invocation. An uncertain response
  stops the batch; re-run the **same manifest** and recover the server's receipt.
- Responses larger than 64 KiB or malformed receipts remain uncertain. Never
  treat a rejected/unparseable response as evidence that the server rolled back.
- Persist each validated receipt before attempting the next item. Filesystem or
  checkpoint errors stop execution. No cursor advances across unresolved entries.
- `accepted` is cumulative capture receipts for this manifest, **not** completed
  extraction, trusted original content, scoring, Obsidian sync, or current access.
  Locally stored receipts are historical; an all-accepted manifest performs no HTTP.
  A pending short-link identity can have an accepted receipt while resolution is
  still queued; it is not evidence that the original article has been fetched.

Canonical transaction idempotency supplies at-least-once safety. This is not an
exactly-once scheduler. If two instances race on the same manifest, a last-writer
checkpoint can lose local progress; replaying the same event IDs recovers it. No
new event is generated to escape an error. Distinct manifests must not represent
the same logical source event with fresh IDs; a future source scheduler must own
that durable event assignment and source revision reconciliation.

A definite per-entry conflict stops the current batch. To process independent
entries, an operator may retain the original manifest and record the held source
in a review queue, then prepare a separate subset manifest preserving **every
remaining event UUID, timestamp, epoch and request**. Start its own checkpoint;
already accepted events replay safely. Do not silently drop the held source or
change its identity to force it through. This CLI does not automate quarantine.

## Input contract

The input JSON object contains `endpoint`, `principal`, `capture_epoch`, and
`entries`. Each entry is `{source_id, request}` with a **complete, existing
capture-v2 request**, including `capture.client_event_uuid`, `captured_at`,
`capture_epoch`, `intent: "import"` and asynchronous processing. All entries use the
same epoch; source references and event IDs are unique within a manifest. Bodies
are byte-preserved, validated with the canonical parser, and retain their declared
coverage. A client's full-page claim still does not establish trusted extraction.

Only the current capture-v2 fields are accepted. Unknown fields, such as a legacy
`external` object or title hint, are rejected instead of silently discarded. The
source reference is retained **locally**; this increment does not add an IMA source
alias/title contract to the server. Source preparation/provenance remains a
separate prerequisite for the full IMA automation rollout. Bodies larger than the
server capture limit are rejected. Manifests cap at 100 entries / 8 MiB of entries.

The endpoint must be an explicit HTTPS `/api/knowledge-save` URL without embedded
credentials, query or fragment. Configure only the intended trusted PA endpoint.
The manifest digest detects accidental drift; it is not a signature or permission
grant. The private local host and files are trusted. Do not use browser-provided
files/checkpoints as proof that a record was delivered.

## Operator workflow

Use an existing, dedicated private directory (mode 0700), outside Git. Input,
manifest and state files must have mode 0600. Directory symlinks and final input
file symlinks are refused. On macOS use the real path, not an alias under `/var`.
The CLI writes no credentials to disk. `prepare` is offline:

```sh
node apps/web/scripts/capture-delivery-cli.mjs prepare input.json frozen-manifest.json
```

Prepare uses exclusive creation and refuses to replace a manifest. Preserve it
across crashes and errors. Inspect any incomplete file from a failed preparation;
do not assume that a file's existence proves it is valid JSON or a complete plan.

After the production admission prerequisites are satisfied, configure the trusted
worker's environment (do not put bearer credentials in arguments or logs):

- `KNOWLEDGE_CAPTURE_DELIVERY=apply`
- `KNOWLEDGE_DELIVERY_ENDPOINT`: exact endpoint already frozen in the manifest
- `KNOWLEDGE_DELIVERY_PRINCIPAL`: exact owner UUID already frozen in the manifest
- `INTEGRATION_TOKEN`: private capture credential, never the public inbox token

```sh
node apps/web/scripts/capture-delivery-cli.mjs apply frozen-manifest.json /absolute/private/state
```

State filenames include the manifest digest, separating projects/accounts/batches.
Checkpoint publication uses a unique private temporary file, file fsync, atomic
rename and parent-directory fsync. Crash-left temporary files are ignored; no
prefix cleanup deletes unknown files. An unreadable/malformed checkpoint fails
closed. Failed checkpoints never cause the next source event to be sent.
Use a trusted local filesystem supporting these primitives; remote/cloud-synced
filesystem behavior is not certified by this increment.

Exit 0: this manifest's capture receipts are locally present. Exit 2: held,
uncertain, rejected, or more entries remain. Exit 1: configuration, input, storage
or checkpoint failure. Stdout contains bounded counts/status only; it excludes
article bodies, source references, server error text and credentials. No automatic
loop retries are installed, and there is no retry-delay/alert scheduler here yet.

## Validation and rollout

`node --test apps/web/scripts/test-capture-delivery.mjs` exercises strict binding,
redirection refusal configuration, lost responses, malformed/cross-principal ACKs,
checkpoint failure, bounded batches, receipt reuse rejection, and disk restart.

`node apps/web/scripts/test-knowledge-capture-entry-http.mjs` uses the real handler,
store, PostgreSQL transaction and loopback HTTP. It drops a response **after** the
database commits, then verifies replay creates no extra revisions, jobs, receipts
or manual collection activity. Authentication is a synthetic fixture, not a real
production login test.

Before enabling a daily source job, finish producer/source metadata and alias
contracts, live owner admission, extraction/score reconciliation, materializer
cutover and independent failure monitoring. Existing retired writers remain
retired. Keep the production capture flag off until the whole selected path is
accepted. Stop this delivery worker by clearing its apply flag; preserve manifests
and receipts for later replay. No destructive rollback is needed.


## Event-bound receipts and upgrade recovery

The canonical RPC guarantees one receipt per `(user_id, client_event_uuid)`: identical
requests replay that receipt, while changed hashes conflict. After durable RPC
success, the server adapter adds the normalized `capture.client_event_uuid` to the
HTTP response (UUID normalized to lowercase), including replays of receipts stored before this field existed.
This is additive response metadata; it does not rewrite stored receipts or require
a migration. Deploy the server adapter before activating the updated delivery CLI.

The CLI checks exact event equality before checkpointing and persists that event
UUID beside the receipt ID. It also checks the stored UUID against the checkpoint
map key before trusting a prior acknowledgement. Missing/mismatched stored UUIDs
fail closed with `INVALID_DELIVERY`. For an old checkpoint, stop all runners for
that manifest, archive its checkpoint securely, and replay the **unchanged original
manifest** into a fresh private state directory. Never mint new events or rebase
an epoch to recover. The server must still accept the original epoch; otherwise
hold for review. Archiving is an operator action, not automatic deletion.

Stop codes now distinguish malformed 200 receipt shapes (`RECEIPT_UNRECOGNIZED`),
missing/mismatched event echoes (`RECEIPT_EVENT_MISMATCH`), reused receipt IDs across
events (`RECEIPT_REUSED`), and a 200 response with an account mismatch (`RECEIPT_PRINCIPAL_MISMATCH`). These require
inspection, not an unbounded retry loop. **All of these receipt errors may occur
after a server commit. Preserve the original event UUID and request bytes; never
rebuild the batch with new event IDs.** The separate `PRINCIPAL_MISMATCH` code
remains the metadata preflight or an explicit server rejection. Transport failure or a non-200 response
without a recognized rejection remains `DELIVERY_UNCERTAIN`: the server may have
committed, so retries must retain the original event and bytes.

Tests exercise rejected endpoint URLs directly and real loopback HTTP 302 responses
on both metadata and POST. The redirect target receives no requests. This proves
fetch redirect behavior, not production TLS or owner authentication acceptance.
