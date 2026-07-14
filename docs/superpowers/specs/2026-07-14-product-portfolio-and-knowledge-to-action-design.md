# Product Portfolio and Knowledge-to-Action Design

**Date:** 2026-07-14  
**Status:** Approved in product-design review  
**Scope:** Product portfolio, capability supply chain, OSBORN PA Knowledge-to-Action, governance, commercialization, and 12-18 month sequencing

## 1. Executive Summary

The product portfolio is not a flat collection of apps. It has two distinct maps:

1. A capability supply chain that produces, governs, distributes, and runs reusable AI capabilities.
2. A market portfolio in which independent products sell outcomes to distinct users.

The portfolio will use a dual-engine operating model:

- `osstack` is the B2B engine. It helps AI studios and software delivery teams complete auditable work and convert repeated delivery knowledge into reusable assets.
- OSBORN PA is the 2C/prosumer engine. It helps AI-native founders and independent professionals turn knowledge into judgment and action.
- `osbornhub` and `osbornmodel` form a shared capability core. They are built only as real supply and demand from the two engines require them.
- OsbornAlpha, OSCut, and OSEdit remain incubating professional products.
- iHiking and iDiving remain independent 2C businesses outside this integration scope.

`Osborn` and `OS` are historical product-name prefixes, not the portfolio's master brand. A future corporate or umbrella brand is intentionally deferred.

## 2. Product Portfolio Architecture

```mermaid
flowchart TB
    S["B2B engine<br/>osstack"] -->|Produces reusable capabilities| CORE["Shared capability core<br/>osbornhub + osbornmodel"]
    P["2C / prosumer engine<br/>OSBORN PA"] -->|Creates demand and outcome feedback| CORE
    CORE -->|Packages and runtime| P
    CORE -->|Private assets and publishing| S
    CORE -.Mature supply.-> A["OsbornAlpha"]
    CORE -.Mature supply.-> C["OSCut / OSEdit"]
    CORE -.Open protocol.-> T["Third-party products"]
```

### 2.1 Portfolio rules

- Each product owns its users, roadmap, business model, and domain data.
- Hub/Model is a shared capability core, not a portfolio portal.
- OSBORN PA does not embed osstack or manage software-development agents.
- PA consumes released capabilities through public Hub/Model contracts and submits privacy-safe outcome feedback.
- A shared capability is extracted only when at least two products need it or an external customer requirement is confirmed.
- Existing code, a domain, or a prototype does not qualify a project as a validated product.
- Each product measures revenue, cost, activation, and retention independently.

### 2.2 Investment stages

| Stage | Products | Investment rule |
|---|---|---|
| Core engines | osstack, OSBORN PA | Receive primary product and engineering focus |
| Enabling infrastructure | osbornhub, osbornmodel | Build only capabilities required by current engines or confirmed customers |
| Incubation | OsbornAlpha, OSCut, OSEdit | Validate a narrow ICP and repeated usage before growth investment |
| Independent long-term businesses | iHiking, iDiving | Operate outside this platform-integration roadmap |

## 3. Capability Supply Chain

```mermaid
flowchart LR
    R["Project repository<br/>Working source"] --> C["Reusable candidate"]
    C --> V["Standardize and verify<br/>Package spec / eval / security"]
    V --> G{"Release gate"}
    G -->|Pass| H["osbornhub<br/>Immutable release"]
    G -->|Return| R
    H --> M["osbornmodel<br/>Try / compose / run"]
    M --> E["Embedded vertical product"]
    E --> F["Outcome and failure signals"]
    F --> C
```

### 3.1 Asset model

Hub is a layered capability registry, not a general file store.

- First-class assets: Skill, Agent, Pack.
- Runtime dependencies: MCP, Workflow, scripts, model configuration, and permission requirements.
- Content attachments: prompts, templates, references, and examples.
- Governance evidence: evals, scores, security review, license, provenance, and changelog.

Every first-class asset must be installable, versioned, evaluable, upgradeable, and distributable.

### 3.2 Dual authority

- The project repository is authoritative for working source.
- Hub is authoritative for released identity, immutable artifacts, verification evidence, and distribution.
- A published version is never modified in place. It can be superseded, deprecated, or withdrawn.
- Forks, transfers, and republishing preserve provenance.

