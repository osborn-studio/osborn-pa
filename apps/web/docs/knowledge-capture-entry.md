# Capture entry contract (R13)

`/api/knowledge-save` dispatches `X-PA-Capture-Protocol: capture-v2` before legacy
SDK normalization. Ordinary requests without that header retain the existing
bearer gate, service path and `saved` / `queued` / `duplicate` behavior. Supplying
any `capture` property without the protocol returns `CAPTURE_PROTOCOL_REQUIRED`
after legacy authentication. Unsupported supplied protocols never downgrade.

## Dark rollout and authentication

V2 defaults **OFF**. `KNOWLEDGE_CAPTURE_V2=owner` gates the authenticated
`OWNER_USER_ID`; `allowlist` uses comma-separated UUIDs in
`KNOWLEDGE_CAPTURE_ALLOWLIST`. These are independent of reader flags. `on` is
accepted only in development/test and refused in production (also when
`VERCEL_ENV=production`). A disabled shell does not resolve auth or acquire a DB
client; identity denial never acquires the capture DB client.

**Production enabling remains prohibited until writer coordination, legacy
producer coverage, and the required existing migrations are completed and
validated separately. These flags are preparation, not cutover authorization.**
This ticket adds no migration, production activation, deploy or claim that all
45 packages have migrated.

The production handler calls `resolveAuthorizedUser` with session verification
always enabled, inbox/cron disabled and no owner fallback. A private integration
bearer may resolve to the configured owner. Blank integration credentials or
ones matching either `INBOX_TOKEN` or `NEXT_PUBLIC_INBOX_TOKEN` (after trimming)
are explicitly passed as **null**, preventing environment-default fallback.
Public capture tokens remain usable only as legacy credentials. A verified
session is independently authorized even if an irrelevant bearer is present.
`user_id`, channel and provenance in the body cannot select an identity.

Session POSTs require `Origin` exactly equal to the request URL's origin and
explicit `capture.intent=manual`. Trusted import and discovery-adoption adapters
are future work. Integration POSTs accept contract intent values but their
server provenance is always `legacy_unknown`: they cannot attest manual
collection or adoption. A future device-token adapter should verify a scoped,
revocable device credential and bind its principal and allowed provenance
server-side; this route does not implement that adapter.

## Executable use

For a local development deployment with the separately provisioned schema,
first GET metadata with protocol and session/private bearer authentication:

```js
const endpoint = '/api/knowledge-save';
const metadata = await fetch(endpoint, {
  headers: { 'X-PA-Capture-Protocol': 'capture-v2' }, credentials: 'same-origin',
});
if (!metadata.ok) throw new Error('Capture metadata unavailable');
const principal = metadata.headers.get('X-PA-Principal');
const { capture_epoch } = await metadata.json();
// Create once and persist this envelope alongside its principal before sending.
const envelope = {
  type: 'url', content: 'https://example.com/article', channel: 'manual',
  capture: {
    contract_version: 2, client_event_uuid: crypto.randomUUID(), capture_epoch,
    captured_at: new Date().toISOString(), capture_timezone: 'UTC', intent: 'manual',
    processing_mode: 'async',
    supplied_body: { format: 'text', text: 'Captured selection', coverage: 'selection' },
  },
};
const frozenBody = JSON.stringify(envelope);
const result = await fetch(endpoint, {
  method: 'POST', credentials: 'same-origin',
  headers: { 'Content-Type': 'application/json',
    'X-PA-Capture-Protocol': 'capture-v2', 'X-PA-Expected-Principal': principal },
  body: frozenBody, // Browser supplies the same-origin Origin header.
});
```

Private server integrations additionally supply their private bearer. GET
returns `protocol`, `contract_version`, `capture_epoch`, `max_capture_bytes`,
`expected_principal_required`, `accepted_intents` and `origin_kind`. A missing
account returns schema default epoch **1** without inserting an account; invalid
DB metadata fails closed. GET never writes. Success responses include
`X-PA-Principal`; all private statuses/errors use `Cache-Control: private, no-store`.

POST requires a UUID `X-PA-Expected-Principal` matching the verified identity;
it is a consistency check, not authentication. On retries reuse the frozen
principal, event UUID, epoch, timestamp and entire body. Do not generate a new
retry UUID, change the timestamp, substitute the current account or automatically
rebase to a newly fetched epoch. Principal/epoch conflicts require explicit
reconciliation.

## Responses and trust

