import assert from "node:assert/strict";
import {
  createGoalPatchPayload,
  createGoalPayload,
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
  createKnowledgeSavePayload({
    type: "url",
    content: "https://example.com",
    channel: "ima",
    external: {
      id: " ima-42 ",
      source_path: " 陈斌的知识库/AI/article.md ",
      source_name: " IMA ",
      imported_at: " 2026-07-14T08:00:00.000Z ",
    },
  }),
  {
    type: "url",
    content: "https://example.com",
    channel: "ima",
    strategy: "auto",
    extracted: undefined,
    external: {
      id: "ima-42",
      source_path: "陈斌的知识库/AI/article.md",
      source_name: "IMA",
      imported_at: "2026-07-14T08:00:00.000Z",
    },
  }
);

assert.equal(
  createKnowledgeSavePayload({ type: "url", content: "https://example.com" }).external,
  undefined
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
  createGoalPayload({
    text: " improve workbench ",
    column: "today",
    source: "manual",
    labelName: " 提升生产力 ",
    labelColor: " #5dafb8 ",
  }),
  {
    text: "improve workbench",
    column: "today",
    source: "manual",
    note: "",
    status: "todo",
    labelName: "提升生产力",
    labelColor: "#5dafb8",
    color: "#5dafb8",
  }
);

assert.deepEqual(
  createGoalPatchPayload({
    labelName: " 优化生产关系 ",
    labelColor: " #e8a93e ",
  }),
  {
    labelName: "优化生产关系",
    labelColor: "#e8a93e",
    color: "#e8a93e",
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
