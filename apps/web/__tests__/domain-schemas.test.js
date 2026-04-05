import {
  AGENT_DOCUMENT_SCHEMA,
  AGENT_SCHEMA,
  DOMAIN_SCHEMAS,
  GOAL_HORIZONS,
  GOAL_SCHEMA,
  INBOX_CHANNELS,
  INBOX_ITEM_SCHEMA,
  KNOWLEDGE_ITEM_SCHEMA,
  SCHEDULE_CATEGORIES,
  SCHEDULE_ITEM_SCHEMA,
  UNDERSTAND_ACTION_RESULT_SCHEMA,
  UNDERSTAND_ACTION_TYPES,
  UNDERSTAND_CLASSIFICATION_SCHEMA,
  UNDERSTAND_CORRECTION_TYPES,
  UNDERSTAND_INTENT_TYPES,
  UNDERSTAND_QUERY_TYPES,
  UNDERSTAND_REQUEST_SCHEMA,
  UNDERSTAND_RESPONSE_SCHEMA,
  getRequiredFields,
} from "@osborn-pa/domain";

describe("domain schemas", () => {
  it("exports all top-level domain schemas", () => {
    expect(Object.keys(DOMAIN_SCHEMAS)).toEqual([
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
  });

  it("goal schema uses the shared horizon enum", () => {
    expect(GOAL_SCHEMA.properties.horizon.enum).toEqual(GOAL_HORIZONS);
    expect(getRequiredFields(GOAL_SCHEMA)).toContain("title");
  });

  it("inbox item schema uses canonical channels", () => {
    expect(INBOX_ITEM_SCHEMA.properties.channel.enum).toEqual(INBOX_CHANNELS);
    expect(getRequiredFields(INBOX_ITEM_SCHEMA)).toContain("raw_input");
  });

  it("schedule schema uses schedule categories", () => {
    expect(SCHEDULE_ITEM_SCHEMA.properties.category.enum).toEqual(SCHEDULE_CATEGORIES);
    expect(getRequiredFields(SCHEDULE_ITEM_SCHEMA)).toContain("date");
  });

  it("knowledge schema keeps title and status required", () => {
    expect(getRequiredFields(KNOWLEDGE_ITEM_SCHEMA)).toContain("title");
    expect(getRequiredFields(KNOWLEDGE_ITEM_SCHEMA)).toContain("status");
  });

  it("agent schemas expose stable ids", () => {
    expect(AGENT_SCHEMA.$id).toBe("osborn-pa/agent");
    expect(AGENT_DOCUMENT_SCHEMA.$id).toBe("osborn-pa/agent-document");
  });

  it("understand request schema keeps input required", () => {
    expect(UNDERSTAND_REQUEST_SCHEMA.$id).toBe("osborn-pa/understand-request");
    expect(getRequiredFields(UNDERSTAND_REQUEST_SCHEMA)).toEqual(["input"]);
  });

  it("understand classification schema uses shared intent enums", () => {
    expect(UNDERSTAND_CLASSIFICATION_SCHEMA.properties.type.enum).toEqual(UNDERSTAND_INTENT_TYPES);
    expect(UNDERSTAND_CLASSIFICATION_SCHEMA.properties.data.properties.query_type.anyOf[0].enum).toEqual(UNDERSTAND_QUERY_TYPES);
    expect(UNDERSTAND_CLASSIFICATION_SCHEMA.properties.data.properties.correction_type.anyOf[0].enum).toEqual(UNDERSTAND_CORRECTION_TYPES);
  });

  it("understand action/result schemas expose stable action language", () => {
    expect(UNDERSTAND_ACTION_RESULT_SCHEMA.properties.action_taken.enum).toEqual(UNDERSTAND_ACTION_TYPES);
    expect(UNDERSTAND_RESPONSE_SCHEMA.properties.action_taken.enum).toEqual(UNDERSTAND_ACTION_TYPES);
    expect(getRequiredFields(UNDERSTAND_RESPONSE_SCHEMA)).toContain("reply_text");
  });
});
