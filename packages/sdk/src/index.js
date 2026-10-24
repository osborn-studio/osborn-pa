import {
  GOAL_HORIZONS,
  INBOX_CHANNELS,
  SCHEDULE_CATEGORIES,
  UNDERSTAND_ACTION_TYPES,
  UNDERSTAND_INTENT_TYPES,
  asNonEmptyString,
  asOptionalString,
  assertOneOf,
} from "../../domain/src/index.js";

export const KNOWLEDGE_INPUT_TYPES = ["url", "text"];
// `agent` (agent gateway, spec §4): added here, additively, rather than in the domain INBOX_CHANNELS list so the
// generated clipper artifacts and the inbox item schema do not change.
export const KNOWLEDGE_CHANNELS = [...INBOX_CHANNELS, "agent"];
// 2026-05-17 (design doc 33) — duplicate-handling strategy for callers:
//   - "auto"      : default; legacy behavior — server picks best action
//   - "ask"       : if duplicate, return status:"duplicate_needs_decision"
//                   with full metadata so the caller can render a UI prompt
//   - "overwrite" : if duplicate, replace existing row with incoming content
//   - "skip"      : if duplicate, do nothing and return status:"duplicate_skipped"
export const KNOWLEDGE_DUP_STRATEGIES = ["auto", "ask", "overwrite", "skip"];
const LIFE_LINK_OPERATIONS = ["link_goal_to_event"];
export const LIFE_COMMAND_ACTIONS = ["create", "update", "query", "complete", "review"];
export const LIFE_COMMAND_RESOURCES = ["goal", "calendar", "task", "review"];
export const LIFE_COMMAND_SOURCES = ["telegram", "feishu", "web", "voice", "agent"];
const LEGACY_CHANNEL_ALIASES = {
  "chrome-clipper": "chrome_clipper",
  "safari-clipper": "safari_clipper",
  "mobile-clip": "mobile_clip",
};

function normalizeChannel(channel, fieldName = "channel") {
  const normalized = LEGACY_CHANNEL_ALIASES[channel] || channel;
  return assertOneOf(normalized, KNOWLEDGE_CHANNELS, fieldName);
}

export function createKnowledgeSavePayload(input) {
  const type = assertOneOf(input?.type, KNOWLEDGE_INPUT_TYPES, "type");
  const content = asNonEmptyString(input?.content, "content");
  const channel = input?.channel ? normalizeChannel(input.channel) : "telegram";

  const extractedContent = asOptionalString(input?.extracted?.content);
  const extractedTitle = asOptionalString(input?.extracted?.title);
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

  // 2026-05-17 (design doc 33) — optional duplicate-handling strategy.
  // Default "auto" preserves the legacy "reuse_existing" behavior so
  // every current caller (clipper extensions, Feishu / Discord /
  // Facebook webhooks) continues working byte-identically.
  const strategy = input?.strategy
    ? assertOneOf(input.strategy, KNOWLEDGE_DUP_STRATEGIES, "strategy")
    : "auto";

  return {
    type,
    content,
    channel,
    strategy,
    extracted: extractedContent || extractedTitle
      ? {
          ...(extractedTitle ? { title: extractedTitle } : {}),
          ...(extractedContent ? { content: extractedContent } : {}),
        }
      : undefined,
    ...(external ? { external } : {}),
  };
}

export function createInboxGoalPayload(input) {
  const text = asNonEmptyString(input?.text, "text");
  const column = input?.column ? assertOneOf(input.column, GOAL_HORIZONS, "column") : "today";
  const source = asOptionalString(input?.source) || "telegram";
  const senderDate = asOptionalString(input?.senderDate);
  const senderTz = asOptionalString(input?.senderTz);

  return {
    text,
    column,
    source,
    ...(senderDate ? { senderDate } : {}),
    ...(senderTz ? { senderTz } : {}),
  };
}

export function createGoalPayload(input) {
  const text = asNonEmptyString(input?.text, "text");
  const column = input?.column ? assertOneOf(input.column, GOAL_HORIZONS, "column") : "today";
  const source = asOptionalString(input?.source) || "manual";
  const note = asOptionalString(input?.note) || "";
  const status = asOptionalString(input?.status) || "todo";
  const color = asOptionalString(input?.color);

  return {
    text,
    column,
    source,
    note,
    status,
    ...(color ? { color } : {}),
  };
}

export function createGoalPatchPayload(input) {
  const payload = {};
  if (input?.text !== undefined) payload.text = asNonEmptyString(input.text, "text");
  if (input?.column !== undefined) payload.column = assertOneOf(input.column, GOAL_HORIZONS, "column");
  if (input?.source !== undefined) payload.source = asOptionalString(input.source) || "manual";
  if (input?.note !== undefined) payload.note = asOptionalString(input.note) || "";
  if (input?.status !== undefined) payload.status = asOptionalString(input.status);
  if (input?.color !== undefined) payload.color = asOptionalString(input.color);
  if (input?.done !== undefined) payload.done = Boolean(input.done);
  if (input?.doneAt !== undefined) payload.doneAt = input.doneAt;
  if (input?.archived !== undefined) payload.archived = Boolean(input.archived);
  if (input?.archivedAt !== undefined) payload.archivedAt = input.archivedAt;
  return payload;
}

