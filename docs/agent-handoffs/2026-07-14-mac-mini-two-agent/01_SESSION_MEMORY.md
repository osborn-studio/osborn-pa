---
memory_type: accepted_decisions_and_verified_state
as_of: 2026-07-14
canonical_repository: gilosbornhello/osborn-pa
canonical_branch: codex/knowledge-to-action
---

# Session Memory

This file preserves accepted decisions and verified state. It is not a full
conversation transcript, not a substitute for either canonical plan, and not
permission to reinterpret settled product boundaries.

## Product Thesis

OSBORN PA has two primary product loops.

### Execution Line

`Today -> choose priorities -> schedule -> complete -> review`

The main objects are Workspace, Goal, Calendar, the combined priority/important
matrix, and completion review. The purpose is to answer what should be done
today, this week, and in the current stage.

### Cognition Line

`capture knowledge -> PA Cloud -> Obsidian/llm-wiki -> review -> action`

The main objects are Knowledge, llm-wiki corpus, Strategic Radar signals and
evidence, Goals, Projects, and action items. The purpose is to turn reading and
observations into judgments and action instead of ending at clipping.

The original break in this loop came from capturing mainly through Tencent IMA
while the OSBORN PA clipper path was separate. Saved IMA material had no reliable
next step.

## Canonical Knowledge Architecture

The accepted invariant is:

> PA Cloud is the canonical memory authority. Obsidian is the durable local
> knowledge surface.

Capture clients such as Safari, Chrome, Telegram, WeChat, web clipper, and IMA
adapters stay thin. They do not own canonical IDs, dedupe behavior, vault path
policy, or LLM provider settings.

PA Cloud owns canonical identity, URL normalization, external identity,
dedupe, enrichment, history, lifecycle, review state, action links, and path
contracts. The Mac mini materializer consumes canonical records and writes
idempotent Markdown with provenance into Obsidian. llm-wiki can later archive,
index, and layer those notes.

Deleting or renaming an Obsidian note must never delete the PA Cloud record.

## Knowledge and Action Boundaries

- Knowledge Reader is not merely a reading list. It is the entrance to corpus,
  judgment, and action.
- A significant article can first become a Goal. Work that cannot be completed
  in one day becomes a Project.
- Strategic Radar is project-level signal and evidence. Until its own durable
  repository exists, `create_radar_signal` records a durable candidate in the
  knowledge decision snapshot.
- Important reading may remain a read-later task or Goal rather than becoming a
  Project.
- IMA folder structure and source path may be preserved as provenance, but the
  capture adapter may not choose the Obsidian canonical path.

## Review Model

There is one Review Center entry with two distinct lanes:

- Execution review: completion, schedule, priority, and operating decisions.
- Knowledge review: corpus, Goal, Calendar, Radar candidate, archive, snooze,
  and dismiss decisions.

The lanes may share a page and history, but are visually and behaviorally
separate. Review is a unified system entry, not a fourth primary product
navigation item.

Timeline is a factual event stream. Journal is an AI-generated, user-editable
narrative derived from events and review summaries. Journal does not own review
decisions and must retain a deterministic fallback when LLM refinement fails.

Product metrics operate on event metadata and never select private article
content. The first key metric is capture-to-action conversion within seven
days.

## OSBORN PA Navigation Direction

The preferred primary product entries are:

1. Workspace
2. Priority and important matrix
3. Knowledge

Goal and Calendar remain central execution objects within Workspace. Review is
reachable contextually and through a unified review entry without competing for
primary navigation.

## Product Portfolio Decisions

The products are not one flat app suite. They have two maps.

### Capability Supply Chain

`osstack -> Osborn Hub -> Osborn Model -> vertical products -> feedback -> osstack`

- osstack is the CLI-first software and agent production system.
- Osborn Hub is the authoritative registry, governance, versioning, and
  distribution warehouse for Skills and Agents.
