---
name: verify-osborn-pa
description: Drive OSBORN PA (the owner's personal assistant web app - /login, goal board, calendar, knowledge library and reader, review queue, daily summary, settings, sign-out, second-user isolation, plus the HTTP auth gate) the way a user does - in Playwright's chromium against the production Next server backed by the repo's own local Supabase stand-in (real migrations, PostgREST, synthetic GoTrue) - and run the repo's CI gates (vitest, governance, the knowledge-reader DB and browser harnesses, the python pa tests) in a no-network namespace. Use to prove a change under apps/web, packages/*, supabase/migrations or scripts works end to end, or when asked to "verify osborn-pa".
---

# verify-osborn-pa

Product: an npm-workspaces monorepo (Node >= 22). `apps/web` (package `human-calendar`) is Next.js 16 with
Supabase cookie auth (`@supabase/ssr`) and a Chinese UI; `packages/*` hold the shared contracts, SDK,
prompt kit and MCP server; `apps/bot-telegram`, `apps/clipper-*` are satellites with contract tests.
Production data lives in Supabase (Postgres 17 + pgvector). The repo ships its own stand-in for it
(`apps/web/scripts/trust-boundary/lib/`: `createDatabase` replays the **real** migration chain,
`startLocalSupabase` runs real PostgREST behind a synthetic GoTrue, `seedUsers` creates admin A and
ordinary user B). This skill starts that stand-in, builds the real app against it and drives the real
`/login` - no mocks of the product.

## Ground rules

- Changes no product code and never weakens a check. It reads the repo and builds git-ignored
  `node_modules`, `apps/web/.next`; the repo's own harnesses also write an untracked `artifacts/`
  (not git-ignored), which `cleanup.sh` removes when no file in it is tracked.
- Never connects out while driving. `session.sh` runs everything after `setup.sh` inside `unshare -rn`
  (loopback only). Anything that needs an external credential, a docker daemon, or a host tool the box
  lacks is BLOCKED (feature `blocked`, plus lines inside other features), never PASS.
- The app and the stand-in are started with `env -i`. Only synthetic values are set: stand-in URL and
  keys (per run, in `$VERIFY_ROOT/run/stack.json`, mode 0600, never printed), `OWNER_USER_ID` = user A,
  `PA_SHELL_V3=owner`, `LOCAL_FIRST_CANONICAL=enabled` (without it the goal/task routes answer 503),
  `SIGNUPS_ENABLED=false`, a dummy inbox token. No Notion, LLM, bot, KV or real Supabase variable is
  ever set; `doctor.sh` fails if one is present.
- Fixed ports: web 127.0.0.1:18830, Postgres 127.0.0.1:55439 (the repo's harnesses pin that port).
  `launch.sh` refuses to start if either is taken.
- Stay honest: a failing check stays FAIL and is reported, not fixed here.

## Quick start

```bash
.cursor/skills/verify-osborn-pa/scripts/session.sh                        # everything (~35-60 min, the CI harnesses dominate)
.cursor/skills/verify-osborn-pa/scripts/session.sh ui-auth ui-goals api-auth   # the user-facing part, ~5 min
```

`session.sh` = `setup.sh` (network, once: `npm ci`, Playwright chromium, embedded Postgres 17 from npm,
pgvector 0.8.0 from a hash-checked Debian deb, PostgREST 13.0.4 hash-checked, a python venv with
playwright + pytest + the bot requirements, `pg_controldata` from the hash-checked Debian `postgresql-17`
server deb extracted with `dpkg -x`, a `pgtools` bindir and a `pg_config` shim, all cached in
`~/.cache/verify-osborn-pa`) then, in the
namespace: `launch.sh` -> `doctor.sh` -> `drive.py <features>` -> `cleanup.sh` (always, via trap).
`launch.sh` builds the app per run (about 1-2 min) because `NEXT_PUBLIC_*` are compile-time. Run the
full session in the background and poll the log if your shell has a time limit.

## Exit codes

| exit | meaning |
|---|---|
| 0 | no FAIL, and every BLOCKED item is on the known list (`KNOWN_BLOCKED` in `drive.py`). The known BLOCKED items are still printed one by one, with reason and CI coverage, in the summary at the end of the log and in `$VERIFY_ROOT/evidence/session-summary-<stamp>.json`. They are never PASS. |
| 1 | at least one FAIL (including a crashed feature) |
| 2 | setup, namespace, launch or doctor failed; unknown feature name; or a BLOCKED item that is **not** on the known list (unexpected BLOCKED) |

If there is a FAIL and an unexpected BLOCKED, the exit is 1. A partial run (`session.sh ui-auth`) is judged
the same way over the features it ran. The known list has the 10 items of the `blocked` feature that need
external credentials, accounts, deployment or a docker daemon. Removing an item from the known list, or
adding a new BLOCKED, is a deliberate edit that must be explained in the PR.

CI coverage: the repo's CI (`.github/workflows/knowledge-reader.yml`, job `database-and-browser`, Node 22 and 24)
runs the bridge postgres, revocation producer, browser-isolation and python pa harnesses, and
`monorepo-health.yml` (job `workspace`) runs `npm run ci:all`. None of the known BLOCKED items is fully proven by CI;
the clipper line is covered only by the contract tests, which also run here in `repo-gates`.

Pieces usable on their own: `setup.sh`, `launch.sh` (idempotent), `doctor.sh` (read-only), `drive.py`
(needs a launched instance; use `~/.cache/verify-osborn-pa/tools/bin/python`), `cleanup.sh`.

## Drive

Details and expected values in `features/README.md`.

| feature | what it does |
|---|---|
| `ui-auth` | anonymous -> /login gate; wrong password message; /register is invite-only; A logs in, sidebar, settings email, sign out and the gate returns; B logs in as himself |
| `ui-nav` | every sidebar route (20) renders for A with no page error and no unexpected 5xx; Notion 5xx are recorded BLOCKED; the `/api/knowledge-briefing` 500 from the missing `saved_urls.digest` is recorded FAIL |
| `ui-goals` | add a card to 今日目标 -> 201, row in `goals`, survives reload, complete -> PATCH 200, persists; B sees none of A's goals and is told 需要管理员权限 |
| `ui-calendar` | seeded event + task in the week view; 日 / 3日 / 月 / 周 switching; B sees none of A's |
| `ui-knowledge` | A's article in the library and the reader, `/review` item, `/summary` counts; B sees only his own |
| `api-auth` | 11 gated routes answer 401 anonymously; bogus bearer 401; per-user `knowledge-list`; `life/goals` 200 for admin, 403 for ordinary user |
| `repo-gates` | `test:web` (vitest), `ci:governance`, `test:shared`, `test:clipper`, `test:safari-clipper`, `test:bot` |
| `repo-harnesses` | every single-line step of `.github/workflows/knowledge-reader.yml` (~90 DB / browser / trust-boundary harnesses), parsed from the workflow so the list stays in sync |
| `repo-pa-python` | the CI python pa tests on a native Postgres :55440 (all seven run; `pg_controldata` comes from the Debian postgresql-17 package extracted into the tool cache) |
| `blocked` | everything needing Notion / LLM keys / bots / real Supabase / KV / deployment / docker / the registry |

## Evidence

`$VERIFY_ROOT/evidence/<stamp>-<feature>/summary.json` (+ screenshots, gate logs). `$VERIFY_ROOT`
defaults to `/tmp/verify-osborn-pa`; logs in `$VERIFY_ROOT/logs`. A claim of "verified" must cite a
`summary.json` with 0 FAIL; BLOCKED counts are reported next to the passes.

## Cleanup

`cleanup.sh` stops the web server (and its `next-server` child), the stand-in, and Postgres, and deletes
`$VERIFY_ROOT/run`. Evidence and logs stay. The tool cache is kept on purpose.

## Known behaviour that is not a bug (recorded, not failed)

- Ordinary users (B) get the demo goal board and the banner 需要管理员权限 on /goal, /calendar,
  /workspace: the life routes are admin-only by design; the knowledge pages are per-user.
- `/api/notion-goals`, `/api/notion-schedule` answer 503 without Notion; `/api/life/*` answers 503
  `canonical_disabled` unless `LOCAL_FIRST_CANONICAL=enabled`; `/api/knowledge-briefing` answers 500
  (`column saved_urls.digest does not exist`) because `saved_urls` is a production base table that the
  repo's local baseline (`apps/web/scripts/bridge/local-schema.mjs:56`) models without `digest`, while the
  route selects it (`apps/web/app/api/knowledge-briefing/route.js:111`) and the repo's production catalog
  snapshot has it (`apps/web/scripts/fixtures/knowledge-legacy-catalog-20260920.sql:18`). No migration adds
  the column. This is a gap in the repo's local schema, so the skill records it as FAIL (product/repo issue,
  not fixed here).
- There is no `/journal` route: the sidebar's 日记 is `/workspace?view=diary`.

## Maintain

When a feature changes: update the expected values in `drive.py` from `features/README.md`'s source
column, rerun the affected feature, and keep the map honest: a feature that cannot be proven here stays
BLOCKED with the reason. UI selectors are visible labels (`aria-label` 在今日目标添加卡片, 完成目标, 取消完成,
退出登录) and the `.goal-card-shell` class; seeded values come from `seedUsers` in
`apps/web/scripts/trust-boundary/lib/fixtures.mjs`. If a harness is added to the workflow as a multi-line
`run: |` step, `repo-harnesses` will not see it: add a feature for it.
