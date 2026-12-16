# Agent Gateway G-c • 2026-12-15 UTC

## Environment and method

PR #178, protected Vercel Pro Preview, MCP in Tokyo `hnd1`, one disposable Supabase Tokyo Micro branch on PostgreSQL 17.12. The main database, project variables, cron definitions and compute tier were unchanged. The branch started empty. The repository bootstrap supplied its missing historical base tables, disabled the legacy replication login and used a synthetic owner. The branch alone received the missing service reads for scoped goals, calendar, links, epoch and search plus the existing search RPC grant. The ledger contained 101 migration versions during diagnosis and 103 after both additional migrations. The application authenticated with short-lived synthetic agent tokens. Each measured group used distinct accounts from other runs.

A single macOS arm64 generator ran k6 v1.6.1 against the deployment URL, via the SFO edge. The preview-only script copies added the protection header, disabled redirects, preallocated the configured VU ceiling and logged timing/error aggregates. The workload and the 200-user thresholds in [the checked-in scripts](../../../apps/web/scripts/load/README.md) were unchanged. Each user offered 1 read and 0.4 writes per second. Each of 10 separate storm identities submitted 20 concurrent copies of one request every minute. Successful mix calls alone contribute latency. Storm successes are excluded from mix throughput. Failures include storm errors, and a request without an HTTP response remains a failure. The 60 s probes have a 10 s ramp and 50 s steady. The independent gate has a 10 s ramp and 170 s steady at 280/s, with 2,330 preallocated VUs. The script always declares N=200 thresholds, so diagnostic runs excluding 200 are interpreted by level.

## Why the original path stalled

The instrumented Preview ran the code of `a0a372b2` with a request-local Supabase client wrapping fetch. It returned elapsed times and PostgREST Server-Timing to k6. Only staging enabled `pgrst.server_timing_enabled`. We sampled the hosted PostgREST metrics, `pg_stat_activity` and deltas of `pg_stat_statements` for service-role RPCs. At 20 and 40 we repeated the load after correcting the disposable fixture's missing search permissions. At 60 and 80 we used the original staircase after confirming search worked. There were 115 dropped iterations across that staircase. The SQL-only run’s 1,834 drops include the aborted 120-user probe. A second, premature setup during the overload recovery failed and is excluded.

| Users | OK / planned | Read / write p95 ms | Foreground fetch mean ms | Outside PostgREST timing | Pool and transaction overhead* | SQL* | Peak active API backends |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 20 | 1,400 / 1,400 | 724 / 728 | 29.7 | 21.9 | 3.0 | 4.8 | 2 |
| 40 | 2,800 / 2,800 | 741 / 922 | 36.0 | 23.4 | 4.7 | 7.9 | 11 |
| 60 | 4,200 / 4,200 | 577 / 989 | 47.0 | 25.9 | 6.8 | 14.2 | 16 |
| 80 | 3,465 / 5,600 | 15,060 / 15,054 | 3,169.6 | 2,711.2 | 416.7 | 41.7 | 16 |