- Osborn Model is the discovery, experience, composition, and runtime surface.
- OSBORN PA, Osborn Alpha, OSCut, OSEdit, iHiking, and iDiving are vertical
  products that consume capabilities and generate real-world feedback.

osstack is not an OSBORN PA life module and does not require an OSBORN PA
dashboard. If an operations cockpit exists, it remains an operations surface,
not a primary PA navigation item.

### Market and Brand Architecture

The accepted brand direction is a mixed endorsement architecture. Professional
and platform products can use an Osborn prefix; consumer `i*.me` products may
remain independent with light endorsement. `os` and `osborn` are useful
prefixes, not assumptions that every product shares one database or one UI.

Only account, entitlement, capability identifiers, runtime protocols, security,
audit, and explicitly consented integrations should be shared by default.
Personal knowledge, investment portfolios, media projects, location data, and
customer code remain product-bounded.

## Phase 1 Implementation State

The Knowledge-to-Action vertical slice was implemented on
`codex/knowledge-to-action` in focused commits:

- `e748aef` lifecycle contracts and migration foundation
- `93deba8` external capture provenance
- `b77dd1d` review and activity repositories
- `53cfc81` canonical save to review queue
- `0268e9d` thin IMA adapter
- `338a05d` knowledge actionization
- `18758fd` materializer lifecycle provenance
- `a04b9e4` unified Review Center
- `61eecf7` source-path compatibility correction
- `4ef6f2e` Timeline, Journal, and product metrics
- `2eb2f75` operations and verification documentation
- `fd0ae44` status-event ownership hardening
- `13932d3` authenticated RLS service operations

The RLS correction is important: browser Review, Timeline, Journal, Actionize,
and Metrics calls use a validated Supabase session. Trusted integrations may
use private server credentials mapped to an owner. RLS-protected orchestration
uses `SUPABASE_SERVICE_ROLE_KEY` only on the server and still scopes repository
operations by `user_id`. The new UI does not rely on a public inbox token for
these endpoints.

The handoff design was accepted in `bb4ee22`; its executable plan was added in
`4a164ff`. The branch may contain later descendant commits when this package is
executed.

## Verified Evidence

Local osstack gates passed targeted Knowledge-to-Action tests, the full web test
suite, production builds, and clean-diff checks. Desktop and mobile Review
Center interaction was exercised with controlled APIs; `add_to_corpus` and
execution snooze produced the expected requests, and a 390-pixel viewport had
no horizontal overflow.

The Mac mini later ran the general OSBORN PA operations runbook on branch
`feat/osborn-money-entry`: repository doctor, shared/bot/clipper/Safari tests,
1,368 web tests, governance, production build, Safari bundle consistency, and
public smoke checks passed. A local workspace dependency required `npm install`
before the web suite passed. That run did not validate this feature branch.

## Evidence Still Required on Mac mini

The following are not satisfied by the general runbook result:

- pull and verify the latest `codex/knowledge-to-action` descendant;
- identify whether migrations `0011` and `0012` are already applied;
- verify private service-role configuration without exposing its value;
- import the same IMA fixture twice against the intended environment;
- prove one canonical record and one open Review item before decision;
- actionize the item and prove lifecycle, link, and activity-event state;
- run the Obsidian materializer and inspect additive frontmatter;
- prove PA Cloud survives local note deletion or rename;
- perform authenticated Review, Timeline, Journal, and production smoke checks;
- record the deployed commit and rollback point.

These checks are Phase 1 work, not reasons to redesign the accepted product.

## Known Operational Risks

- The main MacBook worktree is dirty and diverged; do not merge into it
  automatically.
- osstack task-queue discovery can include unrelated tracked tasks. Use explicit
  daemon tasks or an isolated queue worktree.
- The running osstack must not modify itself during Phase 2.
- External systems may already contain partial migration or deployment state.
  Inspect before retrying state-changing operations.
- Never put credentials or private article content in this package or osstack
  evidence.
