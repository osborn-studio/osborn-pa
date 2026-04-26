# 12 Agents and Skills

## Available Local Skill References

The following skill packs were available locally during this documentation pass:

- Agent Skills from `addyosmani/agent-skills`
  - `documentation-and-adrs`
  - `spec-driven-development`
  - `test-driven-development`
  - `using-agent-skills`
- Superpowers from `obra/superpowers`
  - `using-superpowers`
  - `writing-plans`
  - `systematic-debugging`
  - `verification-before-completion`

GStack has local project artifacts under `apps/web/.gstack/` and should be used
as a product, CEO review, engineering review, QA, and release-review reference.
The upstream repository is `garrytan/gstack`, whose visible tool set includes
Slash Office, Slash Plan CEO Review, Slash Plan Engineering Review, QA, design
review, docs, release, and related planning/review commands.

Note: newly installed Codex skills may require restarting Codex before they
appear in the session-level skill registry. Until restart, local `SKILL.md`
files can still be used as reference material, but not as first-class activated
skills.

## How to Use Skills for This Repo

- Use `spec-driven-development` for new product or architecture work.
- Use `documentation-and-adrs` whenever a boundary, schema, or API decision changes.
- Use `test-driven-development` for logic and behavior changes.
- Use `writing-plans` for multi-step implementation plans.
- Use `systematic-debugging` when Safari signing, bundle deployment, queue sync,
  or API behavior is failing.

## Skill-Backed Documentation Workflow

Use a three-pass workflow for deep OSBORN PA Cloud documentation:

1. Background interaction: collect product intent, rough diagrams, existing docs,
   code routes, runtime observations, and open questions.
2. Mutual review and Q&A: run CEO-style product review, engineering review,
   testability review, and documentation consistency review. Capture disagreements
   as ADRs instead of burying them.
3. Final synthesis: update the numbered docs, add task/test coverage, and record
   the change in `15_CHANGELOG.md`.

Recommended role mapping:

| Role | Reference Skill Pack | Purpose |
| --- | --- | --- |
| CEO/Product Review | GStack | Product direction, prioritization, user value loop. |
| Engineering Review | GStack + Agent Skills | API, data, architecture, migration boundaries. |
| Test Review | Superpowers | TDD, verification, failure reproduction, eval matrix. |
| Documentation Review | Agent Skills | ADRs, spec structure, terminology consistency. |

## Review Prompts

Use these prompts when asking agents or future sessions to critique the docs:

- Product: "Does this doc preserve the Life OS value loop, keep Calendar/Goal
  skill boundaries clear, and avoid overbuilding secondary modules?"
- Engineering: "Does this architecture keep PA Cloud canonical, Obsidian local,
  and capture clients thin?"
- Test: "Which behavior needs red-green tests before implementation?"
- Documentation: "Which term, owner, or API contract is ambiguous?"

## Capability-to-Skill Map

Do not turn business state into skills. PA Cloud remains canonical for state.
Skills should express how agents reason, review, debug, and operate each
capability domain.

