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

- Obsidian vault root comes from `OBSIDIAN_VAULT_PATH`. Effective 2026-05-10
  (Local-First v0.2.0), the canonical default moves to
  `~/Documents/osborn-vault`. The previous `~/obsidian-vault` path is treated
  as legacy — operators should symlink or migrate during Phase D.
- Vault sync across Mac Pro / iPad / iPhone is delegated to **Obsidian Sync
  (paid)**. Subscription provisioned 2026-05-10 (annual, 100 GB / 10 vault
  slots). Do not place the vault under `~/Library/Mobile Documents/` (iCloud)
  to avoid double-sync conflicts. See ADR-016.
- A daily cron pushes the vault to a private GitHub repo as cold backup. This
  is a fallback for Sync outages and a corpus for AI retrieval, not the
  primary sync channel.
- Materialized knowledge notes use cloud-owned `canonical_path`.
- Local image attachments may live under `_attachments`.

### Canonical Vault Folder Layout

```text
~/Documents/osborn-vault/
  02-goals/
    <year>/
      <quarter>/
        <slug>-<id>.md          # Phase D: goal mirror
  03-schedule/
    <YYYY-MM-DD>/
      <slug>-<id>.md            # Phase D: calendar event mirror
  05-knowledge/
    <folder>/...                # Existing materializer output (Phase 1+)
  _attachments/                 # Image and binary attachments
  _system/                      # Vault-internal automation, MEMORY.md, etc.
```

The 02-goals and 03-schedule directories are reserved by Phase D and remain
empty until the Phase D materializer extension ships.

### IndexedDB (Web L1)

Operational store inside the browser. Owned by `apps/web/lib/local/db.js`
(Phase A). It is **not durable** across browser-data resets and must always be
treated as a cache reconstructable from L2.

| Table | Phase | Purpose |
|---|---|---|
| `knowledge` | A | Article list/content cache for `/knowledge` |
| `goals` | A | Goal Board cache |
| `schedule` | A | Calendar event cache |
| `outbox` | B | Pending write replays (created in A schema, populated in B) |
| `sync_state` | A | Per-entity `last_pulled_at` cursor |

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
- Deployed `https://osbornpa.com/clipper-safari/manifest.json` has returned `200`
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
