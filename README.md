# OSBORN PA

[简体中文](README.zh-CN.md) · [Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Website](https://www.osbornpa.com)

OSBORN PA is a personal assistant that connects planning, calendars, task boards and a personal knowledge library. Its knowledge workflow brings captured content into PA Cloud, evaluates article quality, supports focused reading, and materializes durable Markdown in Obsidian.

**PA Cloud is the canonical memory authority. Obsidian is the durable local knowledge surface.** Capture clients stay thin; cloud services own identity, deduplication and processing contracts.

## What is here

- Web application: workspace, calendar, priority matrix, journal and goal boards, including Inbox, today, tomorrow, this week, next week, this month, next month, this year and lifetime.
- Knowledge library: reader, quality scores, reading queues, collection activity and source policies. Features depend on account permissions and rollout flags.
- Capture clients: Chrome/Safari clippers and Telegram integration; a knowledge MCP workspace and shared domain/SDK packages.
- Reliability foundations: canonical receipts, immutable revisions, bounded workers, durable delivery checkpoints and event UUID verification.

**Code availability is not production activation.** The verified release snapshot is [2026-09-22 UTC](docs/releases/2026-09-22-capture-binding.md). It includes the receipt fixes from PR #44, but production capture-v2 remains disabled. Daily IMA → PA → scoring → Obsidian automation, source metadata integration, and full mobile-channel acceptance are still unfinished. `main` contains additional work that is not in that production release.

## Quick start

Requires Node.js **22+** and npm. CI validates Node 22 and 24.

```bash
git clone https://github.com/osborn-studio/osborn-pa.git
cd osborn-pa
npm ci
cp -n apps/web/.env.example apps/web/.env.local
# Configure a development Supabase project; see the account runbook below.
npm run dev --workspace human-calendar
```

Open http://localhost:3000. The workspace package is named `human-calendar`; it is the OSBORN PA Web application. The example environment is a starting template, not a complete production configuration. Authentication and cloud features require the appropriate services, schema and credentials: follow the [account setup runbook](docs/osborn-pa-cloud/41_ACCOUNT_SYSTEM_RUNBOOK.md). Keep credentials out of Git and leave rollout flags disabled until their validation gates pass. Local tests do not require production credentials.

## Multi-user state

The deployment is invite-only and serves the owner plus invited users, each fully isolated by user id.

- **Invite-only registration**: an admin invites by email; "accepted" comes only from the set-password page's report, never inferred from the auth password hash (see the [invite runbook](docs/operations/2026-10-20-second-user-invite.md), including the 2026-10-22 incident).
- **Per-user spend limits**: LLM text and embedding calls are refused when a user has no `user_spend_limit` row (see [spend admission rollout](docs/operations/2026-10-11-spend-admission-rollout.md)).
- **Brain multi-tenant transport**: machine requests carry `X-PA-Machine-Protocol: 2` with a per-principal tenant scope; protocol 1 remains for the owner only until cutover ([design](docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md)).
- **Per-user reading loop**: the reading and daily loops run for allowlisted users; `BRAIN_MACHINE_ENABLED` stays `owner` until the Brain host completes P3-c.

Dated evidence: [2026-10-23 deployment record](docs/deployments/2026-10-23-second-user-phase3-and-invite-fix.md). Execution plan: [improvement program](docs/superpowers/plans/2026-10-23-osbornpa-improvement-program.md).

## Repository map

| Path | Responsibility |
| --- | --- |
| [apps/web](apps/web) | Next.js Web application, APIs, local state and operational scripts |
| [apps/clipper-chrome](apps/clipper-chrome/README.md), [apps/clipper-safari](apps/clipper-safari/README.md) | Browser capture clients |
| [apps/bot-telegram](apps/bot-telegram) | Telegram integration |
| [apps/knowledge-mcp](apps/knowledge-mcp/README.md) | Knowledge MCP workspace |
| [packages](packages) | Domain, Life Horizon, SDK and prompt-kit packages |
| [supabase](supabase) | Versioned migrations and database contracts |
| [scripts](scripts) | Workspace governance, generated assets and validation |
| [docs](docs/README.md) | Current entry points, subsystem contracts and historical records |
| [archive](archive) | Historical prototypes and source mirrors; not the default development source |

## Development checks

```bash
npm run ci:workspace                 # Workspace governance and shared packages
npm run test:web                     # Web unit and contract tests
node --test apps/web/scripts/test-ima-import-plan.mjs apps/web/scripts/test-capture-delivery.mjs
npm run build --workspace human-calendar
```

Database/browser integration tests use disposable PostgreSQL 17 at `127.0.0.1:55439` and Playwright. See the [knowledge validation guide](docs/knowledge-implementation/README.md) and [CI workflow](.github/workflows/knowledge-reader.yml). Never point these harnesses at an application database.

## Working on the repository

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Use this repository for active development. Legacy sync commands are migration utilities, not a routine update step; the `:force` variants can overwrite current work. Preserve generated-asset ownership and original Vault notes. Plans, successful tests, merged commits and deployed releases are distinct evidence states.

The latest automation contracts are [IMA preflight](apps/web/docs/ima-import-automation.md) and [durable capture delivery](apps/web/docs/capture-delivery.md). The latter documents server-first rollout, error classes and recovery of old checkpoints without changing event IDs.

## Handoffs and documentation maintenance

- [PA → Brain S1](docs/handoffs/pa-brain-s1/README.md) and [PA Reader / Brain S3](docs/handoffs/pa-brain-s3/README.md).
- [S4 entry conditions](docs/handoffs/pa-brain-s3/HANDOFF-S4.md): local synthetic verification is not evidence of completed Alpha production integration.
- [Complete documentation catalog](docs/CATALOG.md) and [historical bootstrap README](docs/migration/BOOTSTRAP_README.md).

With osstack installed separately, run `osstack neat --all --format json` to audit recognized documentation and instruction surfaces. This does not replace link checks or feature verification.

Reading recommender W2/W3 source delivery and rollout gates: [handoff](docs/handoffs/brain-reading-loop/README.md). Not enabled in production.