### 3.3 Open ecosystem

- Any producer may publish through the Hub Package Spec.
- osstack is the deeply integrated official factory for discovery, standardization, evaluation, repair, and release, but it is not mandatory.
- Codex, Claude Code, enterprise tooling, and third-party developers can create candidates.
- Hub competes on standards, trust, governance, and distribution rather than forced coupling.

### 3.4 Release gates

Assets advance through:

`draft -> team -> client -> commercial -> embedded`

Each gate increases requirements for eval coverage, security review, licensing, support responsibility, and compatibility guarantees.

## 4. Hub and Model Product Boundary

Hub and Model are two product surfaces over one capability platform.

### 4.1 Hub Console

- Publisher and organization administration.
- Asset identity, versions, provenance, and release gates.
- Private namespaces, entitlements, policy, and distribution.
- Security, evaluation, and lifecycle governance.

### 4.2 Model Studio and Runtime

- Discovery, trial, configuration, and composition.
- Reliable single-Skill execution first.
- Verified Agent, Workflow, and Pack execution second.
- Runtime API/SDK for embedding mature capabilities into vertical products.
- Version locking, permission checks, audit, and rollback.

Hub and Model share account, catalog, entitlements, billing, and asset details. Their interfaces remain distinct because governance and capability consumption are different jobs.

Vertical products may embed Model Runtime without forcing users to leave their current workflow. The same capability may also be tried directly in Model Studio. No vertical product may call an unpublished or hidden capability outside the public runtime contract.

## 5. Identity, Ownership, and Client Rights

### 5.1 Namespaces

- Individuals own personal experiments and private assets.
- Organizations own team, client, and commercial assets.
- B2B work defaults to an organization namespace.
- Assets support fork, transfer, promotion, and contribution history.
- Organization assets remain with the organization when a member leaves.

### 5.2 Client-project intellectual property

- Client data, business rules, and client-specific implementation remain in the client space.
- General frameworks, public dependencies, and reusable methods may remain with the delivery organization when contracts permit.
- Extracting a general Skill from a client project requires redaction, provenance, reuse-right verification, and human approval.
- Manifests record owner namespace, source project, data classification, client restrictions, reuse rights, redaction review, and release scope.

## 6. Data, Feedback, and Deployment

### 6.1 Tiered feedback

- Default feedback includes success, latency, cost, error category, adoption, edit, undo, and completion signals.
- Raw PA knowledge, Alpha portfolio data, client code, and Cut/Edit files do not leave their product boundary by default.
- Redacted examples are contributed to evals only after explicit authorization.
- Enterprises may disable feedback, use private feedback, or self-host it.
- Asset scoring distinguishes laboratory evals, real-world outcome signals, and human review.

### 6.2 Hybrid enterprise architecture

- Cloud control plane: account, catalog, entitlement, version index, subscription, and non-sensitive telemetry.
- Private execution plane: code, client data, model credentials, agent execution, and private assets.
- Execution may run on a local device, customer VPC, or self-hosted runner.
- Higher tiers may use a private control plane or fully offline operation.

### 6.3 Audit event

The common audit model answers:

> Who used which version, with what permission, against what data classification, at what time, and with what result?

Audit metadata must remain useful without copying the protected payload.

## 7. Commercial Model

### 7.1 osstack initial customer

The first B2B ICP is a 3-30 person AI studio or technical service team that:

- Uses multiple coding agents.
- Delivers several client projects in parallel.
- Needs visible lifecycle gates and responsibility.
- Has started accumulating internal Skills but lacks governance and reuse.

osstack activation is an auditable software delivery. Retention comes from turning delivery experience into assets that are reused in later projects.

### 7.2 B2B packaging

The initial commercial offer is a monthly Team subscription with clearly stated service limits. It may include:

- Team seats and concurrent runners.
- A Private Hub organization space.
- A Model Runtime allowance.
- Standard lifecycle and quality gates.
- Onboarding, initial asset organization, workflow templates, health checks, upgrades, and baseline support.

Private deployment, migration, custom agents, excess runtime, and commercial Skill licensing are charged separately. Repeated service work must be converted into templates, Skills, or automation so the business does not remain a custom consultancy.

