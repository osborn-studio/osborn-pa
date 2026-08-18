import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DOMAIN_SCHEMAS,
  GOAL_HORIZONS,
  GOAL_SCHEMA,
  INBOX_CHANNELS,
  KNOWLEDGE_CHANNEL_ALIASES,
  INBOX_ITEM_SCHEMA,
  SCHEDULE_CATEGORY_ALIASES,
  SCHEDULE_CATEGORIES,
  SCHEDULE_ITEM_SCHEMA,
  UNDERSTAND_ACTION_RESULT_SCHEMA,
  UNDERSTAND_ACTION_TYPES,
  UNDERSTAND_CLASSIFICATION_SCHEMA,
  UNDERSTAND_INTENT_TYPES,
  UNDERSTAND_RESPONSE_STATUSES,
  getRequiredFields,
  resolveGoalRollovers,
  resolveMorningPriorities,
} from "./src/index.js";

assert.deepEqual(Object.keys(DOMAIN_SCHEMAS), [
  "inbox_item",
  "goal",
  "schedule_item",
  "knowledge_item",
  "agent",
  "agent_document",
  "understand_request",
  "understand_classification",
  "understand_action_result",
  "understand_response",
]);

assert.deepEqual(GOAL_SCHEMA.properties.horizon.enum, GOAL_HORIZONS);
assert.ok(getRequiredFields(GOAL_SCHEMA).includes("title"));
assert.deepEqual(INBOX_ITEM_SCHEMA.properties.channel.enum, INBOX_CHANNELS);
assert.ok(getRequiredFields(INBOX_ITEM_SCHEMA).includes("raw_input"));
assert.deepEqual(SCHEDULE_ITEM_SCHEMA.properties.category.enum, SCHEDULE_CATEGORIES);
assert.deepEqual(UNDERSTAND_CLASSIFICATION_SCHEMA.properties.type.enum, UNDERSTAND_INTENT_TYPES);
assert.deepEqual(UNDERSTAND_ACTION_RESULT_SCHEMA.properties.action_taken.enum, UNDERSTAND_ACTION_TYPES);

const generatedContracts = JSON.parse(
  readFileSync(new URL("./generated/contracts.json", import.meta.url), "utf8")
);

assert.deepEqual(generatedContracts.inbox_channels, INBOX_CHANNELS);
assert.deepEqual(generatedContracts.knowledge_channel_aliases, KNOWLEDGE_CHANNEL_ALIASES);
assert.deepEqual(generatedContracts.schedule_categories, SCHEDULE_CATEGORIES);
assert.deepEqual(generatedContracts.schedule_category_aliases, SCHEDULE_CATEGORY_ALIASES);
assert.deepEqual(generatedContracts.goal_horizons, GOAL_HORIZONS);
assert.deepEqual(generatedContracts.understand_intent_types, UNDERSTAND_INTENT_TYPES);
assert.deepEqual(generatedContracts.understand_action_types, UNDERSTAND_ACTION_TYPES);
assert.deepEqual(generatedContracts.understand_response_statuses, UNDERSTAND_RESPONSE_STATUSES);

const boundaryGoals = [
  { id: "tomorrow", column: "tomorrow", updatedAt: "2026-08-01T15:59:00Z", status: "todo" },
  { id: "next-week", column: "next_week", updatedAt: "2026-07-31T02:00:00Z", status: "todo" },
  { id: "next-month", column: "next_month", updatedAt: "2026-07-01T02:00:00Z", status: "todo" },
  { id: "pinned", column: "tomorrow", updatedAt: "2026-08-01T02:00:00Z", pinnedPriority: true },
  { id: "manual", column: "tomorrow", updatedAt: "2026-08-01T02:00:00Z", rolloverPolicy: "manual" },
  { id: "deferred", column: "next_week", updatedAt: "2026-07-01T02:00:00Z", status: "deferred" },
  { id: "lifetime", column: "lifetime", targetDate: "2026-08-02", status: "todo" },
  { id: "year", column: "this_year", targetDate: "2026-08-02", status: "todo" },
];
assert.deepEqual(
  resolveGoalRollovers(boundaryGoals, { now: new Date("2026-08-01T16:01:00Z") }),
  [
    { id: "tomorrow", from: "tomorrow", to: "today", reason: "day_boundary" },
    { id: "next-month", from: "next_month", to: "this_month", reason: "month_boundary" },
    { id: "year", from: "this_year", to: "today", reason: "target_date" },
  ],
);

const morning = resolveMorningPriorities([
  { id: "week", text: "Week", column: "this_week", priorityScore: 9, createdAt: "2026-08-01T00:00:00Z" },
  { id: "today", text: "Today", column: "today", createdAt: "2026-08-02T00:00:00Z" },
  { id: "tomorrow", text: "Tomorrow", column: "tomorrow", pinnedPriority: true },
  { id: "done", text: "Done", column: "today", done: true },
  { id: "blocked", text: "Blocked", column: "today", status: "blocked" },
  { id: "month", text: "Month", column: "this_month" },
], { now: new Date("2026-08-02T01:00:00Z") });
assert.deepEqual(morning.map((goal) => goal.id), ["tomorrow", "today", "week"]);
assert.deepEqual(morning.map((goal) => goal.rank), [1, 2, 3]);

console.log("domain package ok");
