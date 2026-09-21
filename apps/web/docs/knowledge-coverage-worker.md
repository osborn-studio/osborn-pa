# Available-text scoring backend v3

The dedicated `scripts/knowledge-coverage-worker.mjs` scores canonical immutable
revisions through `article-quality/coverage.js`, using the exact bundled published
analyzer and its pinned config. No retrieval, translation, paid provider, or LLM
call occurs in this worker. Numerical provenance and profile limitations remain
those documented in [article-quality-coverage.md](article-quality-coverage.md).

## Storage and compatibility

Apply `supabase/migrations/20260921060000_knowledge_coverage_jobs.sql` after the
canonical foundation, v2 score jobs, and revision hash guard. Existing capture and
extraction migrations must precede it in environments using those writers.
The new migration is transactional and replayable. It adds:

- `knowledge_capture_account.coverage_enabled`, default **false**. Missing account
  rows also mean disabled. Only approved individual accounts should be enabled.
- `knowledge_job.score_recipe`, default `pa-article-quality-2`, so existing capture,
  extraction, and v2 job inserts remain compatible. V3 enqueue explicitly writes
  `pa-article-quality-3`. Both v2 claim and v2 lease helper now require v2 recipes.
- Dedicated `knowledge_coverage_*` RPCs, callable only by `service_role`, including
  helpers. The unchanged old worker remains safe and consumes v2 jobs only.
- A canonical `content_item` current-revision/restore trigger. It idempotently
  enqueues one v3 recipe per owner and revision only for enabled accounts.

V3 results use the existing `knowledge_rule_score`, with normalization
`available-text-utf8-identity-1` and adapter `pa-article-quality-3` in the snapshot.
V2 `original-utf8-identity-1` scores remain separate and are never overwritten.
There is no second article/body store. Canonical capture result shapes and
`saved/queued/duplicate` semantics are unchanged; the trigger runs in the same
transaction as pointer publication, including extraction publication.

An immutable empty/whitespace body stores `waiting_body`, null score/level, and
`quality_basis: none`. An item with **no revision at all** cannot have a score row
because scores reference actual revisions. Reconciliation counts it as waiting
and creates neither a fake revision nor a zero. Existing extraction/retrieval is
responsible for producing available text. Explicit summaries, translations,
link-only and other excluded kinds persist nonnumeric `not_applicable` results.
Missing/null kind remains unverified and can receive an available-text score.

## Fencing and validation

Claims cap at five and leases at 60 seconds. Five failed/expired attempts exhaust
work. Retry backoff is 1/5/30/120 minutes with 20% jitter and a 120-minute ceiling.
The worker renews every 15 seconds during asynchronous work and immediately before
completion. A synchronous score that outlives its lease cannot commit.

Input, renewal, failure, completion and bounded completion replay check recipe,
lease token/deadline, owner, enabled account, removal state and current revision.
The DB locks account, item, then job; current-pointer/removal changes serialize
with commit. A stale job cannot replace a current score. Expired obsolete jobs
are cancelled on claim. Restoring an item or returning to a previously cancelled
revision can requeue it. Existing successful scores are reused without overwrite;
`dead` jobs are not silently reset by sweeps. Operator investigation is required.

Completion derives identity from actual immutable UTF-8 body/title bytes and
checks the stored body hash. It rejects wrong engine/config/adapter/normalization,
foreign ownership fields, missing/extra fields, malformed metadata, incorrect
applicability/state/reasons/basis/language/category/limitations, wrong profile,
invalid fast rejection, score ranges/grade, dimension grammar, maxima, permitted
ladders, dimension sums, UTF-16 character count and research tier totals. It also
checks domain-term evidence against the body. The SQL validator is **not a second
implementation of all vendor regex/keyword scoring**: the service-role worker is
trusted to execute the pinned engine. Structurally consistent fabricated counts
or research hits from a compromised service role are outside this validator's
attestation; ordinary clients cannot call these RPCs or write score rows.

## Rollout order (operator/parent; not executed here)

1. Run the focused unit tests and disposable PostgreSQL fixture below. Obtain the
   independent audit and deployment approval handled by the parent.
2. Apply migration `20260921040000` **before** starting v3 workers or inserting v3
   jobs. Its v2 partition protection and v3 functions become visible together.
   Keep all coverage flags off initially. Do not replay the old v2 migration after
   this migration: that would restore its unfiltered claim/lease functions.
3. Deploy the dedicated worker code. The existing v2 worker may continue running.
   V3 worker before migration fails closed on missing RPCs; it has no fallback to
   v2. Service credentials come only from the explicitly launched environment.
4. Enable one approved owner, without altering capture epochs or other flags:

   ```sql
   insert into public.knowledge_capture_account(user_id,coverage_enabled)
   values ('APPROVED_OWNER_UUID'::uuid,true)
   on conflict(user_id) do update set coverage_enabled=true;
   ```