POST returns the original `persistCapture()` / `knowledge_capture` receipt
unchanged, with `capture`, `canonical`, `materialization` and `processing` fields.
V2 reports durable `queued` / `duplicate`, including the actual queue and sync
states; receipt acceptance does not assert a local vault write. It never also
calls legacy save. Streaming JSON is limited to `MAX_CAPTURE_BYTES` (2 MiB),
regardless of Content-Length. The endpoint performs no extraction, fetch or
scoring. Supplied `full_page` remains an unverified claim; pending content never
becomes trusted complete or automatically scored here.

Errors have `{ok:false,status,code}` and, for known receipt conflicts, a validated
`receipt_id` when supplied by the RPC. No request body, credential or native
error is logged or returned on the v2 path.

| HTTP | Codes |
| --- | --- |
| 400 | `CAPTURE_PROTOCOL_REQUIRED`, `UNSUPPORTED_CAPTURE_PROTOCOL`, `EXPECTED_PRINCIPAL_REQUIRED` (missing/invalid), `INVALID_JSON`, `INVALID_CAPTURE` |
| 401 | `UNAUTHORIZED` |
| 403 | `CAPTURE_FORBIDDEN`, `ORIGIN_REJECTED`, `CAPTURE_INTENT_FORBIDDEN` |
| 409 | `PRINCIPAL_MISMATCH`, `IDEMPOTENCY_CONFLICT`, `CAPTURE_EPOCH_CHANGED`, `LEGACY_CAPTURE_DISABLED`, `LEGACY_IDENTITY_BACKFILL_REQUIRED`, `LEGACY_PROJECTION_BACKFILL_REQUIRED`, `IDENTITY_REVIEW_REQUIRED`, `ITEM_REMOVED` |
| 413 | `CAPTURE_TOO_LARGE` |
| 503 | `CAPTURE_DISABLED`, `CAPTURE_UNAVAILABLE` |

Preflight advertises GET/POST/OPTIONS, protocol and expected-principal headers,
and exposes `X-PA-Principal`. Existing wildcard legacy CORS is retained without
`Access-Control-Allow-Credentials`; cross-origin cookie authorization is not
advertised. Same-origin sessions do not need wildcard credential CORS.

## Remaining writer gaps and local verification

Legacy SDK producers (clippers, bots, manual callers and `import-ima-note.mjs`)
still lack the frozen v2 envelope/principal contract. Legacy save still writes
compatibility tables outside the capture RPC. Old table writers
are closed out for the legacy write fence in
`docs/superpowers/specs/2026-10-07-legacy-fence-writers-design.md` (actionize via
`knowledge_lifecycle_convert`, vault reverse flow and two scripts retired).
Pending-body extraction/materialization and dedicated trusted import/adoption
adapters also remain separate work. GUI/calendar/9boards behavior is untouched.

```sh
node node_modules/vitest/vitest.mjs run --root apps/web --configLoader native --no-cache \
  __tests__/knowledge-capture-entry.test.js __tests__/knowledge-capture-contract.test.js \
  __tests__/knowledge-capture-store.test.js __tests__/knowledge-save.test.js \
  __tests__/knowledge-save.service.test.js __tests__/integration-auth.test.js \
  __tests__/multi-tenant-auth.test.js
# Against a disposable PG17 server only, no application credentials:
PGUSER=postgres node apps/web/scripts/test-knowledge-capture-entry-http.mjs
```

The harness rejects nonlocal PGHOST/PGPORT and arguments, pins PostgreSQL to
`127.0.0.1:55439`, creates/drops its own UTF8/template0 database, uses the existing
fixture/migrations, and binds its HTTP server to an ephemeral loopback port.
It executes actual HTTP → new handler → `persistCapture()` → real service-role
RPC through local `psql`, with an **explicitly synthetic identity resolver**.
It asserts replay, content/epoch conflicts, per-user isolation, metadata reads,
no full-page auto-trust/scoring, integration provenance and denial/failure side
effects. It does not prove real Supabase sessions or production acceptance. CI
runs it once per existing Node matrix entry immediately after the capture DB gate.

Observed before-fix evidence at base `bde1a4d`: the new test “rejects a capture
contract without protocol instead of stripping it into legacy save” failed
`expected 200 to be 400` (three legacy cases passed). After integration, all
183 focused tests passed locally. The HTTP harness passed syntax checking but
could not start its DB fixture in the task sandbox: `psql: connection to server
at "127.0.0.1", port 55439 failed: Operation not permitted`. Parent must run the
unaltered harness; this is not a PostgreSQL/HTTP acceptance result.