osstack remains independently purchasable. It can also be bundled with Private Hub and Model Runtime as an end-to-end enterprise suite.

### 7.3 OSBORN PA initial customer and narrative

The first PA customer is an AI-native founder, independent professional, or small-team leader who:

- Runs multiple goals and projects.
- Uses several AI agents frequently.
- Has high knowledge intake through tools such as IMA, Obsidian, Telegram, and Feishu.
- Needs proactive conversion of information into decisions and action.

PA enters the market as Knowledge-to-Action and expands toward a Personal CEO Operating System. Agents are an implementation mechanism, not the lead marketing claim.

- Activation moment: PA discovers that saved knowledge relates to an active goal and proposes a useful action.
- Retention moment: a weekly review proves which knowledge changed a judgment, goal, project, or completed action.

## 8. OSBORN PA Product Design

### 8.1 Primary navigation

PA has three primary entries:

1. Workspace: Goal, Calendar, Today, current projects, and execution state.
2. Priority: separate canvases for goal/task and project/direction priority; weekly review shows their connection.
3. Knowledge: read-later, reading, llm-wiki corpus, knowledge relationships, and actionization state.

Goal and Calendar retain addressable routes but live conceptually within Workspace.

### 8.2 Two product loops

Execution loop:

`Today -> choose focus -> schedule -> complete -> execution review -> Today`

Knowledge loop:

`capture -> PA Cloud canonicalization -> Obsidian/llm-wiki -> knowledge review -> Goal/Project/Radar/Calendar -> Today`

### 8.3 Knowledge system boundary

- IMA, web, Telegram, and Feishu are upstream capture sources.
- `/api/knowledge-save` remains the canonical PA Cloud ingest endpoint.
- PA Cloud owns canonical IDs, URL normalization, dedupe, history, enrichment, canonical path policy, and materialization state.
- Obsidian is a durable local knowledge surface, not the canonical identity or sole dedupe authority.
- Capture clients stay thin and do not own vault paths, dedupe semantics, or LLM configuration.
- Materialization is idempotent and writes human-readable Markdown with additive frontmatter and stable canonical IDs.
- IMA directory structure may be preserved during materialization.

Knowledge items have explicit states such as read later, read, corpus-ready, pending judgment, actionized, and archived. Strategic Radar owns signals, evidence, risks, opportunities, and directional judgments; it does not own article reading.

Actionization decisions follow these defaults:

- Read or retain only: Knowledge.
- One-day action: Goal/Task.
- Multi-step work: Project.
- External trend, opportunity, risk, or strategic direction: Radar signal/evidence.

### 8.4 Review Center

`/review` is a unified cross-system entry but not a fourth primary navigation item.

- Pending decisions: Review Queue grouped by execution and knowledge.
- Daily execution review: completion, plan deviation, time use, and tomorrow adjustment.
- Knowledge review: corpus, Radar, Goal, Project, Calendar, or archive decision.
- Weekly review: project/direction to goal/task alignment and progress across both product loops.
- History: review conclusions, decision changes, and generated journal entries.

Review concepts remain distinct:

- Review Center: the workspace and entry.
- Review Queue: items waiting for judgment.
- Review Session: a bounded guided review.
- Journal: a narrative artifact generated after review.

### 8.5 Reminder policy

- High-value items strongly related to an active goal may interrupt immediately.
- Aging items or items approaching an action window enter Today.
- Ordinary knowledge enters a daily digest or weekly review.
- Reliable automated processing runs without interruption and leaves only decisions that require the user.

### 8.6 Personal Event Timeline and Journal

The timeline records knowledge, goal, schedule, agent suggestion, decision, review, and completion events. It explains where a goal came from, why PA recommended an action, and what changed.

Journal automatically turns the timeline into a daily narrative. The user may add or correct context but is not required to record a voice diary. Execution Review and Knowledge Review produce decisions; Journal preserves the story.

### 8.7 osstack boundary

osstack does not appear in PA primary navigation and PA does not provide an osstack dashboard. PA may receive an external decision card when an osstack event genuinely requires the user's action. Full run state, code permissions, release review, and asset management remain in osstack and Hub.

## 9. Delivery Sequence

