import {
  GOAL_HORIZONS,
  GOAL_STATUSES,
  INBOX_CHANNELS,
  INBOX_ITEM_TYPES,
  KNOWLEDGE_SOURCE_TYPES,
  KNOWLEDGE_STATUSES,
  KNOWLEDGE_ACTION_STATES,
  KNOWLEDGE_CORPUS_STATES,
  SCHEDULE_CATEGORIES,
  UNDERSTAND_ACTION_TYPES,
  UNDERSTAND_CORRECTION_TYPES,
  UNDERSTAND_INTENT_TYPES,
  UNDERSTAND_QUERY_TYPES,
} from "./values.js";

function enumSchema(values) {
  return { type: "string", enum: values };
}

function optional(schema) {
  return { anyOf: [schema, { type: "null" }] };
}

function arrayOf(schema) {
  return { type: "array", items: schema };
}

export const SHARED_FIELD_SCHEMAS = {
  id: { type: "string", minLength: 1 },
  iso_datetime: { type: "string", minLength: 1 },
  date: { type: "string", minLength: 1 },
  time: { type: "string", minLength: 1 },
  text: { type: "string", minLength: 1 },
  optional_text: optional({ type: "string" }),
  string_list: arrayOf({ type: "string" }),
};

const OBJECT_OR_NULL_SCHEMA = { anyOf: [{ type: "object" }, { type: "null" }] };

export const INBOX_ITEM_SCHEMA = {
  $id: "osborn-pa/inbox-item",
  type: "object",
  required: ["id", "type", "channel", "raw_input", "status", "created_at"],
  properties: {
    id: SHARED_FIELD_SCHEMAS.id,
    type: enumSchema(INBOX_ITEM_TYPES),
    channel: enumSchema(INBOX_CHANNELS),
    raw_input: SHARED_FIELD_SCHEMAS.text,
    normalized_payload: { anyOf: [{ type: "object" }, { type: "null" }] },
    status: enumSchema(["pending", "processed", "failed"]),
    source_ref: optional({ type: "string" }),
    created_at: SHARED_FIELD_SCHEMAS.iso_datetime,
    processed_at: optional({ type: "string" }),
  },
};

export const GOAL_SCHEMA = {
  $id: "osborn-pa/goal",
  type: "object",
  required: ["id", "title", "horizon", "status", "source", "created_at", "updated_at"],
  properties: {
    id: SHARED_FIELD_SCHEMAS.id,
    title: SHARED_FIELD_SCHEMAS.text,
    horizon: enumSchema(GOAL_HORIZONS),
    status: enumSchema(GOAL_STATUSES),
    source: SHARED_FIELD_SCHEMAS.text,
    notes: optional({ type: "string" }),
    tags: SHARED_FIELD_SCHEMAS.string_list,
    due_date: optional({ type: "string" }),
    archived_at: optional({ type: "string" }),
    created_at: SHARED_FIELD_SCHEMAS.iso_datetime,
    updated_at: SHARED_FIELD_SCHEMAS.iso_datetime,
  },
};

export const SCHEDULE_ITEM_SCHEMA = {
  $id: "osborn-pa/schedule-item",
  type: "object",
  required: ["id", "title", "date", "category", "source", "created_at", "updated_at"],
  properties: {
    id: SHARED_FIELD_SCHEMAS.id,
    title: SHARED_FIELD_SCHEMAS.text,
    date: SHARED_FIELD_SCHEMAS.date,
    time_start: optional({ type: "string" }),
    time_end: optional({ type: "string" }),
    category: enumSchema(SCHEDULE_CATEGORIES),
    location: optional({ type: "string" }),
    participants: SHARED_FIELD_SCHEMAS.string_list,
    source: SHARED_FIELD_SCHEMAS.text,
    notes: optional({ type: "string" }),
    created_at: SHARED_FIELD_SCHEMAS.iso_datetime,
    updated_at: SHARED_FIELD_SCHEMAS.iso_datetime,
  },
};

export const KNOWLEDGE_ITEM_SCHEMA = {
  $id: "osborn-pa/knowledge-item",
  type: "object",
  required: ["id", "source_type", "channel", "title", "tags", "folder", "status", "created_at", "updated_at"],
  properties: {
    id: SHARED_FIELD_SCHEMAS.id,
    source_url: optional({ type: "string" }),
    source_type: enumSchema(KNOWLEDGE_SOURCE_TYPES),
    channel: enumSchema(INBOX_CHANNELS),
    title: SHARED_FIELD_SCHEMAS.text,
    summary: optional({ type: "string" }),
    content_markdown: optional({ type: "string" }),
    tags: SHARED_FIELD_SCHEMAS.string_list,
    folder: SHARED_FIELD_SCHEMAS.text,
    status: enumSchema(KNOWLEDGE_STATUSES),
    corpus_state: optional(enumSchema(KNOWLEDGE_CORPUS_STATES)),
    action_state: optional(enumSchema(KNOWLEDGE_ACTION_STATES)),
    review_after: optional({ type: "string" }),
    review_priority: optional({ type: "integer", minimum: 0, maximum: 100 }),
    digest: optional({ type: "string" }),
    author: optional({ type: "string" }),
    source_name: optional({ type: "string" }),
    read_at: optional({ type: "string" }),
    starred_at: optional({ type: "string" }),
    created_at: SHARED_FIELD_SCHEMAS.iso_datetime,
    updated_at: SHARED_FIELD_SCHEMAS.iso_datetime,
  },
};

