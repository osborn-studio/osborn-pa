# 25 Project Priority Matrix Design

Status: Draft
Date: 2026-05-17
Owner: OSBORN PA Life OS

## Summary

The current project management module should be repositioned from detailed
project execution into a macro project portfolio and stakeholder judgment
surface.

The recommended product is a **Project Priority Matrix** based on the
important/urgent distinction from *The 7 Habits of Highly Effective People*.
Users enter or import projects, drag each project on a two-axis canvas, and get
an automatically generated priority table. The module should answer:

- Which projects deserve direct executive attention now?
- Which high-value projects need scheduled protection before they become
  urgent?
- Which noisy stakeholder demands should be delegated, contained, or batched?
- Which projects should be parked, archived, or reviewed less often?

It should not become a detailed task tracker. Detailed execution, code-level
project management, and issue-level progress tracking belong to dedicated
agents or existing Goal/Calendar surfaces.

## External Research Notes

The product should reuse proven patterns instead of inventing a bespoke system.

- [Eisengrid](https://eisengrid.com/) validates a useful pattern: matrix view
  for priority judgment, Kanban view for execution state, and one shared source
  of truth. It also introduces expiry/retirement for work that loses value over
  time.
- [Craft Priority Matrix](https://www.craft.do/app-templates/priority-matrix)
  provides an open-source React + TypeScript template for an Eisenhower-style
  matrix. It is useful as UI/reference material, but its Craft workspace backend
  should not become OSBORN PA's storage layer.
- [Mission Control](https://github.com/MeisnerDan/mission-control) is an
  agent-first open-source command center with Eisenhower, Kanban, goal
  hierarchy, brain dump, and agent delegation. Its AGPL license makes direct
  code reuse risky for proprietary OSBORN PA work, but the product pattern is
  highly relevant: humans decide priority; agents execute bounded work.
- [Your Washington impact/feasibility matrix guide](https://your.wa.gov/cx-resources/impact-feasibility-matrix/)
  reinforces three implementation basics: define criteria clearly, make the
  exercise collaborative, and keep the matrix visual.
- [Miro's impact/urgency matrix guide](https://miro.com/strategic-planning/impact-urgency-matrix/)
  frames urgency as time sensitivity and impact as strategic value, and treats
  priority as the combined result of both dimensions.
- [dnd kit](https://dndkit.com/) is the preferred drag interaction library if
  the implementation needs accessible, robust drag/drop behavior. It already
  supplies draggable, droppable, sensor, and overlay primitives.
- [React Flow](https://reactflow.dev/learn/concepts/the-viewport) should only be
  considered if the matrix later needs Figma-like pan/zoom, multi-select, or
  node relationships. It is likely too heavy for the first version.

Conclusion: copy the mature product pattern, not the full product. OSBORN PA
needs a portfolio judgment surface, not another generic Eisenhower to-do app.

## CEO Review

### Reasonableness

The requirement is strategically sound. The current module is low-use because
it appears to compete with richer execution systems while not giving a sharper
executive decision. A 2-D priority matrix gives the module a clearer reason to
exist: it becomes the place to decide **attention allocation** across major
projects and stakeholders.

### Scope Posture

Use **selective expansion**:

- Hold the requested scope: project name input, draggable matrix, generated
  table, dynamic priority evolution.
- Add only the parts needed to make it useful over time: review cadence,
  stakeholder heat, and priority history.
- Do not expand into full Gantt, subtasks, dependencies, budgets, or issue
  tracking.

### Product Principle

This module should optimize for **executive clarity per minute**, not for
project-management completeness.

The homepage/navigation label should shift from generic "Project" or "Gantt" to
something like:

- Project Matrix
- Priority Map
- Stakeholder Map
- 要事矩阵

The best Chinese product label for OSBORN PA is likely **要事矩阵** because it
connects directly to "要事第一" and avoids sounding like another heavy PM tool.

## Engineering Review

### Architecture Boundary

The module belongs to Life OS, but it should not merge into Goal Skill,
Calendar Skill, or Knowledge Reader internals.

Recommended ownership:

- Project Priority Matrix owns portfolio-level project records, matrix
  coordinates, priority score, stakeholder metadata, and review history.
- Goal Skill owns personal goals, milestones, action items, completion,
  achievement, and archive.
- Calendar Skill owns events, tasks, time blocks, and scheduling.
- Future Project Agent owns code-level execution, issue progress, CI/PR status,
  and detailed project reports.
- OSBORN PA Shell composes these surfaces and routes deep links.

### Data Model

Initial record shape:

```ts
type ProjectPriorityItem = {
  id: string;
  title: string;
  status: "active" | "watch" | "parked" | "archived";
  importanceManual: number; // 0-100, x or y coordinate depending UI choice
  urgencyManual: number; // 0-100
  importanceRationale?: string;
  urgencyRationale?: string;
  stakeholders: Array<{
    name: string;
    role?: string;
    influence?: number; // 0-100
    sentiment?: "supportive" | "neutral" | "blocked" | "unknown";
    nextTouchpointAt?: string;
  }>;
  dueAt?: string;
  nextReviewAt?: string;
  reviewCadenceDays?: number;
  lastReviewedAt?: string;
  dynamicUrgency: number; // derived
  priorityScore: number; // derived
  priorityTier: "P0" | "P1" | "P2" | "P3";
  quadrant:
    | "important_urgent"
    | "important_not_urgent"
    | "not_important_urgent"
    | "not_important_not_urgent";
  links?: {
    goals?: string[];
    calendarEvents?: string[];
    knowledgeRecords?: string[];
    agents?: string[];
  };
};
```

The manual coordinates are user intent. Derived values may change over time,
but the system should preserve the original human placement and explain any
movement.

### Priority Model

Use "importance first, urgency second" scoring:

```text
dynamicUrgency =
  clamp(
    urgencyManual
    + deadlinePressure
    + stakeholderHeat
    + staleReviewPressure
    - cooldown,
    0,
    100
  )

priorityScore =
  0.62 * importanceManual
  + 0.28 * dynamicUrgency
  + 0.10 * stakeholderHeat
```

Rationale:

- Importance remains the dominant signal, matching "put first things first".
- Urgency can rise as deadlines, stakeholder risk, or stale reviews accumulate.
- Stakeholder heat matters, but should not let other people's urgency dominate
  strategic value.

Manual pins should override score movement:

- `pinnedQuadrant`: the project stays visually where the user placed it.
- `pinnedPriorityTier`: the project keeps its P tier until the next manual
  review.
- The system can still show "pressure rising" badges without moving the item.

### Matrix UX

Canvas requirements:

- 2-D matrix with Importance on one axis and Urgency on the other.
- Draggable project chips/bubbles.
- Optional 4x4 grid mode after the first version, inspired by products that
  refine Eisenhower into more granular A1-D4 zones.
- Generated table below or beside the matrix with columns:
  - Project
  - Importance
  - Urgency
  - Priority
  - Quadrant
  - Rationale
  - Next review
  - Stakeholder next action
- Clicking a project opens a compact details panel, not a full task editor.
- Table edits and matrix drags must update the same source record.

Recommended quadrant labels:

| Quadrant | Meaning | Product Action |
| --- | --- | --- |
| Important + Urgent | Direct attention now | P0, protect calendar time |
| Important + Not Urgent | Strategic asset | P1, schedule review and next milestone |
| Not Important + Urgent | Stakeholder noise or operational pressure | P2, delegate/contain/batch |
| Not Important + Not Urgent | Low leverage | P3, park/archive/review later |

### Dynamic Evolution

Priority should evolve through scheduled recalculation, not magical AI drift.

Triggers:

- Beijing day boundary.
- Due date approaching.
- Review cadence missed.
- Stakeholder next touchpoint overdue.
- Linked goal/event state changes.
- Manual refresh from the UI.

Every automatic change should create a short history entry:

```text
2026-05-17 09:00 Asia/Shanghai
dynamic urgency 42 -> 58
reason: next review overdue by 4 days; stakeholder touchpoint due tomorrow
manual coordinates unchanged
```

### Reuse Plan

Use existing libraries where they fit:

- Use `@dnd-kit/core` for drag sensors, keyboard/touch support, and drag
  overlays if implementing with DOM/SVG project chips.
- Use simple SVG or CSS grid for the first matrix; the data volume is small and
  does not need a full charting engine.
- Consider React Flow only for a later relationship-map mode with pan/zoom and
  linked stakeholder/project nodes.
- Do not adopt Craft as backend.
- Do not copy AGPL code from Mission Control into OSBORN PA unless licensing is
  intentionally accepted.

### Migration From Current Gantt

The current `GanttView` and `apps/web/data/projects.json` should not be deleted
immediately. They can become one of three things:

1. A secondary "detail/timeline" tab for a selected project.
2. A demo importer that converts phases/tasks into one portfolio project plus
   optional milestones.
3. Historical sample data while the new matrix stabilizes.

The first implementation should not extend the existing Gantt component into a
large planning suite. That would preserve the current low-use problem.

## Initial Implementation Plan

1. Add a Project Priority Matrix route or mode reachable from the current
   project button.
2. Create a small local repository/service for project priority records, using
   the same local-first patterns already used elsewhere in Life OS where
   practical.
3. Build the matrix with add-project input, draggable chips, quadrant labels,
   and a generated table.
4. Add deterministic scoring and quadrant/tier derivation.
5. Add review cadence and history entries for dynamic recalculation.
6. Add links to Goal/Calendar/Knowledge records without importing their
   internal data models.
7. Keep Gantt as secondary until usage proves it still deserves a place.

## Open Questions

These can be answered incrementally before implementation:

1. Should the matrix axis be `x = urgency, y = importance`, or the reverse?
2. Should the default visual be 2x2, 4x4, or continuous scatter with quadrant
   shading?
3. What is the Chinese UI label: `要事矩阵`, `项目优先级`, `项目雷达`, or another
   name?
4. Should project bubbles show stakeholder initials, priority tier, or next
   review date by default?
5. Which projects should seed the first version: existing Gantt data, Notion
   projects, Goal Skill records, manual input, or all of these?
6. Should importance be purely manual, or can AI recommend it based on value
   alignment?
7. Should urgency auto-rise from due date alone, or only when a project has a
   declared due date/review cadence?
8. How aggressive should stale-review pressure be?
9. Which stakeholders matter most in the first version: family, business
   partners, investors, clients, agents, or all?
10. Should low-importance/high-urgency projects create delegation suggestions
    automatically?
11. Should P0 projects automatically suggest calendar protection blocks?
12. Should every project require a next review date?
13. Should priority history be visible in the UI or only available in details?
14. Should mobile support drag, or should it use tap-to-classify and voice
    input?
15. Should the future code-level Project Agent write back summary pressure to
    this matrix?

## Non-Goals

- No browser-owned vault or Obsidian path logic.
- No detailed task dependency management in this module.
- No code-level issue tracking in this module.
- No automatic deletion of low-priority projects without user review.
- No schema churn in Goal/Calendar/Knowledge modules just to support the
  matrix.

## Success Criteria

- The user can add a project and place it on the matrix in under 10 seconds.
- The generated table clearly shows importance, urgency, priority, quadrant,
  and next review.
- The module makes at least one weekly executive decision easier: protect,
  schedule, delegate, park, or archive.
- Dynamic priority changes are explainable and reversible.
- Goal/Calendar links are additive and do not collapse module ownership.
- The module feels worth opening even when no detailed project tasks are being
  updated.
