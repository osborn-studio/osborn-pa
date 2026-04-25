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
