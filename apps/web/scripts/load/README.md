# Agent gateway load tests (k6)

Implements agent gateway spec §8.5 step 1, the **G-c acceptance gate** (`docs/superpowers/specs/2026-10-23-pa-agent-gateway-mcp-design.md`).
Two scripts, both against `POST /api/mcp` (`tools/call`) on **staging** (its own Supabase project + a Vercel preview). **Never run them against production.**

| Script | Purpose |
|---|---|
| `agent-gateway.k6.js` | Saturation staircase (the gate). In-quota rates, success-throughput and success-latency metrics, `RATE_LIMITED` counted apart. |
| `agent-gateway-quota.k6.js` | Quota test with the production constants: proves `RATE_LIMITED` appears exactly where spec §4.3 says. |

Run `node apps/web/scripts/profile-agent-gateway.mjs` from the repository root with the disposable PostgreSQL 17 + PostgREST test fixture to trace the Supabase request sequence without cloud credentials. Use `--standalone` for the original separate quota and business calls. The trace reports foreground operations and the deferred audit separately.

The MCP route uses Tokyo (`hnd1`). Verify the function region and the synthetic token's database against the isolated Preview before running k6. The normal project Preview environment may point to production.

## Reproducing the pooled MCP path

Apply the migrations in order. `20261214170000_agent_metered_call.sql` combines quota and business operations. `20261215033000_gateway_timezone_checks.sql` avoids enumerating all timezone names for the gateway defaults. `20261215033500_agent_pool_meter.sql` adds a private bridge to the same ownership and deletion checks. The migrations create no login. Without `PA_MCP_POOL_URL`, MCP uses PostgREST.

On a fresh, isolated staging database, use a trusted psql session as the migration owner. Stop if the role already exists and inspect its grants. Supply a fresh random password interactively from a secret manager.

```sql
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE pa_mcp NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE pa_mcp SET statement_timeout = '2500ms';
GRANT USAGE ON SCHEMA public, agent_gateway_private TO pa_mcp;
GRANT EXECUTE ON FUNCTION
  public.resolve_api_token(text),
  public.has_feature(uuid,text),
  public.agent_capture(uuid,uuid,text,text,jsonb,jsonb),
  public.agent_call_observe(uuid,uuid,text,boolean,text,integer),
  agent_gateway_private.pool_meter(uuid,uuid,text,jsonb,timestamptz,integer,integer)
TO pa_mcp;
\password pa_mcp
ALTER ROLE pa_mcp LOGIN;
COMMIT;
```

Keep the normal service client configured for the standalone `whoami` quota and label service. Set both additional variables only on the test deployment. Use the project's shared transaction pooler hostname and its [verified CA certificate](https://supabase.com/docs/guides/platform/ssl-enforcement).

- `PA_MCP_POOL_URL` takes the form `postgresql://pa_mcp.<project-ref>:<percent-encoded-password>@<shared-host>.pooler.supabase.com:6543/postgres`. The project ref must match `SUPABASE_URL`. Do not append driver parameters.
- `PA_MCP_POOL_CA` contains the PEM certificate with real newlines or escaped `\n`. The client verifies the certificate chain and hostname. Never use a database owner login.

Check `current_user`, `SHOW statement_timeout` and a denied direct table read through the transaction pool. Verify a synthetic `pa.whoami` response and successful tool calls. Each function instance opens at most two pooled clients. Acquisition times out after 1.8 s and queries after 3 s. Authentication failures due to unavailable infrastructure return HTTP 503. After dispatch, tool failures follow the MCP error envelope. A connection failure can hide a committed write. Retry only with the original key and payload.

To roll back the transport, remove the pool variables and redeploy, drain the previous instances, disable the dedicated login and revoke its grants. To roll back the PR, restore the previous application and apply the matching files in `supabase/rollbacks` in reverse order, starting with the pool bridge. Delete the disposable branch and protected deployments after reconciliation.

## What the staircase does

An **open model** (`ramping-arrival-rate`): a slow server cannot slow the offered load down, and dropped iterations are visible.

| Scenario | Per user | Mix | Quota headroom |
|---|---|---|---|
| `reads` | 1.0 call/s | `pa.goals.list : pa.schedule.list : pa.priorities.today : pa.knowledge.search` = 4:2:2:2 | 60/min < 120/min (search: 0.2/s, far below 2000/day for a run of this length) |
| `writes` | 0.4 call/s | `pa.goals.create`, `pa.schedule.place`, `pa.knowledge.save` rotating, a unique `idempotency_key` per call | 24/min < 30/min |
| `storm` | 20 concurrent calls, once a minute, per storm user | one `pa.goals.create` with ONE `idempotency_key` | 20 < 30; asserts exactly one goal results |

Levels: `N` synthetic users per level, `LEVELS` default `10,20,40,80,160,200,320,640` (doubling; 200 is the judged level; extend the list, e.g. `,1280,2560`, until saturation), `LEVEL_SECONDS=180` per level. The first `RAMP_SECONDS=10` of a level are a ramp (tag `n=ramp`); only the steady state (tag `n=<N>`) is judged. Each iteration picks user `iteration mod N`, so every user sees the same steady rate and stays inside the quota.

Every user owns its own data: each goal text contains `k6u-<RUN_ID>-<user index>`; a `pa.goals.list` response naming another user's index increments `agent_isolation_violations`.

### Pass criteria (spec §8.5), judged at N = 200 steady state

