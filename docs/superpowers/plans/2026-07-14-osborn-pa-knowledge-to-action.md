# OSBORN PA Knowledge-to-Action Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn canonical knowledge captured from IMA, web, Telegram, and Feishu into durable Obsidian notes, explicit review decisions, traceable goals/actions, and daily/weekly review evidence.

**Architecture:** Keep `/api/knowledge-save` as the only canonical ingest entrypoint and add provenance and action-state metadata without changing existing `saved`, `queued`, or `duplicate` results. Add an append-only activity ledger, a generic review queue, and knowledge action links in Supabase; expose them through focused service modules and API routes. Build `/review` as a cross-system work surface while preserving Workspace, Priority, and Knowledge as the three primary navigation entries.

**Tech Stack:** Next.js 14 App Router, React 18, Supabase Postgres, Vitest, Node.js ESM, existing `@osborn-pa/domain` and `@osborn-pa/sdk`, Obsidian Markdown materializer.

---

## Scope and File Map

This plan is the first independently shippable PA increment from the approved portfolio design. It does not implement osstack, Hub, Model Runtime, project management, or a full Strategic Radar UI.

### New files

- `apps/web/scripts/migrations/0017-knowledge-action-loop.sql`: additive knowledge states, review queue, event ledger, links, review sessions, and journals.
- `apps/web/app/api/lib/repositories/review-supabase.js`: persistence for review items and sessions.
- `apps/web/app/api/lib/repositories/activity-supabase.js`: append-only activity event persistence.
- `apps/web/app/api/lib/services/review-queue.js`: review prioritization, resolution, snooze, and summaries.
- `apps/web/app/api/lib/services/knowledge-actionize.js`: corpus, goal, calendar, Radar-candidate, archive, and snooze decisions.
- `apps/web/app/api/review-queue/route.js`: list and mutate review items.
- `apps/web/app/api/knowledge-actionize/route.js`: apply one knowledge decision idempotently.
- `apps/web/app/api/timeline/route.js`: date-bounded Personal Event Timeline.
- `apps/web/app/api/journal/route.js`: create/read generated daily journal records.
- `apps/web/app/api/product-metrics/route.js`: privacy-safe funnel metrics.
- `apps/web/app/review/page.js`: unified Review Center route.
- `apps/web/components/review/ReviewQueue.jsx`: decision list grouped by execution/knowledge.
- `apps/web/components/review/ReviewActionMenu.jsx`: explicit action commands.
- `apps/web/components/review/ReviewSessionSummary.jsx`: completed-session summary.
- `apps/web/lib/review/view-model.js`: pure grouping and label helpers.
- `apps/web/scripts/import-ima-note.mjs`: thin Mac mini adapter that posts IMA exports to canonical ingest.
- `apps/web/__tests__/fixtures/ima-example.json`: stable adapter smoke fixture.
- `apps/web/__tests__/knowledge-action-contracts.test.js`
- `apps/web/__tests__/knowledge-ingest-provenance.test.js`
- `apps/web/__tests__/review-queue.service.test.js`
- `apps/web/__tests__/knowledge-actionize.service.test.js`
- `apps/web/__tests__/ima-import-adapter.test.js`
- `apps/web/__tests__/timeline-journal.test.js`
- `apps/web/__tests__/product-metrics.test.js`
- `apps/web/__tests__/review-view-model.test.js`

### Modified files

- `packages/domain/src/values.js`: IMA/Feishu channels and review/action enums.
- `packages/domain/src/schemas.js`: additive knowledge lifecycle fields.
- `packages/domain/src/index.js`: export new constants.
- `packages/sdk/src/index.js`: optional external provenance in canonical ingest payload.
- `packages/sdk/sdk.test.mjs`: backward-compatible SDK assertions.
- `apps/web/app/api/lib/knowledge/supabase.js`: external-id lookup and additive persistence fields.
- `apps/web/app/api/lib/repositories/knowledge-supabase.js`: repository methods for canonical/external lookup and lifecycle updates.
- `apps/web/app/api/lib/services/knowledge-save.js`: provenance, review creation, activity event, and richer response.
- `apps/web/app/api/lib/runtime/composition.js`: compose review, activity, and actionization services.
- `apps/web/app/api/knowledge-save/route.js`: pass request scope to the service.
- `apps/web/app/api/knowledge-read/route.js`: record read/archive events and lifecycle state.
- `apps/web/app/api/knowledge-list/route.js`: action/corpus filters and returned fields.
- `apps/web/app/api/lib/knowledge/markdown.js`: additive provenance, corpus, and action frontmatter.
- `apps/web/lib/local/materializers.js`: map canonical lifecycle fields into Markdown.
- `apps/web/scripts/sync-queue.mjs`: select new fields during materialization.
- `apps/web/app/knowledge/page.js`: add lifecycle filters and Review entry without a full unrelated rewrite.
- `apps/web/components/KnowledgeBriefing.jsx`: show due high-value review items.
- `apps/web/components/EveningView.jsx`: link execution and knowledge review.
- `apps/web/components/HumanerDiary.jsx`: load generated journal/timeline entries in addition to historical completion data.

## Task 1: Add Additive Domain and Database Contracts

