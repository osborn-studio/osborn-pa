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
BASE_URL=https://humaner.me npm run verify:safari-bundle
```

If remote returns 404:

1. Confirm files exist under `apps/web/public/clipper-safari/`.
2. Confirm Vercel project root is `apps/web` or build copies public assets.
3. Confirm latest commit deployed.
4. Check `/api/clipper-safari-health`.

Expected current production result:

```bash
curl -I https://humaner.me/clipper-safari/manifest.json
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

## Production Smoke Checks

```bash
curl -I https://humaner.me/
curl -I https://humaner.me/login
curl -I https://humaner.me/api/knowledge-list
curl -I https://humaner.me/api/obsidian-write/health
curl -I https://humaner.me/clipper-safari/manifest.json
curl -i -X POST https://humaner.me/api/life/links \
  -H 'content-type: application/json' \
  -d '{}'
curl -i https://humaner.me/api/life/priorities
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
