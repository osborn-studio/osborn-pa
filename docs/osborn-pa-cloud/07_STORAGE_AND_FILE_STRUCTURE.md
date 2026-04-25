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

## Release Risk

The deployed `/clipper-safari/manifest.json` was observed as 404 even though the
local file exists. Treat Safari bundle publishing as a release-blocking check.
