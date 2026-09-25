# Next batch — CI cost control and migration readiness

User requested fewer commits and GitHub Actions runs: finish related implementation,
local tests and external audit before pushing a combined batch. Do not create
standalone progress/evidence commits during this work. This record was kept local while the next batch was developed. It is now
submitted together with daily reading/actions, CI de-duplication and the Jev RLS
repair, rather than a standalone progress commit.

## Already upstream

Main `1e4a69d3783fb5266edd436fb75f663a2c9face2` includes Reader deep-link PR66,
scoped-materializer PR67 and upstream CI changes (`718e32f`): feature branches use
PR checks instead of duplicate push checks, and superseded PR runs cancel.
Running main/manual checks are not automatically cancelled. Reuse those upstream
changes; do not submit a competing copy of them.

The Actions billing blocker was resolved by the user. PR67 rerun
`36065731506` passed both Node22/24 database/browser jobs. PR workspace run
`36065731498` passed. Duplicate push workspace run `36065727911` was cancelled.
An unpublished older main validation `36082722838` was cancelled in favor of the
combined main run `36082751583`, which passed both Node22/24 jobs.
Main workspace run `36082751685` passed.

## Pending local batch

1. Remove explicit ci:governance and ci:workspace calls before ci:all, since
   ci:all already includes both. Keep every suite. Integrity checks verify exact
   aggregate command members, including Web, Bot, both clippers and shared tests.
2. Forward migration `20260925130000_jev_grant_rls.sql` enables RLS on the private
   Jev grant/revocation tables introduced by PR64. Existing ACLs stay restrictive,
   no row policy grants access, and owner SECURITY DEFINER calls continue to work.
   This satisfies the existing release runner's new-table RLS requirement. It
   does not enable Jev or change consent.
3. Record the final verification/rollout outcome here instead of creating
   separate documentation-only commits.

Local checks: ci:workspace, YAML parsing, git diff --check and the real PostgreSQL
brain-machine fixture passed, including grant/revocation flows and denied direct
access. The RLS migration is applied twice in that disposable fixture. Claude
Opus5.5 reviews are run with code/synthetic fixtures only; final batch
review found no concrete blockers. Its suggested table-count, non-FORCE RLS,
shared table/function owner and non-superuser caller assertions were added.
Repository search found no other definer directly accessing these new tables.

## Production boundary

Formal production initially used PR63 source `5912180`. Another workline then
published Reader/CI source `718e32f`; ancestry was verified before advancing it.
A PR67-only candidate at `2225888` was superseded by the combined-main candidate
and must not replace the newer Reader work. Combined candidate:
https://tidecalendar-q7koo9qkl-gilosbornhellos-projects.vercel.app
After combined-main CI passed, this candidate was promoted to osbornpa.com.
Formal alias and exact source `1e4a69d3783fb5266edd436fb75f663a2c9face2` were
verified against deployment `dpl_85je8Kph5Zkw61QwVBs4PJ453m79`. All eight baseline
formal probes plus disabled materializer POST=503 passed. Actual old reminder
writer credentials were rejected with 401 using an empty payload. Activation
flag names remain absent from production configuration. At that time no new commit/push was
created; this historical record is included in the later daily-reading batch.

No production SQL was applied, no device grant or token was provisioned, no local
personal vault was materialized. Sidebar, materializer and personal learning
remain off. New migrations still require the approved encrypted backup/rehearsal
and atomic release procedure; do not reuse the old pre-release21 attestation.

## Remaining P0/P1 gates

- CP2: dedicated OS identity/permissions, approved exclusive root, old credential
  retirement/drain and restore acceptance. The shell still lacks unattended sudo.
- CP3/Reader/W4b: independent production ledger HTTPS enrollment and recovery;
  Brain's current rollout record still states no personal namespace or HTTPS service.
- Personal-material and multi-day product acceptance remain outside the current
  synthetic-only grant. Existing encrypted backup authorization is for backup/
  isolated restore, not external-model access or product-material processing.
- Restore must revoke restored device grants before reopening access; old direct
  service-role consumers remain outside device-grant revocation.

## Claude Opus 5.5 batch review

Tool-less static review; code and synthetic fixtures only.

**Verdict: no concrete blockers.** Both changes are ready for the later combined submission. The notes below are hardening suggestions, not merge gates.

### Workflow de-duplication

- **Correctness.** Removing the two explicit steps is safe, provided `ci:all` → `ci:workspace` → `ci:governance` hold as you describe. The new test encodes that chain directly, so a future edit that drops a member fails the test instead of silently shrinking CI.
- **Single-invocation guard.** The regex `run: npm run ci:(?:all|workspace|governance)\b` does not match the new comment line, which lacks the `run: ` prefix, so the count of 1 is sound. It also catches a re-added invocation in another job, which is the intended behavior.
- **Brittleness (non-blocking).** `split("&&")` plus an exact `npm run X` match will fail loudly if a member ever gains args (`npm run test:web -- --foo`) or the aggregate moves to `npm-run-all`/`;`. Failing loudly is acceptable.
- **Behavior change to note in the PR text.** Governance failures no longer fail fast as a separately named step. They now surface inside the `ci:all` log. This is acceptable given the concurrency and cost goals.
- **Nit.** The loop body is left with a stray blank line where the old `expectIncludes` was.

### Jev RLS migration

- **Semantics.** `ENABLE` without `FORCE` means the table owner bypasses RLS. `brain_jev_access` is `SECURITY DEFINER` and owned by the same role, so its reads and inserts are unaffected. The FK check from `jev_revocation` to `jev_grant` also runs as owner, so it is unaffected. API roles already have no privileges, so zero policies is the correct deny-all posture. `ALTER TABLE … ENABLE ROW LEVEL SECURITY` is idempotent, and running it twice in the fixture confirms that.
- **Lock.** It takes an `ACCESS EXCLUSIVE` lock under a 5s `lock_timeout` in a short transaction. This is fine for tables written only through the RPC.
- **Fixture gap (recommended, not blocking).**
  - If the native PG fixture runs migrations and the definer as a superuser, the authorization/revoke pass proves nothing about owner bypass, because superusers ignore RLS regardless.
  - Add assertions that `relforcerowsecurity` is false for both tables, and that `pg_get_userbyid(proowner)` for `brain_jev_access` equals the tables' `relowner`.
  - Ideally, run one authorize/check call via a non-superuser `service_role` in the fixture.
  - This locks in the invariant the migration comment relies on.
- **Assertion strength.** `bool_and(relrowsecurity)` returns `t` even if only one of the two relations matches. Assert `count(*) = 2` alongside it, e.g. `SELECT count(*)=2 AND bool_and(relrowsecurity) …`.
- **Other definers.** Confirm that no other `SECURITY DEFINER` function owned by a different role reads these tables, such as account-revoke or purge paths. Any such function would now see zero rows silently rather than erroring.