**Files:**
- Create: `apps/web/scripts/migrations/0017-knowledge-action-loop.sql`
- Modify: `packages/domain/src/values.js`
- Modify: `packages/domain/src/schemas.js`
- Modify: `packages/domain/src/index.js`
- Test: `apps/web/__tests__/knowledge-action-contracts.test.js`

- [ ] **Step 1: Write the failing contract test**

```js
import { describe, expect, it } from "vitest";
import {
  INBOX_CHANNELS,
  KNOWLEDGE_ACTION_STATES,
  KNOWLEDGE_CORPUS_STATES,
  REVIEW_ACTIONS,
} from "@osborn-pa/domain";

describe("knowledge action contracts", () => {
  it("exports additive channels and lifecycle values", () => {
    expect(INBOX_CHANNELS).toEqual(expect.arrayContaining(["ima", "feishu"]));
    expect(KNOWLEDGE_CORPUS_STATES).toEqual(["pending", "ready", "skipped"]);
    expect(KNOWLEDGE_ACTION_STATES).toEqual(["pending", "converted", "dismissed"]);
    expect(REVIEW_ACTIONS).toEqual([
      "add_to_corpus", "create_goal", "create_calendar", "create_radar_signal",
      "archive", "snooze", "dismiss",
    ]);
  });
});
```

- [ ] **Step 2: Run the test and verify the missing exports fail**

Run: `npm --prefix apps/web test -- knowledge-action-contracts`

Expected: FAIL because the new constants are not exported.

- [ ] **Step 3: Add the domain constants and schema fields**

Add to `packages/domain/src/values.js`:

```js
export const KNOWLEDGE_CORPUS_STATES = ["pending", "ready", "skipped"];
export const KNOWLEDGE_ACTION_STATES = ["pending", "converted", "dismissed"];
export const REVIEW_LANES = ["execution", "knowledge"];
export const REVIEW_STATUSES = ["pending", "snoozed", "resolved", "dismissed"];
export const REVIEW_ACTIONS = [
  "add_to_corpus",
  "create_goal",
  "create_calendar",
  "create_radar_signal",
  "archive",
  "snooze",
  "dismiss",
];
```

Append `"ima"` and `"feishu"` to `INBOX_CHANNELS`, export all new constants from `packages/domain/src/index.js`, and add optional `corpus_state`, `action_state`, `review_after`, and `review_priority` properties to `KNOWLEDGE_ITEM_SCHEMA` in `packages/domain/src/schemas.js`.

- [ ] **Step 4: Create the additive migration**

```sql
begin;

alter table saved_urls add column if not exists external_id text;
alter table saved_urls add column if not exists source_path text;
alter table saved_urls add column if not exists imported_at timestamptz;
alter table saved_urls add column if not exists corpus_state text not null default 'pending'
  check (corpus_state in ('pending','ready','skipped'));
alter table saved_urls add column if not exists action_state text not null default 'pending'
  check (action_state in ('pending','converted','dismissed'));
alter table saved_urls add column if not exists review_after timestamptz;
alter table saved_urls add column if not exists review_priority integer not null default 50
  check (review_priority between 0 and 100);
alter table saved_urls add column if not exists actionized_at timestamptz;

create unique index if not exists idx_saved_urls_external_identity
  on saved_urls(user_id, channel, external_id)
  where external_id is not null;
create index if not exists idx_saved_urls_review_due
  on saved_urls(user_id, action_state, review_after, review_priority desc);

create table if not exists review_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  lane text not null check (lane in ('execution','knowledge')),
  source_type text not null,
  source_id uuid not null,
  status text not null default 'pending'
    check (status in ('pending','snoozed','resolved','dismissed')),
  priority integer not null default 50 check (priority between 0 and 100),
  reason text not null,
  suggested_action jsonb not null default '{}'::jsonb,
  due_at timestamptz,
  snoozed_until timestamptz,
  resolved_action text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_review_items_open_source
  on review_items(user_id, lane, source_type, source_id)
  where status in ('pending','snoozed');
create index if not exists idx_review_items_due
  on review_items(user_id, status, due_at, priority desc);

create table if not exists activity_events (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null,
  entity_type text not null,
  entity_id text not null,
  source_channel text,
  occurred_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);
create index if not exists idx_activity_events_timeline
  on activity_events(user_id, occurred_at desc);

create table if not exists knowledge_action_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  knowledge_id uuid not null references saved_urls(id) on delete cascade,
  target_type text not null
    check (target_type in ('corpus','goal','calendar','radar_signal','archive')),
  target_id text,
  decision_snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique(user_id, knowledge_id, target_type, target_id)
);

create table if not exists review_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_type text not null check (session_type in ('execution','knowledge','weekly')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  decisions_count integer not null default 0,
  summary jsonb not null default '{}'::jsonb
);

create table if not exists journal_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  entry_date date not null,
  narrative text not null,
  source_event_ids bigint[] not null default '{}',
  generated_at timestamptz not null default now(),
  edited_at timestamptz,
  unique(user_id, entry_date)
);

alter table review_items enable row level security;
alter table activity_events enable row level security;
alter table knowledge_action_links enable row level security;
alter table review_sessions enable row level security;
alter table journal_entries enable row level security;

drop policy if exists "own review items" on review_items;
drop policy if exists "own activity events" on activity_events;
drop policy if exists "own knowledge links" on knowledge_action_links;
drop policy if exists "own review sessions" on review_sessions;
drop policy if exists "own journal entries" on journal_entries;

create policy "own review items" on review_items for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own activity events" on activity_events for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own knowledge links" on knowledge_action_links for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own review sessions" on review_sessions for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own journal entries" on journal_entries for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;
```