| Capability Domain | Stable Contracts | Candidate Skills | Upgrade Boundary |
| --- | --- | --- | --- |
| Calendar Skill | `/calendar`, `/api/life/calendar/*`, `/api/life/events`, `/api/life/tasks` | `calendar-planner`, `time-block-reviewer`, `agenda-reviewer` | Can upgrade calendar grid, agenda, event, task, and side-panel behavior independently if contracts hold. |
| Goal Skill | `/goal`, `/api/life/goal/*`, `/api/life/goals`, `/api/life/action-items` | `goal-reviewer`, `action-decomposer`, `achievement-reviewer` | Can upgrade goal board, hierarchy, completion, achievement, and review history independently if contracts hold. |
| Morning Focus | `/api/life/priorities`, Goal Skill horizon projection | `priority-resolver`, `morning-review`, `goal-triage-reviewer` | Can upgrade ranking logic independently if it returns the same priority contract. |
| OSBORN PA Shell | `/`, `/api/life/links`, `/api/life/priorities`, `goal_event_links`, `goal_task_links` | `life-os-planner`, `shell-composition-review`, `schedule-adjuster`, `rollover-reviewer` | Can upgrade cross-skill workspace, Morning Focus, navigation, and drag/drop orchestration without merging module internals. |
| Knowledge Reader | `/api/knowledge-list`, `/api/knowledge-content`, `/api/knowledge-read`, `/api/knowledge-digest-article`, `/api/knowledge-translate`, `/api/knowledge-tts` | `reader-review`, `article-digest`, `knowledge-translate`, `review-queue-curator` | Reader UI can detach into Brain without changing capture clients. |
| Capture Edge | `/api/knowledge-save`, Safari bundle manifest, clipper diagnostics | `capture-router`, `clipper-diagnostics`, `safari-bundle-review` | Chrome, Safari, Telegram, Feishu, WeChat, and voice clients can evolve separately. |
| PA Cloud Canonical Layer | auth, canonical IDs, dedupe, repositories, response metadata | `canonical-contract-review`, `api-boundary-review` | Data model and API contracts evolve without exposing internals. |
| Knowledge Services | extraction, classify, Markdown builder, repository | `extract-debugger`, `classification-review`, `markdown-contract-review` | Services can move into packages/workers later. |
| Local Materializer | `articles_queue`, materialization state, Obsidian write contract | `materializer-debug`, `obsidian-sync-review`, `wechat-extract-recovery` | Mac mini worker can be rewritten without changing capture or reader APIs. |
| Agent Command Center | portal/agents/skills/providers/voice APIs | `agent-config-review`, `provider-routing-review` | Agent tooling can upgrade independently from Life OS and Reader. |
| Brain Adapter | Brain API, Reader, Knowledge Store, Memory, Review Queue | `brain-adapter-review`, `memory-export-review` | Future OSBORN Brain / Osbone can detach as a separate module. |

## Skill Design Rules

- A skill can guide planning, debugging, evaluation, or operation.
- A skill should call or describe stable contracts, not private implementation.
- A skill should not be the source of truth for product state.
- A skill should include verification steps when it changes behavior.
- A skill can be replaced without data migration if the underlying contract is
  stable.

## Skill Boundary Updates

Calendar Skill and Goal Skill are independent capability modules. Agents may
work on one without modifying the other's internals when the task is scoped to
that module. OSBORN PA Shell work is the place where cross-skill drag/drop,
resizable layout, and shared navigation should be wired.

When delegating work:

- Calendar workers own `/calendar`, calendar APIs, event/task/time-block models,
  and Google Calendar-quality grid interactions.
- Goal workers own `/goal`, goal card interactions, hierarchy, completion,
  achievement, archive, and review history.
- Shell workers own `/`, direct route navigation, link contract calls, and
  utility placement for Reader, Morning, project tracking, daily summary,
  Knowledge, and small AI tools.
- Morning Focus workers own the priority resolver, ranking explanation, empty
  state, refresh behavior, and mobile-compatible priority display.
- Release workers own GitHub Actions, Vercel, Safari/Chrome bundle verification,
  and production smoke checks.

## Current Skill Review Inputs

- GStack: use local `.gstack` artifacts and upstream command concepts for CEO
  review, engineering review, design review, and release-readiness thinking.
- Superpowers: use TDD, systematic debugging, verification-before-completion,
  and subagent-driven development patterns for implementation quality.
- Agent Skills: use documentation, ADR, API/interface, planning, and
  skill-boundary guidance when changing contracts.

For the Morning Focus iteration, the combined review answer is:

- Product: feasible and valuable because it restores the morning ritual as a
  daily decision surface.
- Engineering: implement as a shared resolver/API contract, not as component-only
  sorting.
- Test: cover empty state, one-priority state, three-priority state, refresh, and
  mobile navigation.

## Agent Operating Rules

- Always read `AGENTS.md` first.
- Do not collapse PA Cloud, capture clients, and Obsidian into one ownership layer.
- Do not overwrite user work or historical docs without explicit intent.
- Keep docs short enough for agents to load selectively.
- Prefer numbered docs for stable references in PRs and plans.
- Do not merge Calendar Skill and Goal Skill implementation details just because
  the shell presents them together.
- Keep deployment author identity aligned with the Vercel team before pushing
  production-triggering commits from a new machine.
