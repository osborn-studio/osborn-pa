# 13 Runbook

## Local Status

```bash
git status --short --branch
npm run status:workspace
npm run doctor:workspace
```

## Development

```bash
npm install
npm --prefix apps/web run dev
```

## Verification

```bash
npm run test:shared
npm run test:web
npm run test:bot
npm run test:clipper
npm run test:safari-clipper
npm run verify:safari-bundle
npm run build --workspace human-calendar
```

## 2026-08-02 Closeout Release Gate

The Knowledge and Life OS closeout is migration-first. The current production
deployment predates the closeout merges, and migrations 0020-0025 are not yet
recorded in production. Do not deploy the Life OS source before 0025.

Preflight the owner backfill without printing row contents:

```sql
select
  (select count(*) from public.tasks) as tasks,
  (select count(*) from public.goal_event_links) as goal_event_links,
  (select count(*) from public.goal_task_links) as goal_task_links;
```

Apply the mirrored Supabase migrations in order with stop-on-error:

```bash
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20260802090000_knowledge_canonical_tables.sql
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20260802091000_knowledge_grains.sql
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20260802092000_grain_lexical_search.sql
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20260802093000_grain_vector_search.sql
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20260802094000_workspaces.sql
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20260802100000_life_os_ownership.sql
```

Release and rollback evidence, including the reason 0025's destructive rollback
is not the default response, lives in
`docs/audits/2026-08-02-osborn-pa-closeout-execution.md`.

Targeted checks recently used:

```bash
npm test --workspace human-calendar -- __tests__/knowledge-translate.test.js __tests__/repository-adapters.test.js
npm run ci:governance
npm --prefix apps/web test -- morning-priority
```

## Safari Bundle

Build and verify locally:

```bash
npm run build:safari-bundle
npm run verify:safari-bundle
```

Verify deployed bundle:

```bash
BASE_URL=https://osbornpa.com npm run verify:safari-bundle
```

If remote returns 404:

1. Confirm files exist under `apps/web/public/clipper-safari/`.
2. Confirm Vercel project root is `apps/web` or build copies public assets.
3. Confirm latest commit deployed.
4. Check `/api/clipper-safari-health`.

Expected current production result:

```bash
curl -I https://osbornpa.com/clipper-safari/manifest.json
```

The response should be `200`.

## Queue Sync

```bash
cd apps/web
node scripts/sync-queue.mjs
```

Required environment:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `OBSIDIAN_VAULT_PATH`

## Knowledge-to-Action Operations

PA Cloud is the canonical memory authority. Obsidian is a durable local
materialization. Deleting or renaming an Obsidian note does not delete the
canonical `saved_urls` record; a later materializer run can recreate it by
canonical ID.

Apply the owner backfill before the additive Knowledge-to-Action migration:

```bash
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
  -v owner_id="'$OWNER_USER_ID'" \
  -f apps/web/scripts/migrations/0011-multi-tenant.sql
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
  -f apps/web/scripts/migrations/0017-knowledge-action-loop.sql
```

Mac mini importer/materializer environment:

```bash
export OSBORN_PA_URL="https://preview.example.com"
export INBOX_TOKEN="..."
export OWNER_USER_ID="..."
export SUPABASE_URL="..."
export SUPABASE_ANON_KEY="..."
export SUPABASE_SERVICE_ROLE_KEY="..."
export OBSIDIAN_VAULT_PATH="/absolute/path/to/vault"
```

`SUPABASE_SERVICE_ROLE_KEY` is server-only and required for PA Cloud to write
the RLS-protected Review, Activity, Action Link, Session, and Journal tables.
Never expose it through a `NEXT_PUBLIC_` variable or a capture client.

Import one IMA export through the canonical endpoint:

```bash
npm --prefix apps/web run import:ima -- \
  apps/web/__tests__/fixtures/ima-example.json
```

Run the same command twice in non-production. The first response must be
`saved` or `queued`, include a non-null canonical ID, and leave review state
pending. The second must be `duplicate` with the same canonical ID.

Review states are intentionally separate from knowledge lifecycle fields:

- Review item: `pending -> snoozed -> resolved|dismissed`.
- Corpus: `pending -> ready|skipped`.
- Action: `pending -> converted|dismissed`.

Useful diagnostics:

```sql
select id, user_id, channel, external_id, corpus_state, action_state,
       review_after, actionized_at
from saved_urls
where channel = 'ima'
order by created_at desc limit 20;

select user_id, lane, source_type, source_id, status, count(*)
from review_items
where status in ('pending', 'snoozed')
group by user_id, lane, source_type, source_id, status
having count(*) > 1;

select event_type, entity_id, source_channel, occurred_at
from activity_events
order by occurred_at desc limit 50;

select knowledge_id, target_type, target_id, created_at
from knowledge_action_links
order by created_at desc limit 50;
```

