import assert from "node:assert/strict";
import { createKnowledgeSavePayload } from "./knowledge-contract.js";
import {
  KNOWLEDGE_CHANNEL_ALIASES,
  KNOWLEDGE_CHANNELS,
} from "./generated/domain-contracts.js";

assert.ok(KNOWLEDGE_CHANNELS.includes("chrome_clipper"));
assert.equal(KNOWLEDGE_CHANNEL_ALIASES["chrome-clipper"], "chrome_clipper");

const canonical = createKnowledgeSavePayload({
  type: "url",
  content: " https://example.com/article ",
  channel: "chrome-clipper",
  extracted: {
    title: " Example ",
    content: " Body ",
  },
});

assert.deepEqual(canonical, {
  type: "url",
  content: "https://example.com/article",
  channel: "chrome_clipper",
  extracted: {
    title: "Example",
    content: "Body",
  },
});

assert.throws(
  () => createKnowledgeSavePayload({ type: "url", content: "", channel: "chrome_clipper" }),
  /content must be a non-empty string/
);

console.log("clipper knowledge contract ok");

const { testRecovery } = await import('../clipper-recovery.test.mjs');
await testRecovery('chrome');
