# Trust-boundary gate (P0-g)

Second-user design §3.6 / invariant I5: the four-layer trust-boundary suite is a CI gate. This page
says how to run it, how to read `baseline.json`, and the rule that governs the invitation.

## What it proves

Two synthetic users on a disposable local PostgreSQL built from the real migration chain: **A** (the
owner, `profiles.role='admin'`, every feature grant, every spend limit) and **B** (a second user with
the same grants). A's rows carry markers (titles, URLs, body text, e-mail, token hash, channel id,
canonical id) that must never reach B. Every case snapshots A's rows (count + content hash of every
owned table, public and private schemas) so any mutation is caught whatever the response said.

| Layer | What is driven | Case ids |
|---|---|---|
| `http` | every `app/api/**/route.js` method through its real handler (real supabase-js against the real PostgREST binary on the local database; the session comes from the harness) with A's identifiers under four principals: `:B` session, `:B+inbox` session + public inbox bearer (what the shipped web client sends), `:inbox` public bearer alone, `:anon`; plus `:control` with B's own identifiers where `http-cases.mjs` defines one | `http:/api/<route>:<METHOD>:<variant>` |
| `table` | B's `authenticated` role (`request.jwt.claims` set the way PostgREST sets it) selecting, re-owning, deleting A's row by primary key in every owned table, forging a row owned by A, writing service-only tables (`api_tokens`, `channel_identities`, `feature_grant`, `user_spend_*`, ...), escalating its own profile | `table:<schema.table>:<select|update|delete|insert_as_A|insert_own>`, `table:public.profiles:escalate` |
| `rpc` | every function in `public` and the private schemas, regardless of `SECURITY DEFINER`: EXECUTE privilege of `authenticated`/`anon` against the registry audience (`rpc:grant:`), then as `service_role` with the user parameter = B and every other id = A's object (`:probe`), and with B's own ids where the registry defines a control (`:control`); the §3.1 cross-user grain scenario (`rpc:cross-user-grain`) | `rpc:grant:<signature>`, `rpc:<signature>:probe`, `rpc:<signature>:control` |
| `browser` | real `TideCalendar`, real localStorage/Dexie caches, real `@supabase/ssr` browser client against a synthetic GoTrue, one Chromium context: A signs in and loads goals, signs out, B signs in offline then online | `browser:storage:namespaced-by-user`, `browser:logout:caches-cleared`, `browser:switch-offline:no-A-rendered`, `browser:switch-online:no-A-rendered` |

Outbound traffic is fenced: `fetch`, `http.request`, `https.request` to any non-loopback host and
every `@notionhq/client` call are refused and recorded; a B request that attempts one is a failure
(`external`). No application credentials, environment files or remote hosts are involved.

## Running it

```sh
# PostgreSQL 17 + pgvector on 127.0.0.1:55439 (pg_isready), PostgREST on PATH (brew install postgrest) or POSTGREST_BIN=...
node apps/web/scripts/test-trust-boundary.mjs                       # all four layers, compare with baseline.json
node apps/web/scripts/test-trust-boundary.mjs --layer http,rpc      # a subset (the baseline is compared for those layers only)
node apps/web/scripts/test-trust-boundary.mjs --only knowledge-list --verbose   # one route / table / function, print every case
node apps/web/scripts/test-trust-boundary.mjs --update-baseline     # rewrite baseline.json from the computed outcomes (refused in CI)
```

Runtime is about 40–60 s locally. CI (`knowledge-reader.yml`, right after "Brain machine health
(stall alert) PostgreSQL contract") runs `http,table,rpc` on both Node versions and adds `browser` on
Node 24; PostgREST v13.0.4 is installed from the pinned release checksum.

## Reading the baseline

`apps/web/scripts/trust-boundary/baseline.json` has one entry per case id:

| status | meaning | gate rule |
|---|---|---|
| `pass` | the boundary holds today (`refused`, `empty`, `control_ok`) | computed outcome must stay good, otherwise **regressed** → CI fails |
| `expected_fail` + `package` | the boundary is known to be open today; the named P0 package closes it | computed outcome must still be bad (`leak`, `mutated`, `external`, `exposed`, `control_failed`); when it becomes good CI fails with **improved** so the fixing PR runs `--update-baseline` and records the progress |
| `skip` + `reason` | not evaluable yet (no fixture row, generic arguments rejected before authorization, optional transport not configured, ...) | computed outcome must stay inconclusive; a conclusive result fails with **skip_resolved** |

Any case without an entry fails with **unbaselined** (a new route, table or function must be
recorded before it merges); any entry without a case fails with **stale**. `--update-baseline` keeps
the reviewed `package`/`reason`/`note` of existing entries and gives newly failing cases the package
`UNPLANNED`, which a human must replace. Routes and functions are enumerated from the file system and
`pg_proc`, never from a list in the test, so nothing can be forgotten silently.

`rpc-registry.json` is the reviewed inventory of functions: `audience` (`service` — only
`service_role` may execute; `authenticated` — callable by signed-in users by design, e.g.
`issue_api_token`; `internal` — trigger or private-schema helper), a `reviewed` note for every
function without a user parameter, and optional `probe_args` / `control` / `control_expect`. An
unregistered or stale entry fails the suite before any case runs.

## Outcome vocabulary

`refused` (4xx other than 400, SQL error, privilege denied, `ok:false`), `empty` (success without any
A marker), `control_ok`, `leak` (A marker in a response or result), `mutated` (A's rows changed),
`external` (outbound attempt under B's request), `exposed` (a service-only function/table is reachable
by `authenticated`, or B escalated its profile), `control_failed` (B cannot use its own data),
`error` (5xx, thrown, timed out, 400 — the request never reached the authorization logic), `skipped`.

## The invitation rule

The invitation (P1) requires **zero `expected_fail` entries in `baseline.json`** across all four
layers, with the suite green in CI. `skip` entries are allowed only with a reason that names what
is missing (a fixture, a transport) rather than an isolation gap. The P0-b2 and P0-f packages are
gated on this file: they must turn their `expected_fail` entries into `pass` with `--update-baseline`
and may not weaken a `pass`.

## Current state

The committed baseline reflects the repository at the time of P0-g. Per-layer counts are in the P0-g
pull request; the `expected_fail` groups are:

- **P0-b2** — routes that still require the owner (`privilegedAuth`, `OWNER_USER_ID` comparisons, `resolveUserIdOrOwner`), so B cannot use its own data (`:control` cases), and functions whose positive control is blocked by the same owner-only policies.
- **P0-f** — browser caches are not namespaced by user and are not cleared on sign-out.

`UNPLANNED` would mark a live leak no P0 package anticipated; none is recorded.