5. Run a bounded batch and sweep for that explicit owner:

   ```sh
   node apps/web/scripts/knowledge-coverage-worker.mjs --once --user=APPROVED_OWNER_UUID
   ```

   `--once` scans at most five owner items and claims at most five jobs. Claims are
   for enabled accounts globally; `--user` scopes only the historical sweep.
   For continuous processing:

   ```sh
   node apps/web/scripts/knowledge-coverage-worker.mjs --continuous --user=APPROVED_OWNER_UUID --concurrency=2
   ```

   Each cycle scans at most five items using a UUID keyset cursor, then processes
   at most five jobs, then sleeps two seconds. End-of-sweep resets the cursor to
   null; restarts safely begin again. Without `--user` it only consumes automatic
   jobs. For several approved owners schedule explicit per-owner sweeps or workers;
   no global discovery/enable/backfill RPC exists. Direct reconcile RPC arguments:
   `p_user`, `p_after` (null first), `p_limit` (clamped to 1–5); repeat with returned
   `next_cursor` until null. Pagination bounds scanned rows, not just inserts.
6. Inspect owner-scoped job/score counts and waiting items before expanding:

   ```sql
   select state,error_code,count(*) from public.knowledge_job
   where user_id='APPROVED_OWNER_UUID'::uuid and score_recipe='pa-article-quality-3'
   group by state,error_code;
   select s.result_snapshot->>'scoring_state' as state,
          s.result_snapshot->>'quality_basis' as basis,count(*)
   from public.content_item i join public.knowledge_rule_score s
     on s.user_id=i.user_id and s.revision_id=i.current_revision_id
   where i.user_id='APPROVED_OWNER_UUID'::uuid and i.removed_at is null
     and s.normalization_version='available-text-utf8-identity-1'
   group by 1,2;
   ```

## Rollback

Stop the v3 worker and disable **each specifically approved owner**:

```sql
update public.knowledge_capture_account set coverage_enabled=false
where user_id='APPROVED_OWNER_UUID'::uuid;
```

Disabling serializes with active commits through the account lock. Once the flag
off transaction commits, subsequent v3 operations cannot complete. Durable jobs
and scores remain for inspection and later re-enable; canonical records and v2
jobs/scores remain intact. No blanket delete, score rewrite, or global backfill.
Leave the additive schema and v2 recipe partition in place. In particular, never
restore the old unfiltered v2 claim/lease helper while any v3 job exists. Structural
uninstall is intentionally not provided; data-preserving flag-off is the rollback.

## Focused verification

From the repository root (Node 22, existing dependencies, local PostgreSQL only):

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH node --check apps/web/scripts/knowledge-coverage-worker.mjs
PATH=/opt/homebrew/opt/node@22/bin:/opt/homebrew/bin:$PATH PGUSER=osborn node apps/web/scripts/test-knowledge-coverage-db.mjs
```

From `apps/web`:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH ../../node_modules/.bin/vitest run __tests__/knowledge-quality-coverage.test.js __tests__/knowledge-score-worker.test.js __tests__/knowledge-coverage-worker.test.js
```

The DB harness hardcodes `127.0.0.1:55439`, strips libpq overrides, disables pgpass,
creates a unique `pa_coverage_test_*` UTF-8 database and drops only that database in
`finally`. It runs real v2/v3 workers through named RPCs over psql, actual capture
and extraction publication, two-owner/default-off checks, metadata/score spoofing,
all profiles, nonnumeric cases, history pagination, concurrent claims, stale and
removed revisions, retries, duplicate results, and expiry during score/receipt
writes. It does not contact production. Parent execution on 2026-09-21 passed the disposable PostgreSQL harness (29 data cases, including real capture/extraction publication, recipe isolation, lease expiry and removal races). The initial SQL CASE syntax and input-query alias errors were corrected before that run. CI must rerun this fixture on the final commit.

## Independent audit dispositions

The migration uses unique version `20260921060000`; CI checks every migration filename for collisions. A bounded reconciliation page reports `dead_jobs` independently of `enqueued` and `waiting_body`. Exhausted jobs remain immutable evidence for operator investigation, not silently revived; zero enqueued is not proof of full coverage. Inspect the documented owner-specific job counts before expansion.

An enqueue racing flag-off can leave a dormant ready job. This is deliberate: claim/input/renew/commit enforce the account gate, and re-enable can resume it. Enqueue runs inside item-update triggers, so adding an account row lock there would invert the established account→item order used by capture. Flag-off guarantees no later score publication, not deletion of queued work.

The service-role worker is the trusted pinned numerical evaluator; SQL validates identity, provenance and result grammar, not every vendor regex. Reader recomputation rejects incorrect snapshots. This is not protection against a compromised service role. No second-account enablement is authorized by this rollout.
