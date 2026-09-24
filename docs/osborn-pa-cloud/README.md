# OSBORN PA Cloud Docs

This folder preserves the OSBORN PA Cloud design collection and dated operational records. For current development and release entry points, start at the [documentation index](../README.md). Designs describe intent; individual implementation and deployment records establish what was delivered.

## Reading Order

1. [00_TERMINOLOGY_CONSISTENCY.md](00_TERMINOLOGY_CONSISTENCY.md)
2. [01_VISION.md](01_VISION.md)
3. [02_PRD.md](02_PRD.md)
4. [03_PROTOCOL_SCHEMA_DRAFT.md](03_PROTOCOL_SCHEMA_DRAFT.md)
5. [03_USER_JOURNEY_AND_USE_CASES.md](03_USER_JOURNEY_AND_USE_CASES.md)
6. [04_SYSTEM_ARCHITECTURE.md](04_SYSTEM_ARCHITECTURE.md)
7. [05_DATA_MODEL_AND_KNOWLEDGE_SCHEMA.md](05_DATA_MODEL_AND_KNOWLEDGE_SCHEMA.md)
8. [06_API_AND_MCP_CONTRACTS.md](06_API_AND_MCP_CONTRACTS.md)
9. [07_STORAGE_AND_FILE_STRUCTURE.md](07_STORAGE_AND_FILE_STRUCTURE.md)
10. [08_SECURITY_AND_PERMISSIONS.md](08_SECURITY_AND_PERMISSIONS.md)
11. [09_IMPLEMENTATION_PLAN.md](09_IMPLEMENTATION_PLAN.md)
12. [10_TASK_BREAKDOWN.md](10_TASK_BREAKDOWN.md)
13. [11_TEST_AND_EVAL_PLAN.md](11_TEST_AND_EVAL_PLAN.md)
14. [12_AGENTS_AND_SKILLS.md](12_AGENTS_AND_SKILLS.md)
15. [13_RUNBOOK.md](13_RUNBOOK.md)
16. [14_DECISIONS.md](14_DECISIONS.md)
17. [15_CHANGELOG.md](15_CHANGELOG.md)
18. [25_PROJECT_PRIORITY_MATRIX_DESIGN.md](25_PROJECT_PRIORITY_MATRIX_DESIGN.md)
19. [41_ACCOUNT_SYSTEM_RUNBOOK.md](41_ACCOUNT_SYSTEM_RUNBOOK.md)

## Source Documents

- Root product direction: `AGENTS.md`, `prd.md`, `tdd.md`
- Existing knowledge pipeline docs: `apps/web/docs/knowledge-pipeline/`
- Web design system: `apps/web/DESIGN.md`
- Client notes: `apps/clipper-chrome/README.md`, `apps/clipper-safari/README.md`
- Shared package notes: `packages/domain/README.md`, `packages/sdk/README.md`, `packages/prompt-kit/README.md`
- Migration history: `docs/migration/`

## Documentation Rules

- PA Cloud remains the canonical memory authority.
- Obsidian remains the durable local knowledge surface.
- Capture clients stay thin.
- Calendar Skill and Goal Skill are independent Life OS modules; OSBORN PA
  Shell composes them through explicit contracts.
- Docs should state decisions and trade-offs, not only describe current code.
- Add new decisions to `14_DECISIONS.md` before changing architecture.