export const AGENT_SCHEMA = {
  $id: "osborn-pa/agent",
  type: "object",
  required: ["id", "name", "role", "status", "created_at", "updated_at"],
  properties: {
    id: SHARED_FIELD_SCHEMAS.id,
    name: SHARED_FIELD_SCHEMAS.text,
    role: enumSchema(["core", "sub"]),
    description: optional({ type: "string" }),
    model: optional({ type: "string" }),
    icon: optional({ type: "string" }),
    color: optional({ type: "string" }),
    status: enumSchema(["active", "paused", "archived"]),
    created_at: SHARED_FIELD_SCHEMAS.iso_datetime,
    updated_at: SHARED_FIELD_SCHEMAS.iso_datetime,
  },
};

export const AGENT_DOCUMENT_SCHEMA = {
  $id: "osborn-pa/agent-document",
  type: "object",
  required: ["id", "agent_id", "filename", "content", "version", "updated_at"],
  properties: {
    id: SHARED_FIELD_SCHEMAS.id,
    agent_id: SHARED_FIELD_SCHEMAS.id,
    filename: SHARED_FIELD_SCHEMAS.text,
    title: optional({ type: "string" }),
    content: SHARED_FIELD_SCHEMAS.text,
    language: optional({ type: "string" }),
    version: { type: "number" },
    updated_at: SHARED_FIELD_SCHEMAS.iso_datetime,
  },
};

export const UNDERSTAND_REQUEST_SCHEMA = {
  $id: "osborn-pa/understand-request",
  type: "object",
  required: ["input"],
  properties: {
    input: SHARED_FIELD_SCHEMAS.text,
    input_type: { type: "string" },
    dry_run: { type: "boolean" },
    context: OBJECT_OR_NULL_SCHEMA,
  },
};

export const UNDERSTAND_CLASSIFICATION_SCHEMA = {
  $id: "osborn-pa/understand-classification",
  type: "object",
  required: ["type", "data"],
  properties: {
    type: enumSchema(UNDERSTAND_INTENT_TYPES),
    data: {
      type: "object",
      properties: {
        title: optional({ type: "string" }),
        text: optional({ type: "string" }),
        date: optional({ type: "string" }),
        timeStart: optional({ type: "string" }),
        timeEnd: optional({ type: "string" }),
        category: optional({ type: "string" }),
        note: optional({ type: "string" }),
        notes: optional({ type: "string" }),
        column: optional(enumSchema(GOAL_HORIZONS)),
        query_type: optional(enumSchema(UNDERSTAND_QUERY_TYPES)),
        range: optional(enumSchema(GOAL_HORIZONS)),
        search_date: optional({ type: "string" }),
        search_keyword: optional({ type: "string" }),
        correction_type: optional(enumSchema(UNDERSTAND_CORRECTION_TYPES)),
        details: optional({ type: "string" }),
        message: optional({ type: "string" }),
        remaining_items: optional(arrayOf({ type: "string" })),
        changes: OBJECT_OR_NULL_SCHEMA,
      },
    },
  },
};

export const UNDERSTAND_ACTION_RESULT_SCHEMA = {
  $id: "osborn-pa/understand-action-result",
  type: "object",
  required: ["action_taken"],
  properties: {
    action_taken: enumSchema(UNDERSTAND_ACTION_TYPES),
    reply: optional({ type: "string" }),
    pageId: optional({ type: "string" }),
    schedules: optional(arrayOf({ type: "object" })),
    goals: optional(arrayOf({ type: "object" })),
  },
};

export const UNDERSTAND_RESPONSE_SCHEMA = {
  $id: "osborn-pa/understand-response",
  type: "object",
  required: ["status", "action_taken", "summary", "reply_text", "details"],
  properties: {
    status: enumSchema(["success", "error"]),
    action_taken: enumSchema(UNDERSTAND_ACTION_TYPES),
    summary: SHARED_FIELD_SCHEMAS.text,
    reply_text: SHARED_FIELD_SCHEMAS.text,
    details: {
      type: "object",
      required: ["type"],
      properties: {
        type: enumSchema(UNDERSTAND_INTENT_TYPES),
      },
    },
    page_id: optional({ type: "string" }),
    schedules: optional(arrayOf({ type: "object" })),
    goals: optional(arrayOf({ type: "object" })),
    error: optional({ type: "string" }),
  },
};

export const DOMAIN_SCHEMAS = {
  inbox_item: INBOX_ITEM_SCHEMA,
  goal: GOAL_SCHEMA,
  schedule_item: SCHEDULE_ITEM_SCHEMA,
  knowledge_item: KNOWLEDGE_ITEM_SCHEMA,
  agent: AGENT_SCHEMA,
  agent_document: AGENT_DOCUMENT_SCHEMA,
  understand_request: UNDERSTAND_REQUEST_SCHEMA,
  understand_classification: UNDERSTAND_CLASSIFICATION_SCHEMA,
  understand_action_result: UNDERSTAND_ACTION_RESULT_SCHEMA,
  understand_response: UNDERSTAND_RESPONSE_SCHEMA,
};

export function getRequiredFields(schema) {
  return schema.required || [];
}
