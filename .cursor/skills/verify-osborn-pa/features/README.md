# Feature map

Every row: what the feature proves, where the expected value comes from, how `drive.py` checks it.
Run one with `session.sh <feature>` or `drive.py <feature>` against a launched server.

| feature | proves | source of truth |
|---|---|---|
| `ui-auth` | `apps/web/proxy.js` redirects anonymous page requests to `/login?next=<path>`; wrong credentials show 邮箱或密码错误 and stay; `/register` shows 仅限邀请注册 while `SIGNUPS_ENABLED=false`; the form signs in and lands on `/workspace`; `/settings` shows the account email; 退出登录 returns to `/login` and the gate is back; B's settings show B's email | `apps/web/proxy.js`, `app/login`, `app/register`, `app/settings` |
| `ui-nav` | the 20 sidebar links (`aside a[href]`) match the documented routes and each renders (HTTP 200, not bounced to `/login`, text present, no `pageerror`, no unexpected 5xx background response). 5xx from `EXPECTED_5XX` routes (Notion) are logged as BLOCKED with the reason; the `/api/knowledge-briefing` 500 is logged FAIL (repo local baseline lacks `saved_urls.digest`) | sidebar component, `app/api/notion-*`, `app/api/knowledge-briefing/route.js`, `scripts/bridge/local-schema.mjs` |
| `ui-goals` | board columns (今日目标 ...), `添加卡片` -> textarea -> Enter POSTs `/api/life/goals` (201) and a `goals` row `column_name=today, done=false` exists for A; reload keeps the card; hover + 完成目标 PATCHes (200); reload shows 取消完成; the row is `done`; B (ordinary user) sees no A goal and the 需要管理员权限 banner | `app/api/life/goals`, `_canonical-flag.js`, `components/goal-board*`, migration `0009-local-first-canonical.sql` |
| `ui-calendar` | week view shows A's seeded event and task; buttons 日 / 3日 / 周 / 月 switch the view; B sees none of A's | `app/calendar`, `seedUsers` |
| `ui-knowledge` | `/knowledge` lists the caller's own articles only (RLS + `user_id` scoping); the reader opens; `/review` lists A's `<marker> review reason` item; `/summary` shows `N 项待办`; B sees only B's | `app/api/knowledge-list`, `app/review`, `app/summary`, `fixtures.mjs` |
| `api-auth` | `authenticatedUser` / `route-auth.js`: 401 for anonymous and bogus-bearer requests on `/api/{knowledge-list,app-state,life/goals,life/tasks,review-queue,knowledge-stats,timeline,inbox,journal,calendar.ics,portal-history}`; cookie sessions read only their own `knowledge-list`; `life/goals` is admin-only (A 200, B 403) | `app/api/lib/auth/route-auth.js`, `proxy.js` |
| `repo-gates` | root `package.json`: `test:web`, `ci:governance`, `test:shared`, `test:clipper`, `test:safari-clipper`, `test:bot` (= `ci:all` split into steps, as `.github/workflows/monorepo-health.yml` runs it) | `package.json`, `monorepo-health.yml` |
| `repo-harnesses` | the `database-and-browser` job of `.github/workflows/knowledge-reader.yml`: each single-line `run:` step in order (DB harnesses on 127.0.0.1:55439, browser harnesses in Playwright chromium, `test-trust-boundary.mjs --layer http,table,rpc,browser`, `xvfb-run` sidebar). Step-level `env:` is applied; steps with `${{ }}` or multi-line scripts are counted and reported as not run | `knowledge-reader.yml` |
| `repo-pa-python` | the CI step "Pinned release policy and atomic migration fault tests": seven `scripts/test-pa-*.py`; three need a native Postgres on :55440 (started and removed by the feature) and `pg_controldata` | `scripts/test-pa-*.py`, `scripts/pa_local_postgres.py` |
| `blocked` | each line names the credential / daemon / network it needs | `apps/web/.env.example`, workflows |

Per-feature notes: [ui-auth](ui-auth.md), [ui-nav](ui-nav.md), [ui-goals](ui-goals.md), [ui-calendar](ui-calendar.md), [ui-knowledge](ui-knowledge.md), [api-auth](api-auth.md). `repo-*` and `blocked` are CI gates / blocked lists documented in the table above.

Notes for readers of a run:

- The stand-in is the repo's own (trust-boundary gate); it is not production. The skill proves the app's
  behaviour on the real migration chain and real PostgREST, not the production Supabase project.
- Seeded users: A = `OWNER_USER_ID` (admin), B = ordinary user. Their marker strings look like
  `alpha-secret-<hex>` / `bravo-secret-<hex>`; isolation checks assert the other marker never appears.
- Goal titles added by `ui-goals` are `验证目标 <epoch>`; they live only in the throwaway database.
