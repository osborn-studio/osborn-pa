# Goal Card Label Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add single custom labels and a large editor modal to goal cards on both Goal and Workbench surfaces.

**Architecture:** Extend the existing goal wire format with additive `labelName` and `labelColor` fields, preserving `color` as a compatibility alias. Implement the UI inside `GoalBoard.jsx` because both target surfaces already render the same component.

**Tech Stack:** Next.js 14, React 18, Vitest, Supabase canonical service, Notion legacy repository.

---

### Task 1: Contract And Data Tests

**Files:**
- Modify: `apps/web/__tests__/canonical-services.test.js`
- Modify: `packages/sdk/sdk.test.mjs`
- Create: `apps/web/__tests__/goal-label-editor.test.js`
- Modify: `apps/web/__tests__/multi-tenant-auth.test.js`

- [ ] Add failing tests for `labelName` / `labelColor` in canonical wire format, SDK payloads, migration SQL, and GoalBoard source structure.
- [ ] Run targeted tests and confirm they fail before implementation.

### Task 2: Data Layer

**Files:**
- Modify: `packages/sdk/src/index.js`
- Modify: `apps/web/app/api/lib/services/canonical-goals.js`
- Modify: `apps/web/app/api/lib/repositories/notion-goals.js`
- Create: `apps/web/scripts/migrations/0010-goal-card-labels.sql`

- [ ] Accept `labelName` / `labelColor` in create and patch payloads.
- [ ] Map Supabase rows to `labelName`, `labelColor`, and compatibility `color`.
- [ ] Write canonical `label_name` / `label_color` on create and update.
- [ ] Mirror Notion `Label` and `Color` fields additively.
- [ ] Add migration columns without touching existing tables destructively.

### Task 3: GoalBoard UI

**Files:**
- Modify: `apps/web/components/GoalBoard.jsx`
- Modify: `apps/web/components/TideCalendar.jsx`

- [ ] Add `GoalLabelChip` and `CardEditorModal`.
- [ ] Show label chip on cards and use label color for card accent when present.
- [ ] Add `编辑卡片` and `设置标签` actions to the three-dot menu.
- [ ] Wire modal save through `patchGoal` using `onPatchGoal`.
- [ ] Keep existing inline title editing and card menu actions working.

### Task 4: Verification

**Files:**
- No production file changes unless verification exposes a defect.

- [ ] Run targeted tests for SDK, canonical services, migration/schema guard, and label editor.
- [ ] Run `npm run test:web` if targeted tests pass.
- [ ] Run `git diff --check`.
