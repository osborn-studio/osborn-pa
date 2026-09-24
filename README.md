# OSBORN PA

[English](README.md) | [简体中文](README.zh-CN.md)

OSBORN PA is a personal assistant monorepo connecting knowledge capture, reading, calendars, goals, and research handoffs. The repository contains the web application, capture clients, a knowledge MCP server, and shared contracts.

## Architecture

**PA Cloud is the canonical memory authority; Obsidian is the durable local knowledge surface.**

- Capture clients collect content and report save, queue, and duplicate status.
- PA Cloud owns canonical identity, deduplication, enrichment, history, and sync contracts. `/api/knowledge-save` remains the canonical ingest entrypoint.
- Local materialization preserves canonical IDs and provenance in Markdown and frontmatter.
- PA Reader presents Brain results, records reading feedback, and exports research candidates. The S3 handoff records local synthetic verification, not a production rollout or completed Alpha integration.

## Repository map

| Path | Purpose |
| --- | --- |
| `apps/web/` | Next.js application: workspace, knowledge reader, calendar, goals, and APIs |
| `apps/bot-telegram/` | Python Telegram capture client |
| `apps/clipper-chrome/` | Chrome capture extension |
| `apps/clipper-safari/` | Safari capture extension and packaging |
| `apps/knowledge-mcp/` | MCP interface to the knowledge API |
| `packages/domain/` | Shared domain contracts and generated artifacts |
| `packages/sdk/` | Shared SDK |
| `packages/prompt-kit/` | Shared prompt utilities |
| `packages/life-horizon/` | Life Horizon domain module |
| `docs/` | Product, architecture, operations, migration, and handoff documentation |
| `archive/` | Historical prototypes and mirrors |

## Local development

Requires Node.js **22 or later** and npm. Telegram development additionally needs Python and its dependencies; Safari packaging has separate platform requirements.

```bash
git clone https://github.com/osborn-studio/osborn-pa.git
cd osborn-pa
npm ci
cp apps/web/.env.example apps/web/.env.local
```

Skip the copy if `.env.local` already exists. Configure a development Supabase project before using authenticated or data-backed features:

- `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`: browser authentication configuration; add these to the copied template.
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: server-side data access. Keep the service-role key server-side.
- Other integration credentials depend on enabled features; consult the [runbook](docs/osborn-pa-cloud/13_RUNBOOK.md) and [authentication design](docs/osborn-pa-cloud/37_MULTI_TENANT_AUTH.md) for database and rollout prerequisites.

Do not commit `.env.local` or credentials. A copied template alone is not a working database setup.

```bash
npm run dev --workspace human-calendar
```

Open `http://localhost:3000`. The web workspace is named `human-calendar` in its package manifest.

## Validation

Run commands from the repository root:

| Command | Purpose |
| --- | --- |
| `npm run test:shared` | Domain, SDK, and prompt-kit tests |
| `npm run test:web` | Web unit and integration tests |
| `npm run build --workspace human-calendar` | Web production build |
| `npm run check:contracts` | Check generated contracts without rewriting them |
| `npm run build:contracts` | Regenerate shared contract artifacts after source changes |
| `npm run ci:all` | Full CI chain, including capture clients and governance |
| `osstack neat --all --format json` | Documentation/instruction hygiene audit; requires a separately installed osstack CLI |

Some migration governance checks inspect legacy workspace state. See the [developer workflow](docs/migration/DEVELOPER_WORKFLOW.md) before using legacy sync commands. `sync:*:force` can overwrite monorepo adaptations; they are not setup steps.

## Documentation

Start with the [documentation index](docs/README.md). Useful entrypoints:

- [Product and architecture](docs/osborn-pa-cloud/README.md)
- [Operations runbook](docs/osborn-pa-cloud/13_RUNBOOK.md)
- [Knowledge pipeline engineering](apps/web/docs/knowledge-pipeline/ENGINEERING.md)
- [PA → Brain S1 handoff](docs/handoffs/pa-brain-s1/README.md)
- [PA Reader / Brain S3 handoff](docs/handoffs/pa-brain-s3/README.md)
- [S4 entry conditions and remaining work](docs/handoffs/pa-brain-s3/HANDOFF-S4.md)
- [Knowledge MCP setup](apps/knowledge-mcp/README.md)
- [Chrome](apps/clipper-chrome/README.md) and [Safari](apps/clipper-safari/README.md) setup

Dated plans and audits describe their recorded revision, not necessarily current deployment status. See [AGENTS.md](AGENTS.md) for repository contribution rules. The [original bootstrap README](docs/migration/BOOTSTRAP_README.md) is preserved as history.