Rollback application code with a normal Git revert. Migration `0012` is
additive: leave its columns and tables in place during rollback so canonical
IDs and audit history are not destroyed. Stop the IMA cron/import command and
hide the Review UI before considering a separately reviewed destructive schema
rollback. Keep `MULTI_TENANT_READS` off if scoped-read behavior must be paused.

## Credential Tiers and Client Migration (2026-07-14)

The 2026-07-14 credential split leaves four tiers:

1. `INBOX_TOKEN` / `NEXT_PUBLIC_INBOX_TOKEN` — PUBLIC capture credential
   (browser bundle + bookmarklets). Unlocks only `POST /api/knowledge-save`.
   Revocable at any time; rotating it only interrupts capture clients.
2. `INTEGRATION_TOKEN` — private server-side credential for trusted
   integrations (Mac mini scripts, internal server-to-self calls, iOS
   Shortcut). Never in browser bundles, Git, URLs, logs, or ledgers.
3. Supabase session — how every browser surface authenticates.
4. `CALENDAR_FEED_TOKEN` — dedicated revocable ICS-feed credential;
   `CRON_SECRET` continues to drive Vercel cron.

Client migration after a rotation:

- Bookmarklet clipper: open `/settings/clipper` (login required) and
  re-drag the bookmark; the page renders the current capture token.
- Calendar subscriptions: open Settings → 日历订阅 in TideCalendar and
  replace每条订阅 URL（由 `/api/calendar-feed-urls` 按当前
  `CALENDAR_FEED_TOKEN` 生成）。旧 URL 返回 401。
- iOS Shortcut（语音命令）: edit the Shortcut's request headers and set
  `Authorization: Bearer <INTEGRATION_TOKEN>` to the new value.
- Mac mini scripts read `apps/web/.env.local`; update `INTEGRATION_TOKEN`,
  `INBOX_TOKEN`, and `SUPABASE_SERVICE_ROLE_KEY` there together.

## Production Smoke Checks

```bash
curl -I https://osbornpa.com/
curl -I https://osbornpa.com/login
curl -I https://osbornpa.com/api/knowledge-list
curl -I https://osbornpa.com/api/obsidian-write/health
curl -I https://osbornpa.com/clipper-safari/manifest.json
curl -i -X POST https://osbornpa.com/api/life/links \
  -H 'content-type: application/json' \
  -d '{}'
curl -i https://osbornpa.com/api/life/priorities
```

Expected notes:

- `/` redirects to `/login` without a session.
- `/api/life/links` should return `401` without `Authorization: Bearer ...`.
- `/api/life/priorities` should return `401` or equivalent auth failure
  without a session or bearer token once implemented.
- `/clipper-safari/manifest.json` should return `200`.

## Vercel Deployment from a New Mac

If Vercel deploys fail even though the build passes, inspect the deployment
metadata. A `TEAM_ACCESS_REQUIRED` error can mean the Git commit author is not a
member of the Vercel team.

Check and set repository-local Git author:

```bash
git config user.name
git config user.email
git config user.name "gilosbornhello"
git config user.email "269190136+gilosbornhello@users.noreply.github.com"
```

Local Vercel CLI builds may need an explicit PATH so child processes can find
`npm`:

```bash
PATH="$HOME/.nvm/versions/node/v22.19.0/bin:$PATH" npx --yes vercel@52.0.0 build --prod --yes
```

Deploy prebuilt output with Git metadata for the current commit:

```bash
PATH="$HOME/.nvm/versions/node/v22.19.0/bin:$PATH" npx --yes vercel@52.0.0 deploy --prebuilt --prod --yes --scope gilosbornhellos-projects
```

## Skill Availability Checks

Agent Skills and Superpowers currently live under `~/.codex/skills` when
installed through the Codex skill installer.

```bash
find ~/.codex/skills -maxdepth 2 -name SKILL.md | sort
```

Check for GStack:

```bash
find ~/.codex/skills ~/.claude/skills ~/.codex/plugins/cache -maxdepth 5 \
  -type f \( -name SKILL.md -o -name CLAUDE.md -o -name AGENTS.md \) \
  2>/dev/null | rg 'gstack|plan-ceo|plan-eng|office'
```

If GStack is not installed, install only after explicitly approving execution of
its setup script because it is third-party code that modifies local tool config.

Current project-local GStack artifacts may also be inspected under
`apps/web/.gstack/` for QA reports and product-review evidence.

## Manual QA: Morning Focus and Mobile Navigation

1. Create active goals in today, tomorrow, and this week.
2. Click the Morning Focus refresh/decision action.
3. Confirm one to three ranked priorities appear immediately.
4. Complete or archive all current weekly goals.
5. Confirm Morning Focus hides rather than showing stale data.
6. Open a mobile viewport.
7. Confirm Goal Board and Schedule remain visible.
8. Confirm the desktop Workspace tab is hidden from primary mobile navigation.