\* These are estimates in milliseconds per observed foreground RPC. Subtract all server timings from fetch wall time for the outside portion, which includes gateway queueing, transit and client scheduling. The [PostgREST transaction timer](https://github.com/PostgREST/postgrest/blob/main/src/library/PostgREST/App.hs) encloses pool acquisition. Weight the database statement means by the observed auth, grant, meter and capture mix. Subtract that SQL estimate from the transaction timer for a residual that includes pool wait, pre-request checks and commit. The samples are aggregate and exclude responses without timing headers. They cannot isolate pure queue residence or attribute a particular wait to a particular query.

At 80, 7,893 timed RPCs averaged 458 ms inside the transaction timer. The largest increase fell outside PostgREST timing. The branch's metrics showed 0/20 pool connections available and 50 waiting at the end of the level, then 822 acquisition timeouts during drain. The branch logs also contained two PGRST003 messages between 03:21:48 and 03:22:01 UTC. Metrics are cached and can lag. Of 71 activity samples at 80, up to 16 API backends were active. Among active backend observations, 491 had no wait event, 38 were waiting on WALWrite and 16 on WalSync. In the 03:20 UTC minute, Vercel reported mean function duration 3,815 ms and CPU 24 ms. The pattern supports both upstream and pool contention. It does not establish exhaustion of PostgreSQL's global 60-connection limit.

Nested statement tracking and function self-time on synthetic captures identified the full timezone-name enumeration. Ten default-zone checks in a direct SQL probe took 285.2 ms before and 0.30 ms after the change. In the same 15-capture transaction probe, warm captures fell from roughly 35 ms to 5 ms. Exact UTC capture and the two gateway defaults use a short path, with the original catalog check for other inputs. With this change alone, 80 reached 5,600/5,600 and 926/1,026 ms. We stopped the 120 probe after queueing returned. Only one steady success had completed, so that probe cannot establish a percentile.

The pooled path preserves the independent token check, feature and scope checks, fixed quotas, deletion hold, epoch check, canonical writes and deferred audit. It uses named, fixed RPCs via unnamed parameterized SQL through Supavisor on 6543, with bounded acquisition and query times. The login has no direct reads or writes on public or auth tables. `whoami` keeps its standalone PostgREST quota and label service. [Setup and rollback](../../../apps/web/scripts/load/README.md#reproducing-the-pooled-mcp-path) cover the optional credentials and deployment order. The throughput result requires this configuration. No Redis cache, additional purchase or compute upgrade was used.

## G-c passed with pooling enabled

The SQL-only probe used the instrumented baseline application with the timezone patch applied to the branch. The initial pooled build was `557a7047`. The final application build was `b2b0240d`, with the scoped label service kept separate from the pool and an explicit RPC allow-list. The 160-user comparison is from the initial pooled build. See [run summaries, error counts, SQL and telemetry](2026-12-15-agent-gateway-load-test.json).

| Users | Probe | Success / offered | Success | Failed | Limited | Read p50 / p95 / p99 ms | Write p50 / p95 / p99 ms |
|---:|---|---:|---:|---:|---:|---:|---:|
| 20 | 60 s | 1,400 / 1,400 | 100.000% | 0 | 0 | 359 / 439 / 652 | 364 / 451 / 702 |
| 40 | 60 s | 2,800 / 2,800 | 100.000% | 0 | 0 | 357 / 412 / 497 | 362 / 416 / 491 |
| 60 | 60 s | 4,200 / 4,200 | 100.000% | 0 | 0 | 357 / 520 / 666 | 362 / 541 / 731 |
| 80 | 60 s | 5,600 / 5,600 | 100.000% | 0 | 0 | 355 / 492 / 540 | 360 / 412 / 478 |
| 160 | 60 s, first build | 11,200 / 11,200 | 100.000% | 0 | 0 | 358 / 420 / 554 | 364 / 426 / 562 |
| 200 | 180 s, first build | 47,591 / 47,600 | 99.981% | 9 | 0 | 363 / 573 / 979 | 369 / 561 / 1,011 |
| 200 | 180 s, final | 47,600 / 47,600 | 100.000% | 0 | 0 | 362 / 551 / 935 | 368 / 520 / 933 |
| 320 | 180 s, saturation | 75,297 / 76,160 | 98.867% | 863 | 0 | 380 / 2,804 / 3,916 | 396 / 2,974 / 4,951 |

The independent final 200-user run completed every planned call at 280/s against a 99.5% target. It had 0 non-quota failures (limit <238), 0 in-quota limits, 0 dropped iterations, 0 cross-user and duplicate-ID violations, and 0 unresolved storms. The latency limits were 800/1,500 ms. All 600 storm requests succeeded. We reconciled the 30 distinct keys to 30 distinct titles and 30 goals, checking owner and stored response ID. The initial 200-user run had nine HTTP 503s and passed all thresholds too. Its storms also reconciled 30/30. The mix and storms used separate tokens.

During the final gate, the branch recorded mean SQL execution of 0.18 ms for authentication, 1.54 ms for metered calls, 11.64 ms for capture and 0.45 ms for audit. Peak active pooled backends were 11 in 286 samples. PostgREST acquisition timeouts did not increase. At 03:37 and 03:38 UTC Vercel saw 12 and 35 cold starts, mean function duration 35/42 ms, mean CPU 12/11 ms and estimated concurrency 10/12. These minutes include neighboring ramp or drain traffic. Estimated concurrency is invocations times mean duration divided by 60 s. Host CPU estimates use deltas in two idle CPU counters on distinct, approximately minute-spaced metric refreshes. They include other branch processes and reflect the preceding interval.

## Quota and saturation

On the final Preview, `quota-1797306190` passed all 11 checks in 168 HTTP requests. Exactly 120/130 reads and 30/35 writes succeeded. All excess operations returned `RATE_LIMITED` with retry intervals in 1–60 seconds. Another token of the same user shared the limit, another user succeeded and the next window restored access. The optional daily search test was omitted.

The first failing pooled level was **N_sat = 320** (448/s). This brackets the observed limit above 200 and at or below 320. The 320-user probe had 0 dropped iterations. The mix recorded 623 HTTP_503, 47 FEATURE_NOT_GRANTED, 192 TEMPORARILY_UNAVAILABLE, 1 HTTP_500. The existing feature check fails closed on lookup errors even for provisioned users. The storm reconciliation matched 30/30 distinct goals to their owners and keys. There were 0 unresolved storms, 0 isolation failures and 0 duplicate-ID violations.

The first explicit limit at 320 was the Supavisor transaction pool's **200 client connections**. The [branch log query](https://supabase.com/changelog/48235-migration-of-supabase-management-api-logs-all-analytics-endpoint-to-logs-endpoint) counted 1,175 messages matching `max client connections reached` between 03:46:59 and 03:47:04 UTC. The two message formats can describe the same rejection. These are log counts and cannot be matched one-to-one to HTTP failures. The generator recorded its first 503 burst about 12 s earlier. During the final 200 gate there were no such messages. The earlier 200 gate had 25.

Host CPU rose to an estimated 92.8% and 96.4% in the last two refresh intervals, compared with 66.4% and 69.7% at 200. Vercel at 03:48 reported 21 cold starts, estimated concurrency 362, mean duration 802 ms and CPU 7.9 ms. Database writes also slowed. All 16 observed pooled backends were active together at peak. Of 1998 active observations, 1091 waited on WAL writes or sync. Mean capture execution rose from 11.64 to 34.09 ms. In 66 additional samples during the steady interval we observed at most 23/60 PostgreSQL client connections. No new PostgREST acquisition timeouts appeared. These signals locate contention on the branch, with no evidence of a global connection ceiling. They do not locate each 503 within connection setup, acquisition or execution.

The separate 20–80 staircase had 67 HTTP 503s and one `TEMPORARILY_UNAVAILABLE` during the ramp to 60. The script excludes ramp calls from level thresholds. All steady calls succeeded. There were 179 client-limit messages in the corresponding minute. This transient connection saturation before N_sat triggers the **§8.5 step 2 capacity review**. The forecast condition would also apply at 107 or more expected active users. No forecast was supplied. Evaluate client fan-out and connection reuse before adopting a cache, since neither request metering nor a cache guarantees fewer open clients. This change adds no Redis dependency.

The four temporary Previews and the disposable branch were deleted after reconciliation. No credentials are stored in the results.