- [ ] **Step 5: Run the focused and domain tests**

Run: `npm --prefix apps/web test -- knowledge-action-contracts domain-contracts`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/domain/src apps/web/scripts/migrations/0017-knowledge-action-loop.sql apps/web/__tests__/knowledge-action-contracts.test.js
git commit -m "feat(knowledge): add review and action lifecycle contracts"
```

## Task 2: Extend Canonical Ingest With External Provenance

**Files:**
- Modify: `packages/sdk/src/index.js`
- Modify: `packages/sdk/sdk.test.mjs`
- Modify: `apps/web/app/api/lib/knowledge/supabase.js`
- Modify: `apps/web/app/api/lib/repositories/knowledge-supabase.js`
- Test: `apps/web/__tests__/knowledge-ingest-provenance.test.js`

- [ ] **Step 1: Write failing SDK and repository tests**

```js
it("normalizes optional external provenance without changing legacy payloads", () => {
  expect(createKnowledgeSavePayload({ type: "url", content: "https://example.com", channel: "ima", external: {
    id: "ima-42",
    source_path: "陈斌的知识库/AI/article.md",
    source_name: "IMA",
    imported_at: "2026-07-14T08:00:00.000Z",
  }})).toMatchObject({
    channel: "ima",
    external: { id: "ima-42", source_path: "陈斌的知识库/AI/article.md", source_name: "IMA" },
  });
  expect(createKnowledgeSavePayload({ type: "url", content: "https://example.com" }).external).toBeUndefined();
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `npm --prefix apps/web test -- knowledge-ingest-provenance && node --test packages/sdk/sdk.test.mjs`

Expected: FAIL because `ima` and `external` are not accepted.

- [ ] **Step 3: Add the optional SDK payload**

Add this normalization to `createKnowledgeSavePayload`:

```js
const externalId = asOptionalString(input?.external?.id);
const externalSourcePath = asOptionalString(input?.external?.source_path);
const externalSourceName = asOptionalString(input?.external?.source_name);
const externalImportedAt = asOptionalString(input?.external?.imported_at);

const external = externalId
  ? {
      id: externalId,
      ...(externalSourcePath ? { source_path: externalSourcePath } : {}),
      ...(externalSourceName ? { source_name: externalSourceName } : {}),
      ...(externalImportedAt ? { imported_at: externalImportedAt } : {}),
    }
  : undefined;
```

Return `external` only when `externalId` is present. Do not change legacy defaults.

- [ ] **Step 4: Add external identity repository behavior**

Add to `knowledge-supabase.js`:

```js
export async function findByExternalIdentity({ userId, channel, externalId }) {
  if (!externalId) return null;
  let query = getSupabase()
    .from("saved_urls")
    .select("id, url, title, tags, obsidian_path, created_at, external_id, channel")
    .eq("channel", channel)
    .eq("external_id", externalId);
  if (userId) query = query.eq("user_id", userId);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return data;
}
```

Extend `recordSavedUrl` to persist `user_id`, `external_id`, `source_path`, `source_name`, and `imported_at` when supplied. Expose `getByExternalIdentity` and `updateLifecycle(id, patch, scope)` from `createKnowledgeRepository`.

- [ ] **Step 5: Run tests**

Run: `npm --prefix apps/web test -- knowledge-ingest-provenance knowledge-save sdk-contracts`

Expected: PASS, including existing save behavior.

- [ ] **Step 6: Commit**

```bash
git add packages/sdk packages/domain apps/web/app/api/lib/knowledge/supabase.js apps/web/app/api/lib/repositories/knowledge-supabase.js apps/web/__tests__/knowledge-ingest-provenance.test.js
git commit -m "feat(knowledge): accept external capture provenance"
```

## Task 3: Add Activity and Review Service Boundaries

**Files:**
- Create: `apps/web/app/api/lib/repositories/activity-supabase.js`
- Create: `apps/web/app/api/lib/repositories/review-supabase.js`
- Create: `apps/web/app/api/lib/services/review-queue.js`
- Modify: `apps/web/app/api/lib/runtime/composition.js`
- Test: `apps/web/__tests__/review-queue.service.test.js`

- [ ] **Step 1: Write failing service tests with injected repositories**

```js
import { describe, expect, it, vi } from "vitest";
import { enqueueKnowledgeReview, resolveReviewItem, listDueReviewItems } from "../app/api/lib/services/review-queue.js";

it("creates one knowledge review with deterministic defaults", async () => {
  const repo = { upsertOpen: vi.fn(async (value) => ({ id: "review-1", ...value })) };
  const result = await enqueueKnowledgeReview({ userId: "user-1", knowledgeId: "knowledge-1", reason: "New IMA article" }, { repo });
  expect(repo.upsertOpen).toHaveBeenCalledWith(expect.objectContaining({ lane: "knowledge", priority: 50 }));
  expect(result.id).toBe("review-1");
});

it("lists only due pending and awakened snoozed items", async () => {
  const repo = { listDue: vi.fn(async () => [{ id: "review-1" }]) };
  expect(await listDueReviewItems({ userId: "user-1", lane: "knowledge", now: "2026-07-14T09:00:00Z" }, { repo }))
    .toEqual([{ id: "review-1" }]);
});

it("resolves idempotently", async () => {
  const repo = { resolve: vi.fn(async () => ({ id: "review-1", status: "resolved" })) };
  expect(await resolveReviewItem({ userId: "user-1", reviewId: "review-1", action: "add_to_corpus" }, { repo }))
    .toMatchObject({ status: "resolved" });
});
```

- [ ] **Step 2: Run the service test and verify the module is missing**

Run: `npm --prefix apps/web test -- review-queue.service`

Expected: FAIL with module-not-found.

- [ ] **Step 3: Implement focused repositories**

`activity-supabase.js` exports:

```js
export function createActivityRepository(sb) {
  return {
    append: async (event) => {
      const { data, error } = await sb.from("activity_events").insert(event).select("*").single();
      if (error) throw error;
      return data;
    },
    listRange: async ({ userId, from, to, limit = 200 }) => {
      const { data, error } = await sb.from("activity_events").select("*")
        .eq("user_id", userId).gte("occurred_at", from).lt("occurred_at", to)
        .order("occurred_at", { ascending: true }).limit(limit);
      if (error) throw error;
      return data || [];
    },
  };
}
```

`review-supabase.js` exports `upsertOpen`, `listDue`, `getById`, `resolve`, `snooze`, `startSession`, and `completeSession`. Every update filters by both `id` and `user_id`.

- [ ] **Step 4: Implement the review service**

```js
export async function enqueueKnowledgeReview(input, deps) {
  return deps.repo.upsertOpen({
    user_id: input.userId,
    lane: "knowledge",
    source_type: "saved_url",
    source_id: input.knowledgeId,
    status: "pending",
    priority: input.priority ?? 50,
    reason: input.reason,
    suggested_action: input.suggestedAction ?? {},
    due_at: input.dueAt ?? null,
  });
}

export async function listDueReviewItems(input, deps) {
  return deps.repo.listDue(input);
}

export async function resolveReviewItem(input, deps) {
  return deps.repo.resolve(input);
}
```

Compose repositories with the existing Supabase client in `composition.js`.

- [ ] **Step 5: Run focused tests**

Run: `npm --prefix apps/web test -- review-queue.service`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web/app/api/lib/repositories apps/web/app/api/lib/services/review-queue.js apps/web/app/api/lib/runtime/composition.js apps/web/__tests__/review-queue.service.test.js
git commit -m "feat(review): add queue and activity service boundaries"
```

## Task 4: Make Canonical Save Create Traceable Review Work

**Files:**
- Modify: `apps/web/app/api/lib/services/knowledge-save.js`
- Modify: `apps/web/app/api/knowledge-save/route.js`
- Modify: `apps/web/__tests__/knowledge-save.service.test.js`
- Modify: `apps/web/__tests__/knowledge-save.test.js`

- [ ] **Step 1: Add failing assertions for external dedupe, review, and event metadata**

```js
expect(result.result).toMatchObject({
  status: "queued",
  canonical: { id: "knowledge-1", external_id: "ima-42" },
  lifecycle: { corpus_state: "pending", action_state: "pending", review_status: "pending" },
});
expect(reviewRepo.upsertOpen).toHaveBeenCalledTimes(1);
expect(activityRepo.append).toHaveBeenCalledWith(expect.objectContaining({ event_type: "knowledge.captured" }));
```

Also assert that a repeated `channel + external.id` returns the existing canonical record with `status: "duplicate"` and does not create a second review item.

- [ ] **Step 2: Run focused save tests and verify failure**

Run: `npm --prefix apps/web test -- knowledge-save.service knowledge-save`

Expected: FAIL on missing lifecycle metadata and repository calls.

- [ ] **Step 3: Pass request scope and dependencies into the service**

Resolve the user with `resolveUserIdOrOwner(request)` in the route and call:

```js
const { userId } = await resolveUserIdOrOwner(request);
const { result, error, statusCode = 500 } = await service.save(payload, { userId });
```

Change `createKnowledgeService` so `save(payload, context)` injects knowledge, review, and activity repositories into `saveKnowledge`.

- [ ] **Step 4: Add idempotent external lookup and post-save records**

Before URL duplicate detection:

```js
const existingExternal = payload.external?.id
  ? await repo.getByExternalIdentity({ userId, channel, externalId: payload.external.id })
  : null;
if (existingExternal) return duplicateResult(existingExternal, payload.content);
```

After successful persistence:

```js
const review = await enqueueKnowledgeReview({
  userId,
  knowledgeId: savedRecord.id,
  reason: `New ${channel} knowledge needs an action decision`,
  priority: 50,
}, { repo: reviewRepo });
await activityRepo.append({
  user_id: userId,
  event_type: "knowledge.captured",
  entity_type: "knowledge",
  entity_id: savedRecord.id,
  source_channel: channel,
  metadata: { status, external_id: payload.external?.id ?? null },
});
```

Keep the top-level `status` and duplicate semantics byte-compatible. Add `canonical.external_id` and a separate `lifecycle` object.

- [ ] **Step 5: Run all knowledge-save compatibility tests**

Run: `npm --prefix apps/web test -- knowledge-save knowledge-save.service knowledge-save-strategy sdk-contracts`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web/app/api/lib/services/knowledge-save.js apps/web/app/api/knowledge-save/route.js apps/web/app/api/lib/runtime/composition.js apps/web/__tests__/knowledge-save.service.test.js apps/web/__tests__/knowledge-save.test.js
git commit -m "feat(knowledge): enqueue review work from canonical saves"
```

## Task 5: Add the Thin IMA Mac Mini Adapter

**Files:**
- Create: `apps/web/scripts/import-ima-note.mjs`
- Create: `apps/web/__tests__/ima-import-adapter.test.js`
- Create: `apps/web/__tests__/fixtures/ima-example.json`
- Modify: `apps/web/package.json`

- [ ] **Step 1: Write a failing adapter unit test**

```js
import { describe, expect, it, vi } from "vitest";
import { buildImaPayload, importImaRecord } from "../scripts/import-ima-note.mjs";

it("maps an IMA export to canonical ingest without choosing a vault path", async () => {
  const payload = buildImaPayload({
    id: "ima-42",
    title: "Agent systems",
    url: "https://example.com/agent",
    markdown: "Long article body",
    source_path: "陈斌的知识库/AI/Agent systems.md",
  });
  expect(payload).toMatchObject({ type: "url", channel: "ima", external: { id: "ima-42" } });
  expect(JSON.stringify(payload)).not.toContain("obsidian_path");

  const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ status: "queued" }) }));
  await importImaRecord(payload, { endpoint: "https://osbornpa.com/api/knowledge-save", token: "token", fetchImpl });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run and verify failure**

Run: `npm --prefix apps/web test -- ima-import-adapter`

Expected: FAIL because the script does not exist.

- [ ] **Step 3: Implement the adapter**

```js
export function buildImaPayload(record) {
  const hasUrl = typeof record.url === "string" && /^https?:\/\//.test(record.url);
  return {
    type: hasUrl ? "url" : "text",
    content: hasUrl ? record.url : record.markdown,
    channel: "ima",
    extracted: { title: record.title, content: record.markdown },
    external: {
      id: String(record.id),
      source_path: record.source_path,
      source_name: "IMA",
      imported_at: record.imported_at || new Date().toISOString(),
    },
  };
}

export async function importImaRecord(payload, { endpoint, token, fetchImpl = fetch }) {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `IMA import failed: ${response.status}`);
  return body;
}
```

The executable path reads one JSON file or JSON from stdin. It requires `OSBORN_PA_URL` and `INBOX_TOKEN`, prints one JSON result, and exits non-zero on HTTP failure.

- [ ] **Step 4: Add the package script and run tests**

Add: `"import:ima": "node scripts/import-ima-note.mjs"`.

Create `apps/web/__tests__/fixtures/ima-example.json`:

```json
{
  "id": "ima-example-001",
  "title": "Agent systems",
  "url": "https://example.com/agent-systems",
  "markdown": "A stable fixture body for the IMA canonical ingest adapter.",
  "source_path": "陈斌的知识库/AI/Agent systems.md",
  "imported_at": "2026-07-14T08:00:00.000Z"
}
```

Run: `npm --prefix apps/web test -- ima-import-adapter knowledge-save`

Expected: PASS.

- [ ] **Step 5: Smoke the dry local mapping**

Run:

```bash
node apps/web/scripts/import-ima-note.mjs --print-payload apps/web/__tests__/fixtures/ima-example.json
```

Expected: JSON contains `channel: "ima"`, external identity, title, content, and no vault path.

- [ ] **Step 6: Commit**

```bash
git add apps/web/scripts/import-ima-note.mjs apps/web/__tests__/ima-import-adapter.test.js apps/web/__tests__/fixtures/ima-example.json apps/web/package.json
git commit -m "feat(knowledge): add thin IMA canonical ingest adapter"
```

## Task 6: Implement Review Queue and Knowledge Actionization APIs

**Files:**
- Create: `apps/web/app/api/lib/services/knowledge-actionize.js`
- Create: `apps/web/app/api/review-queue/route.js`
- Create: `apps/web/app/api/knowledge-actionize/route.js`
- Test: `apps/web/__tests__/knowledge-actionize.service.test.js`

- [ ] **Step 1: Write failing idempotency and decision tests**

```js
it.each([
  ["add_to_corpus", "corpus"],
  ["create_goal", "goal"],
  ["create_calendar", "calendar"],
  ["create_radar_signal", "radar_signal"],
  ["archive", "archive"],
])("applies %s once", async (action, targetType) => {
  const result = await actionizeKnowledge({ userId: "u1", knowledgeId: "k1", reviewId: "r1", action, input: {} }, deps);
  expect(result.link.target_type).toBe(targetType);
  expect(deps.linkRepo.upsert).toHaveBeenCalledTimes(1);
  expect(deps.reviewRepo.resolve).toHaveBeenCalledTimes(1);
});
```

Add a second call assertion showing the existing link is returned without creating a second target.

- [ ] **Step 2: Run and verify failure**

Run: `npm --prefix apps/web test -- knowledge-actionize.service`

Expected: FAIL with module-not-found.

- [ ] **Step 3: Implement the actionization transaction boundary**

```js
export async function actionizeKnowledge(input, deps) {
  const existing = await deps.linkRepo.findByDecision(input);
  if (existing) return { idempotent: true, link: existing };

  const target = await createTarget(input, deps);
  const link = await deps.linkRepo.upsert({
    user_id: input.userId,
    knowledge_id: input.knowledgeId,
    target_type: target.type,
    target_id: target.id ?? null,
    decision_snapshot: { action: input.action, input: input.input ?? {} },
  });
  await deps.knowledgeRepo.updateLifecycle(input.knowledgeId, {
    corpus_state: input.action === "add_to_corpus" ? "ready" : undefined,
    action_state: ["snooze"].includes(input.action) ? "pending" : "converted",
    actionized_at: input.action === "snooze" ? null : new Date().toISOString(),
  }, { userId: input.userId });
  await deps.reviewRepo.resolve({ userId: input.userId, reviewId: input.reviewId, action: input.action });
  await deps.activityRepo.append({
    user_id: input.userId,
    event_type: "knowledge.actionized",
    entity_type: "knowledge",
    entity_id: input.knowledgeId,
    metadata: { action: input.action, target_type: target.type, target_id: target.id ?? null },
  });
  return { idempotent: false, link };
}
```

`create_goal` uses the existing canonical goal service. `create_calendar` uses the canonical schedule service. `create_radar_signal` records a durable Radar candidate in `decision_snapshot` until the separately planned Radar module provides a target repository. `add_to_corpus` marks the canonical record ready for llm-wiki materialization.

- [ ] **Step 4: Implement authenticated routes**

`GET /api/review-queue?lane=knowledge&limit=50` resolves user scope and returns due items. `PATCH /api/review-queue` accepts `{ id, action: "snooze", until }` or `{ id, action: "dismiss" }`. `POST /api/knowledge-actionize` accepts `{ knowledge_id, review_id, action, input }` and validates `action` against `REVIEW_ACTIONS`.

- [ ] **Step 5: Run API and service tests**

Run: `npm --prefix apps/web test -- knowledge-actionize review-queue multi-tenant-auth`

Expected: PASS with every update scoped by `user_id`.

- [ ] **Step 6: Commit**

```bash
git add apps/web/app/api/lib/services/knowledge-actionize.js apps/web/app/api/review-queue apps/web/app/api/knowledge-actionize apps/web/__tests__/knowledge-actionize.service.test.js
git commit -m "feat(review): convert knowledge decisions into actions"
```

## Task 7: Add Lifecycle Metadata to Obsidian Materialization

**Files:**
- Modify: `apps/web/app/api/lib/knowledge/markdown.js`
- Modify: `apps/web/lib/local/materializers.js`
- Modify: `apps/web/scripts/sync-queue.mjs`
- Modify: `apps/web/__tests__/materializers.test.js`
- Modify: `apps/web/__tests__/knowledge-module-smoke.test.js`

- [ ] **Step 1: Add failing frontmatter assertions**

```js
expect(note.content).toContain('external_id: "ima-42"');
expect(note.content).toContain('source_path: "陈斌的知识库/AI/article.md"');
expect(note.content).toContain('corpus_state: "ready"');
expect(note.content).toContain('action_state: "converted"');
expect(note.content).toContain('canonical_id: "knowledge-1"');
```

- [ ] **Step 2: Run materializer tests and verify failure**

Run: `npm --prefix apps/web test -- materializers knowledge-module-smoke`

Expected: FAIL on missing additive frontmatter.

- [ ] **Step 3: Extend the Markdown builder additively**

Add optional parameters to `buildKnowledgeFrontmatter` and `buildKnowledgeMarkdown`:

```js
canonicalId = id,
externalId = null,
corpusState = "pending",
actionState = "pending",
reviewAfter = null,
```

Emit keys `canonical_id`, `external_id`, `corpus_state`, `action_state`, and `review_after`. Keep all existing keys and body text unchanged.

- [ ] **Step 4: Pass canonical fields from the materializer**

Update `buildKnowledgeNote(row)` to pass `row.id`, `row.external_id`, `row.source_path`, `row.corpus_state`, `row.action_state`, and `row.review_after`. Extend every `saved_urls` select used by `materializeKnowledge()` with the same fields.

- [ ] **Step 5: Run all materializer and mirror tests**

Run: `npm --prefix apps/web test -- materializers knowledge-module-smoke knowledge-vault-mirror dedicated-knowledge-vault`

Expected: PASS, including shared and dedicated vault path behavior.

- [ ] **Step 6: Commit**

```bash
git add apps/web/app/api/lib/knowledge/markdown.js apps/web/lib/local/materializers.js apps/web/scripts/sync-queue.mjs apps/web/__tests__/materializers.test.js apps/web/__tests__/knowledge-module-smoke.test.js
git commit -m "feat(materializer): preserve knowledge action provenance"
```

## Task 8: Build the Review Center and Knowledge Lifecycle UI

**Files:**
- Create: `apps/web/app/review/page.js`
- Create: `apps/web/components/review/ReviewQueue.jsx`
- Create: `apps/web/components/review/ReviewActionMenu.jsx`
- Create: `apps/web/components/review/ReviewSessionSummary.jsx`
- Create: `apps/web/lib/review/view-model.js`
- Create: `apps/web/__tests__/review-view-model.test.js`
- Modify: `apps/web/app/knowledge/page.js`
- Modify: `apps/web/components/KnowledgeBriefing.jsx`
- Modify: `apps/web/components/EveningView.jsx`

- [ ] **Step 1: Write failing pure view-model tests**

```js
import { groupReviewItems, reviewBadge } from "../lib/review/view-model.js";

it("keeps execution and knowledge decisions visually separate", () => {
  const grouped = groupReviewItems([
    { id: "1", lane: "knowledge", priority: 90 },
    { id: "2", lane: "execution", priority: 70 },
  ]);
  expect(grouped.knowledge.map((item) => item.id)).toEqual(["1"]);
  expect(grouped.execution.map((item) => item.id)).toEqual(["2"]);
  expect(reviewBadge(grouped)).toBe(2);
});
```

- [ ] **Step 2: Run and verify failure**

Run: `npm --prefix apps/web test -- review-view-model`

Expected: FAIL with module-not-found.

- [ ] **Step 3: Implement the pure view model**

```js
export function groupReviewItems(items = []) {
  const byPriority = (a, b) => (b.priority ?? 0) - (a.priority ?? 0);
  return {
    execution: items.filter((item) => item.lane === "execution").sort(byPriority),
    knowledge: items.filter((item) => item.lane === "knowledge").sort(byPriority),
  };
}

export function reviewBadge(grouped) {
  return grouped.execution.length + grouped.knowledge.length;
}
```

- [ ] **Step 4: Build `/review` as an operational surface**

The page has compact tabs for `待我判断`, `今日复盘`, `知识复盘`, `每周复盘`, and `历史`. The initial shipped workflow is `待我判断`; unsupported tabs show current timeline summaries rather than fake controls. `ReviewActionMenu` exposes corpus, goal, calendar, Radar candidate, archive, and snooze commands and disables itself while a request is pending.

- [ ] **Step 5: Add Knowledge lifecycle filters without rewriting the reader**

Extend `/api/knowledge-list` and `apps/web/app/knowledge/page.js` with `corpus_state` and `action_state` filters. Add a visible `待判断` count and a link to `/review?lane=knowledge`. Preserve the current article reader, audio, digest, archive, and load-all behavior.

- [ ] **Step 6: Add proactive in-app entry points**

`KnowledgeBriefing` requests the top three due items and displays only priority `>= 80`. `EveningView` shows separate buttons for execution review and knowledge review; neither button opens Journal directly.

- [ ] **Step 7: Run focused tests and production build**

Run:

```bash
npm --prefix apps/web test -- review-view-model knowledge-module-smoke
npm --prefix apps/web run build
```

Expected: tests PASS and Next.js build completes.

- [ ] **Step 8: Commit**

```bash
git add apps/web/app/review apps/web/components/review apps/web/lib/review apps/web/app/knowledge/page.js apps/web/components/KnowledgeBriefing.jsx apps/web/components/EveningView.jsx apps/web/__tests__/review-view-model.test.js
git commit -m "feat(review): add unified execution and knowledge review center"
```

## Task 9: Add Personal Timeline, Generated Journal, and Funnel Metrics

**Files:**
- Create: `apps/web/app/api/timeline/route.js`
- Create: `apps/web/app/api/journal/route.js`
- Create: `apps/web/app/api/product-metrics/route.js`
- Create: `apps/web/__tests__/timeline-journal.test.js`
- Create: `apps/web/__tests__/product-metrics.test.js`
- Modify: `apps/web/app/api/knowledge-read/route.js`
- Modify: `apps/web/components/HumanerDiary.jsx`

- [ ] **Step 1: Write failing timeline and metric tests**

```js
it("returns ordered events for one Shanghai day", async () => {
  const result = await listTimelineDay("2026-07-14", { repo });
  expect(result.events.map((event) => event.event_type)).toEqual([
    "knowledge.captured", "knowledge.read", "knowledge.actionized", "goal.completed",
  ]);
});

it("computes capture-to-action within seven days without reading content", () => {
  expect(computeKnowledgeFunnel(events)).toMatchObject({ captured: 10, actionized_7d: 4, rate: 0.4 });
  expect(JSON.stringify(computeKnowledgeFunnel(events))).not.toContain("content");
});
```

- [ ] **Step 2: Run and verify failure**

Run: `npm --prefix apps/web test -- timeline-journal product-metrics`

Expected: FAIL because the helpers and routes do not exist.

- [ ] **Step 3: Record read and archive events**

After a successful `knowledge-read` update, append one event with type `knowledge.read`, `knowledge.unread`, `knowledge.archived`, `knowledge.unarchived`, `knowledge.starred`, or `knowledge.unstarred`. Resolve user scope before the update and filter the `saved_urls` mutation by `user_id` when scoped reads are enabled.

- [ ] **Step 4: Implement timeline and journal routes**

`GET /api/timeline?date=YYYY-MM-DD` converts the Shanghai day to UTC bounds and returns ordered events. `GET /api/journal?date=YYYY-MM-DD` returns an existing journal. `POST /api/journal` generates a deterministic first narrative from event labels and review-session summaries, then optionally sends that draft to the existing LLM service for prose refinement. If LLM refinement fails, persist the deterministic narrative so Journal never blocks review completion.

- [ ] **Step 5: Implement privacy-safe funnel aggregation**

```js
export function computeKnowledgeFunnel(events) {
  const captured = events.filter((event) => event.event_type === "knowledge.captured");
  const actionized = events.filter((event) => event.event_type === "knowledge.actionized");
  const captureTimes = new Map(captured.map((event) => [event.entity_id, Date.parse(event.occurred_at)]));
  const actionized7d = new Set(actionized.filter((event) => {
    const started = captureTimes.get(event.entity_id);
    return started !== undefined && Date.parse(event.occurred_at) - started <= 7 * 86_400_000;
  }).map((event) => event.entity_id)).size;
  return { captured: captured.length, actionized_7d: actionized7d, rate: captured.length ? actionized7d / captured.length : 0 };
}
```

The metrics route returns module events, capture/action funnels, review response, and source-channel counts. It never selects knowledge body content.

- [ ] **Step 6: Make Journal a narrative view, not a review form**

Update `HumanerDiary` to load Journal and Timeline for each expanded day. Keep existing completed-goal and schedule history. Add correction/edit support through `POST /api/journal`, but do not move review decisions into this component.

- [ ] **Step 7: Run focused and full tests**

Run:

```bash
npm --prefix apps/web test -- timeline-journal product-metrics knowledge-read
npm --prefix apps/web test
```

Expected: all tests PASS.

- [ ] **Step 8: Commit**

```bash
git add apps/web/app/api/timeline apps/web/app/api/journal apps/web/app/api/product-metrics apps/web/app/api/knowledge-read/route.js apps/web/components/HumanerDiary.jsx apps/web/__tests__/timeline-journal.test.js apps/web/__tests__/product-metrics.test.js
git commit -m "feat(review): add personal timeline journal and funnel metrics"
```

## Task 10: Verify the End-to-End Knowledge Loop

**Files:**
- Modify: `docs/osborn-pa-cloud/11_TEST_AND_EVAL_PLAN.md`
- Modify: `docs/osborn-pa-cloud/13_RUNBOOK.md`
- Modify: `docs/osborn-pa-cloud/15_CHANGELOG.md`

- [ ] **Step 1: Run targeted regression suites**

Run:

```bash
npm --prefix apps/web test -- knowledge-save knowledge-save.service knowledge-save-strategy sdk-contracts
npm --prefix apps/web test -- materializers knowledge-vault-mirror dedicated-knowledge-vault
npm --prefix apps/web test -- review-queue knowledge-actionize timeline-journal product-metrics
```

Expected: all suites PASS.

- [ ] **Step 2: Run full verification**

Run:

```bash
npm --prefix apps/web test
npm --prefix apps/web run build
```

Expected: all tests PASS and production build completes.

- [ ] **Step 3: Verify IMA idempotency against a non-production environment**

Run the same IMA fixture twice through `import-ima-note.mjs`.

Expected first result: top-level status is `saved` or `queued`, canonical ID is non-null, lifecycle review status is `pending`.

Expected second result: top-level status is `duplicate`, canonical ID matches the first result, and only one open Review Queue item exists.

- [ ] **Step 4: Verify the browser workflow**

At desktop and mobile widths, verify:

1. Knowledge shows the imported IMA article and `待判断` state.
2. `/review` separates execution and knowledge lanes.
3. `add_to_corpus` resolves the item and updates frontmatter on the next materializer run.
4. `create_goal` creates one goal and records one knowledge link.
5. Timeline explains capture, decision, and target creation.
6. Journal renders a narrative without asking the user to repeat the review.

- [ ] **Step 5: Update operational documentation**

Document the migration command, Mac mini environment variables, IMA adapter command, rollback behavior, review states, and diagnostic SQL. Explicitly state that PA Cloud remains canonical and that deleting an Obsidian note does not delete the canonical record.

- [ ] **Step 6: Commit**

```bash
git add docs/osborn-pa-cloud/11_TEST_AND_EVAL_PLAN.md docs/osborn-pa-cloud/13_RUNBOOK.md docs/osborn-pa-cloud/15_CHANGELOG.md
git commit -m "docs: add knowledge-to-action operations and verification"
```

## Completion Gate

The increment is complete only when:

- Existing capture clients still receive compatible `saved`, `queued`, and `duplicate` results.
- Two imports of one IMA record create one canonical record and one open review item.
- Every Review decision is idempotent and traceable through `activity_events` and `knowledge_action_links`.
- Obsidian Markdown retains canonical ID, provenance, corpus state, and action state.
- `/review` works without becoming a fourth primary navigation entry.
- Product metrics can answer usage frequency and seven-day Knowledge-to-Action conversion without selecting private article bodies.
- The full web test suite and production build pass.
