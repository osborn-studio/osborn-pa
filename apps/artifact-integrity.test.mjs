import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GOAL_HORIZONS,
  INBOX_CHANNELS,
  KNOWLEDGE_CHANNEL_ALIASES,
  SCHEDULE_CATEGORIES,
  SCHEDULE_CATEGORY_ALIASES,
  UNDERSTAND_ACTION_TYPES,
  UNDERSTAND_INTENT_TYPES,
  UNDERSTAND_RESPONSE_STATUSES,
} from "../packages/domain/src/index.js";
import * as chromeContracts from "./clipper-chrome/generated/domain-contracts.js";
import * as safariContracts from "./clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/generated/domain-contracts.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const generatedJson = JSON.parse(
  readFileSync(resolve(repoRoot, "packages/domain/generated/contracts.json"), "utf8")
);

assert.equal(generatedJson.schema_version, 1);

assert.deepEqual(generatedJson.inbox_channels, INBOX_CHANNELS);
assert.deepEqual(generatedJson.knowledge_channel_aliases, KNOWLEDGE_CHANNEL_ALIASES);
assert.deepEqual(generatedJson.goal_horizons, GOAL_HORIZONS);
assert.deepEqual(generatedJson.schedule_categories, SCHEDULE_CATEGORIES);
assert.deepEqual(generatedJson.schedule_category_aliases, SCHEDULE_CATEGORY_ALIASES);
assert.deepEqual(generatedJson.understand_intent_types, UNDERSTAND_INTENT_TYPES);
assert.deepEqual(generatedJson.understand_action_types, UNDERSTAND_ACTION_TYPES);
assert.deepEqual(generatedJson.understand_response_statuses, UNDERSTAND_RESPONSE_STATUSES);

assert.deepEqual(chromeContracts.KNOWLEDGE_CHANNELS, INBOX_CHANNELS);
assert.deepEqual(chromeContracts.KNOWLEDGE_CHANNEL_ALIASES, KNOWLEDGE_CHANNEL_ALIASES);
assert.deepEqual(safariContracts.KNOWLEDGE_CHANNELS, INBOX_CHANNELS);
assert.deepEqual(safariContracts.KNOWLEDGE_CHANNEL_ALIASES, KNOWLEDGE_CHANNEL_ALIASES);
assert.deepEqual(chromeContracts, safariContracts);

console.log("artifact integrity ok");
