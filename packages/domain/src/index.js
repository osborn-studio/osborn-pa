export {
  INBOX_CHANNELS,
  KNOWLEDGE_CHANNEL_ALIASES,
  INBOX_ITEM_TYPES,
  GOAL_HORIZONS,
  GOAL_STATUSES,
  SCHEDULE_CATEGORIES,
  SCHEDULE_CATEGORY_ALIASES,
  KNOWLEDGE_SOURCE_TYPES,
  KNOWLEDGE_STATUSES,
  KNOWLEDGE_CORPUS_STATES,
  KNOWLEDGE_ACTION_STATES,
  REVIEW_LANES,
  REVIEW_STATUSES,
  REVIEW_ACTIONS,
  UNDERSTAND_INTENT_TYPES,
  UNDERSTAND_QUERY_TYPES,
  UNDERSTAND_CORRECTION_TYPES,
  UNDERSTAND_ACTION_TYPES,
  UNDERSTAND_RESPONSE_STATUSES,
} from "./values.js";

export function isOneOf(value, allowed) {
  return allowed.includes(value);
}

export function assertOneOf(value, allowed, fieldName) {
  if (!isOneOf(value, allowed)) {
    throw new Error(`${fieldName} must be one of: ${allowed.join(", ")}`);
  }
  return value;
}

export function asNonEmptyString(value, fieldName) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

export function asOptionalString(value) {
  if (value == null) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export { REPOSITORY_CONTRACTS, assertRepositoryContract } from "./repositories.js";
export { resolveGoalRollovers, resolveMorningPriorities } from "./life-os.js";
export {
  DOMAIN_SCHEMAS,
  SHARED_FIELD_SCHEMAS,
  INBOX_ITEM_SCHEMA,
  GOAL_SCHEMA,
  SCHEDULE_ITEM_SCHEMA,
  KNOWLEDGE_ITEM_SCHEMA,
  AGENT_SCHEMA,
  AGENT_DOCUMENT_SCHEMA,
  UNDERSTAND_REQUEST_SCHEMA,
  UNDERSTAND_CLASSIFICATION_SCHEMA,
  UNDERSTAND_ACTION_RESULT_SCHEMA,
  UNDERSTAND_RESPONSE_SCHEMA,
  getRequiredFields,
} from "./schemas.js";
