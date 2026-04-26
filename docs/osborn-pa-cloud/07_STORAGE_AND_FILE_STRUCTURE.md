# 07 Storage and File Structure

## Repo Structure

```text
apps/
  web/              Next.js app and PA Cloud APIs
  bot-telegram/     Telegram capture client
  clipper-chrome/   Chrome extension
  clipper-safari/   Safari Web Extension shell
packages/
  domain/           Shared enums, schemas, repository contracts
  sdk/              Shared payload builders
  prompt-kit/       Shared prompts and orchestration rules
docs/
  osborn-pa-cloud/  Canonical refactor documentation
  migration/        Historical monorepo migration notes
  architecture/     Generated asset and architecture notes
archive/            Historical mirrors and prototypes
```

## Cloud Storage

- Supabase Postgres stores canonical records and queue state.
- Supabase Storage stores extracted article images under `article-images`.
- Vercel serves the Next.js application, API routes, cron jobs, and static assets.

## Local Storage

- Obsidian vault root comes from `OBSIDIAN_VAULT_PATH`, defaulting to
  `~/obsidian-vault`.
- Materialized knowledge notes use cloud-owned `canonical_path`.
- Local image attachments may live under `_attachments`.

## Public Assets

Important current assets:

- `apps/web/public/clipper.js`
- `apps/web/public/clipper-readability.js`
- `apps/web/public/clipper-install.html`
- `apps/web/public/clipper-safari/content-bundle.js`
- `apps/web/public/clipper-safari/manifest.json`

Current release status:

- Local build and generated bundle verification passed after the Safari popup
  artifact was exported as a non-module bundle.
- Deployed `https://humaner.me/clipper-safari/manifest.json` has returned `200`
  after production deployment fixes.
- Do not ship placeholder Safari fallback bundles.

## Release Risk

Public clipper assets must be checked locally and remotely before relying on
browser extension installs.

Vercel project settings currently use `apps/web` as the root directory and
Node.js 24.x. Local deploy commands must include a PATH where `npm` is visible
to the Vercel CLI child process.

## Local Skill Reference Locations

The requested review tools are local development references, not runtime
storage:

- GStack evidence and QA artifacts may appear under `apps/web/.gstack/`.
- Superpowers skill references are available under
  `~/.codex/.tmp/plugins/plugins/superpowers/skills/` when the plugin cache is
  present.
- Agent Skill references are available under `~/.codex/skills/`.

Do not couple production behavior to these paths. Use them for planning,
review, testing discipline, and documentation synthesis only.