| Criterion | Where it is enforced |
|---|---|
| Successful calls >= 99.5% of the offered calls | threshold `agent_ok{n:200}` (`count >= 0.995 * offered`) |
| Failures other than `RATE_LIMITED` < 0.5% | threshold `agent_failed{n:200}` |
| `RATE_LIMITED` == 0 (every scenario is inside the quotas) | threshold `agent_rate_limited{n:200}` |
| Successful read p95 < 800 ms, successful write p95 < 1500 ms | thresholds `agent_ok_latency{n:200,op:read}` / `{n:200,op:write}` |
| No cross-user data | `agent_isolation_violations == 0` |
| No duplicate goal IDs | `agent_idempotency_violations == 0` |
| Every storm confirmed | `agent_storm_unresolved == 0` |
| Generator sustained the planned rate | `dropped_iterations == 0` |
| N_sat and the first saturating component recorded | by hand, step 5 below (the script cannot see Supabase or Vercel) |

Latency is recorded for **successful** calls only (`agent_ok_latency`); errors and `RATE_LIMITED` never improve or worsen it. `dropped_iterations` > 0 means the load generator (or `maxVUs`) could not offer the rate: fix that before reading the result. A level's success ratio is also tabulated for every level in the summary.

The stage clock starts when the scenario starts, excluding setup. Each storm VU owns a distinct token. If no goal ID comes back after a pending or ambiguous transport failure, retry the exact same key and payload up to five times, keeping the original failures visible. A batch with no confirmed ID still fails the gate. Audit committed rows by run ID before destroying staging.

`VU_SECONDS` scales the maximum VUs per scenario by its peak calls per second. The default is 4. Use 32 for a 30-second timeout budget when the generator has sufficient memory, and check the actual dropped iteration count. Run a separate `LEVELS=200` trial on fresh users if the staircase saturates earlier.

No quota multiplier is implemented in the gateway (rate constants are code, spec §4.3), and none is needed: the offered per-user rates above are inside the production quotas. If a later probe needs more than that per user, add a staging-only override by PR; do not raise the constants.

## Staging prerequisites

1. A staging Supabase project with the full migration chain (including `20261023130000_agent_gateway.sql`) and a Vercel preview deployed from the branch under test, with `SUPABASE_*` pointing at staging and `PA_PUBLIC_ORIGINS` set (the k6 client sends no `Origin`, so any value works).
2. **Users**: `max(LEVELS)` synthetic users for the staircase, `STORM_USERS` (default 10) different users for the storm, and 2 more for the quota test (one with two tokens). Each needs the `life_completion`, `knowledge_reader` and `knowledge_capture` feature grants.
3. **Tokens**: one `agent` api_token per user with all four scopes (`knowledge:read`, `knowledge:capture`, `life:read`, `life:write`) and an expiry beyond the run (issued through the product path, `issue_api_token('agent', ...)` as that user). Write them to JSON files that stay out of git:
   - `tokens.json`: `[{"token": "<agent token>"}, ...]` (at least `max(LEVELS)` entries)
   - `storm-tokens.json`: `[{"token": "..."}, ...]` (at least `STORM_USERS`)
   - `quota-users.json`: `[{"token": "...", "token2": "..."}, {"token": "..."}]`
4. k6 (>= 0.50) on a machine with enough network headroom: at N = 640 the offered load is about 900 calls/s. Several generators in the same region as the preview are better than one laptop; split users across generators by giving each its own `tokens.json` slice.
5. Observability while it runs: Supabase (connections, CPU, slow queries) and Vercel (function concurrency, cold starts, 5xx).

## Running

```
cd apps/web/scripts/load
k6 run -e BASE_URL=https://<preview>.vercel.app -e TOKENS_FILE=tokens.json -e STORM_TOKENS_FILE=storm-tokens.json \
       -e RUN_ID=$(date +%Y%m%d-%H%M) -e SUMMARY_OUT=summary-$(date +%Y%m%d-%H%M).json agent-gateway.k6.js

k6 run -e BASE_URL=https://<preview>.vercel.app -e RUN_ID=$(date +%Y%m%d-%H%M) -e QUOTA_FILE=quota-users.json agent-gateway-quota.k6.js
# optional, ~20 minutes, needs >= 25 minutes before UTC midnight:  -e QUOTA_SEARCH_DAY=1
```

`RUN_ID` is required (the scripts refuse to start without it): it prefixes every synthetic goal, and the isolation check depends on all VUs and `setup()` sharing it.

The staircase is `LEVELS.length * 3` minutes (24 minutes by default). The users and their data are disposable; delete the staging project data afterwards.

## The report

Write `docs/superpowers/reports/<YYYY-MM-DD>-agent-gateway-load-test.md` and commit it with the summary JSON:

1. Environment: commit SHA, Vercel plan/region/function config, Supabase compute tier, k6 version, generator location, `LEVELS`, `RUN_ID`.
2. The per-level table from the summary (offered, ok, ok/offered, failed, `RATE_LIMITED`, read p50/p95/p99, write p50/p95/p99), plus error counts per code (`agent_failed` / `agent_rate_limited` carry a `code` tag).
3. Verdict against each pass criterion at N = 200.
4. Saturation: N_sat (the first level where a criterion fails or `dropped_iterations` appears) and the **first saturating component**, from the Supabase connection count / CPU and the Vercel concurrency / cold-start counts recorded per level.
5. The quota test result (all `quota_violations` checks) with the production constants.
6. Whether step 2 of spec §8.5 (Redis for token cache and rate buckets) is triggered: N_sat below three times the expected active users, or Supabase connections saturating before N_sat.

G-c is not accepted until this report exists with N = 200 passing. Later capacity changes rerun the same script and compare against this baseline.
