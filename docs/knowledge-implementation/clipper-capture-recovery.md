# Generated clipper capture recovery

Chrome and Safari persist each new capture in extension `storage.local` before
sending the existing payload to `/api/knowledge-save`. The generator is
`scripts/export-domain-artifacts.mjs`; regenerate with `npm run build:contracts`.
Safari inlines the same contract and recovery code in its plain `popup.js` script.
No background sender, new bundle dependency, or capture protocol is introduced.

## User flow

- A new capture writes one `capture.pending.v1.<random 128-bit ID>` record. It contains
  the original payload, creation time, normalized destination, schema version,
  and SHA-256 credential fingerprint. The raw bearer token remains only in the
  existing settings, not in pending records.
- Opening the popup lists pending captures independently of active-tab access or
  page extraction. Opening, storage notifications, and saving settings never
  resend a capture. Each row has a manual retry button; saving the current page
  again creates a separate record, including for the same URL.
- Retry uses the stored payload, not the current page. It re-reads settings and
  requires the original destination and credential fingerprint. A mismatch
  disables retry and instructs the user to restore the original settings. Merely
  restoring settings does not send anything.
- A storage/quota failure before initial persistence is visible and prevents the
  network request. That capture is **not durable**; keep the popup open, resolve
  storage capacity, and capture again. Successful recovery removes only the
  acknowledged record and can release space.
- Removal requires an HTTP 2xx response and parsed JSON with `ok === true`, no
  reported error, and exactly `saved`, `queued`, or `duplicate` status. `queued`
  means accepted into the cloud queue, not local vault materialization. Network,
  HTTP, JSON, server, unknown-status, and storage-removal failures retain the
  record for manual recovery. Redirects fail instead of forwarding a capture.

Destination normalization uses URL parsing (including hostname case and default
ports) and removes trailing path slashes. Scheme, non-default port, and base path
remain significant. URL userinfo, query parameters, and fragments are rejected.
Only HTTPS destinations are accepted, except explicit loopback development hosts.
Fetch explicitly omits cookies, refuses redirects, and requires the response URL
to match the configured endpoint. Acknowledgements require JSON content type and
a streamed body no larger than 64 KiB.
The credential fingerprint hashes the trimmed token actually used in the bearer
header. Changing either binding never migrates pending records to a new account.

## Concurrency and acceptance boundary

Records are immutable and keys are never reused or updated by retry. There is no
shared pending array or read/modify/write queue. Separate popups and captures can
write independently. An acknowledgement removes only its original item, with an
additional snapshot check before deletion. Concurrent retries of the same item
may both reach the server; neither can delete a later capture's separate key.
Extension storage does not provide compare-and-swap: the guarantee relies on all
writers preserving immutable keys. Arbitrary external mutation of a key between
the defensive read and remove is not supported.

Closing a popup after the server accepts a capture but before local removal can
leave that capture pending. Reopening offers a **manual, at-least-once retry**.
This is not exactly-once delivery. The random local key is not a server operation
ID and is not added to the request. The server owns canonical identity, duplicate
handling, path policy, and materialization; these clippers do not dedupe locally.

The existing `/api/knowledge-save` route dispatches unversioned payloads through
its configured knowledge service. Its legacy save path checks existing URL /
external identity and applies server duplicate strategy. When legacy canonical
ingest is enabled, `saveLegacyCapture` creates a new receipt for each delivery
and delegates identity/strategy dedupe to the canonical database. Neither path
turns this local recovery key into an idempotency contract. Retrying after an
ambiguous acceptance can repeat server processing or other effects; suppression
depends on the server's active dedupe implementation, scope, and retained state.
The client only treats the three known acknowledgement statuses as success.

## Limitations

- Durability begins when extension storage confirms the write. Closing before
  that point, browser storage corruption/eviction, clearing extension data,
  uninstalling, or changing browser profiles can lose records. This is local
  recovery, not a backup or cross-device sync service.
- Captured article content is stored locally without additional encryption. The
  fingerprint is a credential-change guard, not encryption or verified server
  identity. Reassigning the same token on the server or changing the service
  behind the same URL cannot be detected by this client.
- Settings are checked before sending. An already-dispatched request cannot be
  recalled by subsequently changing settings. A revoked/rotated token blocks old
  captures until the original valid binding is restored; there is no automatic
  rebinding, expiry, eviction, export, or discard control.
- New records are limited to 2 MiB including metadata. A preflight 100-record
  limit is best effort under concurrent popups, not a transaction or disk quota.
  Writes are read back before sending; existing entries are never evicted.
- Storage quota is browser-dependent; no unlimited-storage permission is added.
  Large captures can fail persistence. A hung request remains visible as sending
  until the popup is closed; reopening makes it manually retryable again.
- Two popup contexts can manually retry the same item simultaneously. The local
  sending guard prevents duplicate clicks only within a single popup.

## Verification

`npm run test:clipper` and `npm run test:safari-clipper` run the generated popup
JavaScript and actual popup HTML in JSDOM with synthetic extension APIs and fetch.
Chrome uses its real generated payload builder; Safari executes its complete
plain-script bundle. Tests cover restart/no automatic sends, original payload
replay, extraction/tab failures, quota errors in callback and Promise APIs,
credential/destination changes, settings controls, strict acknowledgements,
concurrent records/retries, and lost acknowledgements/removal failures.
`npm run test:clipper-integrity` checks resource parity and script format;
`npm run check:contracts` checks generator/output consistency.
The Safari remote bundle (`apps/web/public/clipper-safari/`) shares the extension's
extraction and Markdown code (generated from one source by the same exporter);
`npm run test:clipper-bundle` loads it in JSDOM the way the Safari thin shell does,
and `apps/clipper-chrome/content-parity.test.mjs` checks the extension response shape
and Markdown parity with the bundle.

These tests require the repository's existing `jsdom` development dependency.
In the isolated recovery worktree, dependencies were read from the existing
sibling installation through `NODE_PATH`; no dependency files were changed.
The isolated builder could not launch Chromium. The parent subsequently passed
a Chromium smoke check of both generated popup formats with synthetic extension
storage/network boundaries: actual module/plain-script loading, closing/reopening,
explicit retry, and zero page errors. This is not an installed extension test.
Real Chrome extension and Safari/iOS device verification remains outstanding.
No deployment or signed Safari app build was performed.

## Accepted legacy constraints

The PA maintainer must keep credential-to-owner mapping stable until capture-v2
principal assertions replace this legacy path. Cookie omission prevents browser
sessions overriding bearer identity, but cannot detect server owner reassignment.
A URL-keyed duplicate acknowledgement can discard a changed recapture according
to existing server semantics; the client does not promise that recapture replaces
content. No full responses or article bodies are copied into audit logs.

Safari ID creation falls back to `crypto.getRandomValues` when `randomUUID` is
unavailable. Generator import bindings are checked before inlining. Any
platform-level redirect of the configured save endpoint now causes a preserved
pending save rather than silent forwarding; monitor that endpoint during domain
changes. Anonymous POST checks on apex and www returned 401 without redirects
on 2026-09-21; this does not validate authenticated ingestion.
