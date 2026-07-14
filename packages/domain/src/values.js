export const INBOX_CHANNELS = [
  "telegram",
  "wechat",
  "discord",
  "chrome_clipper",
  "safari_clipper",
  "mobile_clip",
  "webhook",
  "manual",
  "ima",
  "feishu",
];

export const KNOWLEDGE_CHANNEL_ALIASES = {
  telegram: "telegram",
  wechat: "wechat",
  discord: "discord",
  "chrome-clipper": "chrome_clipper",
  chrome_clipper: "chrome_clipper",
  "safari-clipper": "safari_clipper",
  safari_clipper: "safari_clipper",
  "mobile-clip": "mobile_clip",
  mobile_clip: "mobile_clip",
  webhook: "webhook",
  manual: "manual",
};

export const INBOX_ITEM_TYPES = [
  "goal",
  "schedule",
  "knowledge_url",
  "knowledge_text",
  "voice_command",
  "agent_update",
  "unknown",
];

export const GOAL_HORIZONS = [
  "inbox",
  "today",
  "tomorrow",
  "this_week",
  "next_week",
  "this_month",
  "next_month",
  "this_year",
  "lifetime",
];

export const GOAL_STATUSES = [
  "todo",
  "in_progress",
  "done",
  "blocked",
  "deferred",
  "cancelled",
];

export const SCHEDULE_CATEGORIES = [
  "work",
  "family",
  "event",
  "health",
  "travel",
  "other",
];

export const SCHEDULE_CATEGORY_ALIASES = {
  Work: "work",
  work: "work",
  Family: "family",
  family: "family",
  Event: "event",
  event: "event",
  Health: "health",
  health: "health",
  Travel: "travel",
  travel: "travel",
  Other: "other",
  other: "other",
};

export const KNOWLEDGE_SOURCE_TYPES = [
  "webpage",
  "wechat_article",
  "youtube",
  "bookmark",
  "note_clip",
  "document",
];

export const KNOWLEDGE_STATUSES = [
  "unread",
  "reading",
  "read",
  "archived",
];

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

export const UNDERSTAND_INTENT_TYPES = [
  "schedule",
  "goal",
  "update",
  "delete",
  "query",
  "correction",
  "unknown",
];

export const UNDERSTAND_QUERY_TYPES = [
  "schedule",
  "goal",
];

export const UNDERSTAND_CORRECTION_TYPES = [
  "reclassify",
  "modify",
];

export const UNDERSTAND_ACTION_TYPES = [
  "创建日程",
  "创建目标",
  "查询日程",
  "查询目标",
  "更新",
  "更新-待选择",
  "删除",
  "删除-待选择",
  "纠正",
  "无法识别",
];

export const UNDERSTAND_RESPONSE_STATUSES = [
  "success",
  "error",
];