### Phase 0: Evidence baseline

Instrument privacy-safe events for module use, loop completion, review response, and input channels. Produce:

- Module frequency and retention.
- Capture-to-read-to-action funnel.
- Today-to-schedule-to-complete-to-review funnel.
- Input share across IMA, web, Telegram, and Feishu.
- Human action versus automated processing ratio.

### Phase 1: PA Knowledge-to-Action

- Connect the existing Mac mini IMA automation to PA Cloud canonical ingest.
- Return canonical metadata and write it into Obsidian frontmatter.
- Refactor Knowledge Reader state and actionization.
- Add Review Queue, Knowledge Review, and tiered reminders.
- Add Personal Event Timeline and generated Journal.
- Separate Execution Review from Knowledge Review.

### Phase 2: B2B production and asset foundation

- Complete an auditable osstack delivery lifecycle.
- Define the open Hub Package Spec.
- Implement personal and organization namespaces and Private Hub.
- Implement candidate, eval, security review, and release gates.
- Support immutable Skill releases before Agent and Pack releases.

### Phase 3: Hub and Model integration

- Run a single Skill reliably in Model Runtime.
- Add permissions, version locking, audit, and rollback.
- Embed the first released capabilities into PA through the public runtime contract.
- Add verified Agent, Workflow, and Pack composition after the single-Skill path is reliable.

### Phase 4: Commercial validation

- Onboard 3-5 AI studios using the productized Team offer.
- Measure whether Private Hub, runners, and gates reduce delivery cost and rework.
- Convert repeated onboarding and support work into reusable assets.
- Expand independent Model Studio commercialization only after stable asset supply and usage demand exist.

## 10. Success Measures

### OSBORN PA

- Share of captured knowledge receiving an actionization decision within seven days.
- Share of goals and completed actions traceable to a knowledge source.
- Review reminder response and Review Session completion.
- Weekly count of knowledge items that influenced a goal, project, Radar signal, or completed action.

### osstack

- Share of tasks completing the full delivery gate sequence.
- Delivery cycle time and avoidable rework.
- Reusable candidates produced per client project.
- Cross-project asset reuse and time saved by reuse.

### Hub/Model

- Release-gate pass rate and failure reasons.
- Install and successful-run rate.
- Upgrade and rollback reliability.
- Adoption, edit, undo, and completion outcomes.
- Cost and latency per successful result.

## 11. Non-Goals

- Building a portfolio-wide portal inside OSBORN PA.
- Making osstack a graphical product solely to fit PA.
- Requiring assets to be produced by osstack before Hub publication.
- Building Hub as a generic prompt or file warehouse.
- Sharing raw domain data across products by default.
- Launching a public two-sided marketplace before verified supply and demand exist.
- Expanding all incubating products at the same time.
- Replacing Obsidian as the durable local knowledge surface.

## 12. Key Risks and Controls

| Risk | Control |
|---|---|
| Premature platform work | Require two-product reuse or confirmed external demand |
| PA becomes a module collection | Keep three primary entries and two measurable loops |
| Knowledge remains input-only | Measure seven-day actionization and knowledge-to-outcome traceability |
| Client IP leaks into reusable assets | Require classification, redaction, provenance, contract rights, and human approval |
| Agent automation becomes unauditable | Use version, permission, data-classification, and result audit events |
| Hub/Model marketplace cold start | Use osstack for supply and PA for demand before independent expansion |
| Productized service becomes consulting | Convert repeated delivery work into packages, templates, Skills, and automation |
| Cloud architecture blocks enterprise adoption | Keep sensitive execution local, in VPC, or self-hosted |

## 13. Acceptance Criteria for Planning

This design is ready for implementation planning when the plan:

- Treats PA Knowledge-to-Action and osstack/Private Hub as separate workstreams.
- Preserves PA Cloud as canonical memory authority and Obsidian as durable local surface.
- Starts PA work with event baselining and the IMA-to-canonical bridge.
- Starts platform work with a package contract and immutable Skill release path.
- Does not add an osstack dashboard or fourth PA primary navigation entry.
- Includes privacy, audit, rollback, and failure-state verification.
- Uses incremental milestones that can be evaluated independently before expanding scope.

