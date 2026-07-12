# Closed Loop Contract

> Repo: osborn-pa (core_product)

## Product/Repo Purpose
OSBORN PA — a personal AI operating system evolving from a Chinese Life OS into a
three-layer knowledge system: capture clients (Safari/Chrome clippers, Telegram
bot), the PA Cloud canonical layer (`apps/web`, Next.js — ingest, canonical IDs,
dedupe, summaries, tags, history, sync contracts), and a local PKM materializer
that writes durable Markdown into an Obsidian vault. Monorepo with `apps/web`,
`apps/bot-telegram`, `apps/clipper-chrome`, `apps/clipper-safari`, and shared
`packages/{domain,sdk,prompt-kit}`. See `AGENTS.md` for the canonical
architecture rule (PA Cloud is the memory authority; Obsidian is the durable
local surface).

## Inputs
_What the loop consumes._
- Owner goals and approved product specs (`docs/`, future `docs/specs/`).
- The current `main` baseline and open PRs/CI on GitHub (`gilosbornhello/osborn-pa`).
- Captured knowledge from clipper clients and the Telegram bot into PA Cloud.

## Judgments
_What quality means here._
- The single CI-equivalent gate passes: `npm run ci:all`.
- Governance/workspace invariants hold (generated-artifact integrity, workspace
  report, sync policy, read-only guards, workflow integrity).
- Canonical ingest contract (`/api/knowledge-save`) stays backward compatible;
  clipper bundles publish and verify against production.
- Multi-tenant auth / Supabase tenant isolation is not regressed.

## Actions
_What the loop may do._
- Under policy `mode: propose`: create branches/worktrees and open PRs; never
  auto-apply (`auto_apply: false`).
- Auto-changeable categories (still proposed, owner merges): `docs`, `tests`,
  `lint`. All `source`, `dependencies`, `ci`, `database_migrations`, and
  `production_deploy` changes require approval. `secrets`, `destructive_git`,
  and `unreviewed_external_actions` are forbidden.
- Branch convention: `claude/<slice>` for implementation; `codex/product-audit-*`
  for spec PRs (Doc 16 §8). Never push directly to `main`.

## Verification
- `npm run ci:all`

Notes: `ci:all` = `ci:workspace` (governance + shared package tests) plus web,
bot, clipper, and safari-clipper suites — it subsumes `ci:governance` and
`ci:workspace`, and mirrors `.github/workflows/monorepo-health.yml`. The
`test:bot` leg requires Python `pytest` + `apps/bot-telegram/requirements.txt`
installed (CI installs them first). Deployable-app build:
`npm run build --workspace human-calendar` (Vercel `next build` from `apps/web`).

## Deploy Reality
`apps/web` deploys to Vercel (framework nextjs, project root `apps/web`).
Current live production host is `https://humaner.me`; `osbornpa.com` is the
Doc 16 target domain, not yet the live host as of `main @ 1c6331e`. Production
deploys and DB migrations are owner-gated (`requires_approval`). Smoke checks
and the Vercel deploy runbook live in `docs/osborn-pa-cloud/13_RUNBOOK.md`.

## Feedback Assets
_Eval cases, pitfall lessons, knowledge memories, and runbook notes distilled from failed runs._

## Improvement Proposals
_Risk-rated changes derived from feedback assets (eval/test/docs = low, prompt/skill = medium, policy = high)._

## Self-Update Gates
- Low-risk changes may auto-apply only after deterministic gates pass.
- Prompt/skill changes require human approval.
- Policy/routing/evaluator changes require human approval and an anchor-case check.

## Human Approval Boundaries
- No destructive or irreversible action without human approval.
- No evaluator promotion without anchor cases.
- Owner approves production deploys, DB migrations, dependency/CI changes, and
  any product-scope change.

## Metrics
_Loop success rate, cost, and domain outcome metrics._

## Evaluator Epochs
_Each evaluator version is frozen inside an epoch; challengers must beat the incumbent on anchor cases before promotion._

## Anchor Cases
_Human-reviewed reference cases used to keep evaluators honest._

## Adversarial Cases
_Cases where an evaluator disagreed with a human verdict._
