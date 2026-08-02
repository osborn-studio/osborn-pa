# OSBORN PA Closeout Execution - 2026-08-02

## Release state

The ten closeout packages have been reconciled into reviewed source changes.
Packages 1 and 3-5 are merged on `main`. Knowledge source is merged, and the
Life OS source is under review in PR #79. Production is intentionally
not yet called closed: migrations 0020-0025 and a current Vercel deployment
require the explicit production approval mandated by `.osstack/policy.yaml`.

| Package | Source state | Production state | Evidence |
|---|---|---|---|
| PA-1 local reconciliation | Complete | Not applicable | Local-only commits preserved on named `codex/preserved-*` branches; local `main` fast-forwarded without discarding work. |
| PA-2 Knowledge M1-M5/workspaces | Merged | Migration/deploy gate pending | PR #78, merge `48c689d`; stale PRs #47-#56 closed after restack. |
| PA-3 owner-only privileged auth | Merged | Current production release still predates the closeout merges | PR #77, merge `88a3000`. |
| PA-4 agent sync reliability | Merged | Same deployment gate | PR #77; service-role access and non-zero failure exit. |
| PA-5 voice diary durability | Merged | Same deployment gate | PR #77; persistence loss no longer returns false HTTP 200 success. |
| PA-6 horizon rollover | PR #79 | Migration/deploy gate pending | Shared Beijing-time resolver, owner-scoped on-read execution, boundary tests. |
| PA-7 shared commands | PR #79 | Deploy gate pending | Versioned SDK payload; Telegram, Feishu, web composition, and review coverage. |
| PA-8 Calendar/Goal/completion | PR #79 | Migration 0025 and deploy pending | Day/3-day/week/month, task panel, resize, canonical links, bidirectional completion. |
| PA-9 Morning Focus | PR #79 | Deploy gate pending | Shared one-to-three priority resolver and private owner API. |
| PA-10 owner QA/docs | PR #79; local QA complete | Authenticated production QA pending deploy | Desktop/mobile checks for Calendar, Goal, Today, and Knowledge; task breakdown rebaselined. |

## Verification evidence

- `npm run ci:all`: passed.
- Web: 139 test files and 1,650 tests passed.
- Telegram: 22 tests passed.
- Shared domain, SDK, prompt kit, Chrome clipper, Safari clipper, generated
  contracts, and repository governance checks passed.
- `npm run build --workspace human-calendar`: passed; 77 routes/pages built.
- `npm audit --omit=dev --audit-level=moderate`: 0 vulnerabilities across 306
  production dependencies.
- Authenticated local browser QA:
  - Calendar desktop, month, and 390px mobile; no page overflow or console error.
  - Goal desktop/mobile; no page overflow or console error.
  - Today desktop/mobile; nested-button hydration and 440px mobile overflow were
    found, fixed, and reverified with a clean console at 390px.
  - Knowledge desktop/mobile list is usable; workspace controls correctly expose
    the missing production migration instead of inventing data.
- `osstack policy check`: valid.
- `osstack doctor`: workspace and Git checks passed.
- `osstack govern`: 0 errors after removing one SQL-interpolation false positive.
  The remaining inherited warnings concern existing message emoji and logging
  style in files touched by this wave; no new secret, auth, or SQL finding remains.
- `osstack neat check`: complete scan; three pre-existing narrative warnings in
  the managed memory block of `AGENTS.md` were left unchanged.

## Production truth found during QA

- The current Vercel production deployment was created on 2026-08-01 at
  20:52 PDT and predates PRs #77/#78; newly merged routes return 404 there.
- Direct service-role schema probes return `PGRST205` for `content_item`,
  `source_asset`, `grain`, `workspace`, and `workspace_member`. Migrations
  0020-0024 are therefore not deployed.
- `tasks`, `goal_event_links`, and `goal_task_links` exist but have no `user_id`
  column. All three currently contain 0 rows, so the 0025 ownership backfill has
  0 orphan tasks and 0 cross-owner conflicts.
- The Supabase CLI is not linked/logged in on this checkout. The Mac has libpq
  clients but no PostgreSQL server and Docker is stopped, so a local transaction
  rehearsal could not be executed. Static migration mirror/order/rollback tests
  pass; production application must use `ON_ERROR_STOP` and the transactional
  scripts below.

## Approved release order

Do not merge/deploy the Life OS branch ahead of 0025. After explicit production
approval:

1. Capture current Vercel deployment ID, production environment variable
   presence, and row-count preflight evidence.
2. Apply the Supabase migration mirrors in this exact order with stop-on-error:
   `20260802090000`, `091000`, `092000`, `093000`, `094000`, `100000`.
3. Authenticated-smoke `/api/knowledge/workspaces`; verify one idempotent Personal
   workspace and membership for the owner.
4. Merge the Life OS PR only after GitHub CI is green.
5. Deploy that exact merge SHA to Vercel, then verify the aliases
   `humaner.me`, `osbornpa.com`, and `www.osbornpa.com` point to it.
6. Run unauthenticated 401 checks plus authenticated Calendar, Goal, Morning
   Focus, Tasks, links, Today, Knowledge workspace, and Review Center checks on
   desktop and mobile.
7. Update this report and the three-product audit from gated to closed only when
   all production evidence is recorded.

## Rollback posture

- Every migration is transactional; stop immediately on the first error.
- Prefer application rollback and restore the previous Vercel alias while
  retaining additive Knowledge tables and canonical IDs.
- Disable `LOCAL_FIRST_CANONICAL` if canonical Life OS reads must be paused.
- Do not run the 0025 destructive rollback by default: it disables RLS and drops
  ownership columns. Use it only under a separately reviewed incident plan.
- Knowledge rollback scripts remove new search/workspace structures and should
  likewise be an incident-only action after confirming no canonical records or
  memberships would be lost.