export function createSchedulePayload(input) {
  const title = asNonEmptyString(input?.title, "title");
  const date = asNonEmptyString(input?.date, "date");
  const timeStart = asOptionalString(input?.timeStart);
  const timeEnd = asOptionalString(input?.timeEnd);
  const rawCategory = asOptionalString(input?.category);
  const category = rawCategory
    ? assertOneOf(rawCategory.toLowerCase(), SCHEDULE_CATEGORIES, "category")
    : "work";
  const notes = asOptionalString(input?.notes) || "";

  return {
    title,
    date,
    ...(timeStart ? { timeStart } : {}),
    ...(timeEnd ? { timeEnd } : {}),
    category,
    ...(notes ? { notes } : {}),
  };
}

export function createSchedulePatchPayload(input) {
  const payload = {};
  if (input?.title !== undefined) payload.title = asNonEmptyString(input.title, "title");
  if (input?.date !== undefined) payload.date = asNonEmptyString(input.date, "date");
  if (input?.timeStart !== undefined) payload.timeStart = asOptionalString(input.timeStart);
  if (input?.timeEnd !== undefined) payload.timeEnd = asOptionalString(input.timeEnd);
  if (input?.category !== undefined) payload.category = assertOneOf(String(input.category).toLowerCase(), SCHEDULE_CATEGORIES, "category");
  if (input?.notes !== undefined) payload.notes = asOptionalString(input.notes) || "";
  if (input?.done !== undefined) payload.done = Boolean(input.done);
  return payload;
}

export function createLifeLinkPayload(input) {
  const operation = assertOneOf(
    asNonEmptyString(input?.operation, "operation"),
    LIFE_LINK_OPERATIONS,
    "operation"
  );
  const goalId = asNonEmptyString(input?.goal_id, "goal_id");
  const date = asNonEmptyString(input?.event?.date, "event.date");
  const timeStart = asOptionalString(input?.event?.time_start);
  const timeEnd = asOptionalString(input?.event?.time_end);
  const timezone = asOptionalString(input?.event?.timezone) || "Asia/Shanghai";
  const source = asOptionalString(input?.source) || "web";
  const syncCompletion = input?.sync_completion === undefined
    ? true
    : Boolean(input.sync_completion);

  return {
    source,
    operation,
    goal_id: goalId,
    event: {
      date,
      ...(timeStart ? { time_start: timeStart } : {}),
      ...(timeEnd ? { time_end: timeEnd } : {}),
      timezone,
    },
    sync_completion: syncCompletion,
  };
}

function asObject(value, fieldName) {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${fieldName} must be an object`);
  }
  return value;
}

export function createLifeCommandPayload(input) {
  const source = assertOneOf(input?.source, LIFE_COMMAND_SOURCES, "source");
  const action = assertOneOf(input?.action, LIFE_COMMAND_ACTIONS, "action");
  const resource = assertOneOf(input?.resource, LIFE_COMMAND_RESOURCES, "resource");
  const targetId = asOptionalString(input?.targetId ?? input?.target_id);
  if (["update", "complete"].includes(action) && !targetId) {
    throw new Error(`targetId is required for ${action}`);
  }
  if (action === "create" && resource === "review") {
    throw new Error("review resources use the review action");
  }
  return {
    version: 1,
    source,
    action,
    resource,
    ...(targetId ? { targetId } : {}),
    data: asObject(input?.data, "data"),
    query: asObject(input?.query, "query"),
  };
}

export function createUnderstandRequestPayload(input) {
  const requestInput = asNonEmptyString(input?.input, "input");
  const inputType = asOptionalString(input?.input_type) || "text";
  const dryRun = input?.dry_run === true;
  const context = input?.context && typeof input.context === "object" && !Array.isArray(input.context)
    ? input.context
    : undefined;

  return {
    input: requestInput,
    input_type: inputType,
    ...(dryRun ? { dry_run: true } : {}),
    ...(context ? { context } : {}),
  };
}

export function createUnderstandResponsePayload(input) {
  const status = assertOneOf(input?.status, ["success", "error"], "status");
  const actionTaken = assertOneOf(input?.action_taken, UNDERSTAND_ACTION_TYPES, "action_taken");
  const summary = asNonEmptyString(input?.summary, "summary");
  const replyText = asNonEmptyString(input?.reply_text, "reply_text");

  if (!input?.details || typeof input.details !== "object" || Array.isArray(input.details)) {
    throw new Error("details must be an object");
  }

  const detailsType = assertOneOf(input.details.type, UNDERSTAND_INTENT_TYPES, "details.type");

  return {
    status,
    action_taken: actionTaken,
    summary,
    reply_text: replyText,
    details: {
      ...input.details,
      type: detailsType,
    },
    ...(asOptionalString(input?.page_id) ? { page_id: asOptionalString(input.page_id) } : {}),
    ...(Array.isArray(input?.schedules) ? { schedules: input.schedules } : {}),
    ...(Array.isArray(input?.goals) ? { goals: input.goals } : {}),
    ...(asOptionalString(input?.error) ? { error: asOptionalString(input.error) } : {}),
  };
}
