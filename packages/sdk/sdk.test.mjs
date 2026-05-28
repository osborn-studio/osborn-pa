import assert from "node:assert/strict";
import {
  createInboxGoalPayload,
  createKnowledgeSavePayload,
  createUnderstandRequestPayload,
  createUnderstandResponsePayload,
} from "./src/index.js";

assert.deepEqual(
  createKnowledgeSavePayload({
    type: "url",
    content: " https://example.com/article ",
    channel: "chrome-clipper",
    extracted: { title: " Example ", content: " Body " },
  }),
  {
    type: "url",
    content: "https://example.com/article",
    channel: "chrome_clipper",
    strategy: "auto",
    extracted: {
      title: "Example",
      content: "Body",
    },
  }
);

assert.deepEqual(
  createInboxGoalPayload({ text: " finish report " }),
  {
    text: "finish report",
    column: "today",
    source: "telegram",
  }
);

assert.deepEqual(
  createUnderstandRequestPayload({
    input: " 明天下午三点开会 ",
    input_type: " text ",
    context: { chat_id: "telegram:123" },
    dry_run: true,
  }),
  {
    input: "明天下午三点开会",
    input_type: "text",
    context: { chat_id: "telegram:123" },
    dry_run: true,
  }
);

assert.deepEqual(
  createUnderstandResponsePayload({
    status: "success",
    action_taken: "创建日程",
    summary: " 已安排 ",
    reply_text: " 已安排 ",
    details: { type: "schedule", title: "会议" },
    page_id: " page-1 ",
  }),
  {
    status: "success",
    action_taken: "创建日程",
    summary: "已安排",
    reply_text: "已安排",
    details: { type: "schedule", title: "会议" },
    page_id: "page-1",
  }
);

console.log("sdk package ok");
