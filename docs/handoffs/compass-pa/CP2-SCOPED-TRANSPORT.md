# CP2 scoped materialization transport

Status: implementation candidate, default-off; synthetic tests only. No private
notes, new OS accounts, credentials or deployment flags were provisioned.

## Contract

POST `/api/knowledge-materialization`, JSON `{version:1,operation,params}`.
Only `list`, `snapshot`, `ack` enter the database device-grant wrapper and then
the existing materialization RPCs. Exact fields,
UUID/hash types, list page limit 1–25, 32 KiB body and five-second body deadline
are enforced. The production route bounds database fetch to eight seconds.
Owner, epoch and device are server-configured; request scope must match and is
reconstructed, never forwarded as authority. Requests with Origin are rejected;
sessions, INBOX_TOKEN and CRON_SECRET do not authenticate this endpoint.
Responses are no-store, with a 4 MiB serialized JSON budget. A snapshot exceeding
that budget stops the client without advancing its cursor; large escaping-heavy
notes need operator handling. Unknown database errors do not disclose raw details.

Server configuration (all required):
- `PA_MATERIALIZER_ENABLED=owner`, existing `OWNER_USER_ID`.
- `PA_MATERIALIZER_DEVICE_ID` (lowercase UUID), `PA_MATERIALIZER_EPOCH` (integer).
- `PA_MATERIALIZER_TOKEN_SHA256`: lowercase SHA256 of a fresh random token
  generated from at least 32 cryptographic random bytes, base64url encoded.
- `PA_MATERIALIZER_NOT_BEFORE`, `PA_MATERIALIZER_EXPIRES_AT`: Unix seconds;
  grant lifetime at most 24 hours. The bearer must contain 43–128 base64url chars.

No provisioning command is automatically run. Distribute the token privately,
not via shell arguments, Git, browser storage or an LLM. Keep the service-role
key on PA Cloud. The digest does not provide scope by itself; the route and transactional database grant both enforce scope; the database
row is authoritative. The token permits access to that
owner's eligible canonical snapshots, not a single-document grant.

Client configuration:
- existing `KNOWLEDGE_MATERIALIZER_V2=on`, VAULT, USER_ID, DEVICE_ID, EPOCH.
- `PA_MATERIALIZER_ORIGIN`: exact HTTPS origin without credentials/path/query.
- `PA_MATERIALIZER_TOKEN`: local bearer in a protected environment/secret file.
- `KNOWLEDGE_MATERIALIZER_TRANSPORT=scoped` (new default).

The existing direct Supabase client is available only with explicit
`KNOWLEDGE_MATERIALIZER_TRANSPORT=service-role`; there is no automatic fallback.
It remains an operator compatibility tool with broad database privilege, not a
least-privilege installation. A previous local binding stores the Supabase
origin; the scoped transport binds the PA origin. Switching an already bound
root therefore fails VAULT_BINDING_CONFLICT. Do not edit the binding or clear
that root automatically: use the separately approved empty exclusive root.

## Database enrollment and revocation

Apply `20260924230000_materializer_device_grants.sql` through the normal reviewed
backup/migration process before enabling the route. It adds a private RLS table
and one service-role-only SECURITY DEFINER wrapper. An absent migration fails
closed. No role can access the table via the public API, including service_role.
Only a privileged database operator can insert an enrollment with token hash,
owner, device, epoch and a window of at most 24 hours. Environment configuration
and the database enrollment must both agree; neither alone enables access.

For a reviewed enrollment, use a parameterized SQL INSERT into
`pa_materializer_private.device_grant`. For revocation, a database operator runs
`UPDATE pa_materializer_private.device_grant SET revoked_at=clock_timestamp()
WHERE token_hash = :reviewed_token_hash` with a bound parameter and commits.
Do not clear revoked_at or reuse a revoked token. Verify the next request is
rejected. The wrapper locks the grant FOR SHARE throughout the existing RPC;
revocation waits for prior calls, and calls waiting behind revocation observe
the committed revoked state. An already started transaction is not cancelled.
A two-second lock timeout bounds contention (not total query execution).

