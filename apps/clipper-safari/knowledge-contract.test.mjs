import assert from "node:assert/strict";
import {
  KNOWLEDGE_CHANNEL_ALIASES,
  KNOWLEDGE_CHANNELS,
} from "./OSBORN Clipper/Shared (Extension)/Resources/generated/domain-contracts.js";
import { createKnowledgeSavePayload } from "./OSBORN Clipper/Shared (Extension)/Resources/knowledge-contract.js";

assert.ok(KNOWLEDGE_CHANNELS.includes("safari_clipper"));
assert.equal(KNOWLEDGE_CHANNEL_ALIASES["safari-clipper"], "safari_clipper");

const canonical = createKnowledgeSavePayload({
  type: "url",
  content: " https://example.com/article ",
  channel: "safari-clipper",
  extracted: {
    title: " Example ",
    content: " Body ",
  },
});

assert.deepEqual(canonical, {
  type: "url",
  content: "https://example.com/article",
  channel: "safari_clipper",
  extracted: {
    title: "Example",
    content: "Body",
  },
});

console.log("safari clipper knowledge contract ok");

const { testRecovery } = await import('../clipper-recovery.test.mjs');
await testRecovery('safari');