## Revocation and limits

Expiry is checked before body reading and again immediately before database
access, then the database checks the live grant in the same transaction as the
operation. The existing capture epoch is still checked by each underlying RPC.
DB revocation applies to every deployment using this scoped wrapper, even if
its environment is old. Environment rotation/off is only an additional gate;
old deployments and in-flight work still need retirement/drain during rollout.
Do not advance a data epoch casually just to revoke a device.

A restored database can contain old grant rows. Restore acceptance must revoke
all restored device grants before reopening access, issue fresh tokens, and
verify previous tokens fail. This patch is not an independent revocation ledger
and does not eliminate that restore gate. Direct service-role installations
remain outside the device-grant boundary and must be retired separately.

ACK records the device's claim after snapshot validation; a compromised device
can lie about local disk persistence. HTTPS and bearer scoping are not remote
filesystem attestation. Shared-host/root privilege and theft of the bearer are
outside this API's protections. This change does not implement independent-ledger
recovery or account-wide erasure, and it does not activate CP2.

## Acceptance

- Route tests: fixed owner/device/epoch, expiry, denied browser/shared-token-style
  calls, exact input, byte limit, duplicate JSON keys, safe error handling.
- Python tests: scoped envelope, no apikey header, no direct-key fallback,
  redirect rejection, existing no-overwrite/ACK/recovery tests.
- Actual local HTTPS with a temporary trusted synthetic CA exercises the Python
  client against the real handler for all three operations plus cross-owner
  denial. That HTTPS fixture stubs database responses. A separate real PostgreSQL test
  invokes the actual migration wrapper and underlying materialization SQL.
- Before personal installation: dedicated OS identity, approved exclusive root,
  legacy permission/credential retirement, drain, root recovery and operator
  secret custody remain required. Sidebar remains off.

## Local verification before review disposition

- Final Web suite: 5,189 passed; focused HTTP/HTTPS suite: 38 passed.
- Python materializer: 28 passed.
- Workspace checks and production build passed.
- npm production dependency audit: zero reported vulnerabilities.
- All verification uses code/synthetic data; no production activation claimed.

Real PostgreSQL tests apply the migration twice and exercise real list/snapshot/
ACK, foreign owner/device/epoch denial, expiry, public/service-role table ACLs,
and concurrent revoke-versus-call locking. An already built local Next server
also verified disabled POST=503 and GET=405; no production configuration changed.

## CI infrastructure blocker

PR67's GitHub jobs failed before executing any steps. The check annotation says
recent account payments failed or the spending limit must be increased. This is
not a test verdict. Local verification remains as recorded, but remote CI is not
passed. Keep the candidate unmerged/unreleased until Actions is restored and the
required checks actually run. No billing or spending settings were changed.

## External audit disposition

[Round 1](CP2-SCOPED-OPUS-ROUND1.md) requested changes. Verified findings fixed:
transport error cursor handling, non-string operation confusion, DB-independent
revocation, UUID validator parity, serialized response budget and timeout headroom.
The duplicate-key fixture now uses an otherwise valid complete envelope.
[Round 2](CP2-SCOPED-OPUS-ROUND2.md) found no merge blockers for a default-off
candidate. This is static code review, not production or personal-data acceptance.
The final full suite was rerun after the reviewed changes: 5,189 passed.

Remaining reviewed limits are explicit: database operators must not re-enable
revoked rows (no monotonicity trigger); old direct-service-role consumers remain
outside the grant boundary; large escaped snapshots stop the scan; a source
revision changing after local write can require manual conflict recovery. On a
response-size stop, pause the job and retain its cursor; do not truncate the note,
skip the item, edit the binding, or silently fall back to an admin credential.
A reviewed larger-object/chunked transport is required if such a document must
be materialized through this endpoint. That capability is not claimed here.

The inspected workflows run local synthetic PostgreSQL fixtures, not production
migration commands. No external Supabase/GitHub integration auto-apply policy has
been independently verified; confirm that policy before merging/deploying this
migration. This task has not applied it to production. Deployment smoke checks and
restore-time grant revocation remain prerequisites to activation.
