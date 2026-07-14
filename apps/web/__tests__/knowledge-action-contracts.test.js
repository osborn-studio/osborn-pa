import { describe, expect, it } from "vitest";
import {
  INBOX_CHANNELS,
  KNOWLEDGE_ACTION_STATES,
  KNOWLEDGE_CORPUS_STATES,
  REVIEW_ACTIONS,
} from "@osborn-pa/domain";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const testDir = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(resolve(testDir, "..", path), "utf8");

describe("knowledge action contracts", () => {
  it("exports additive channels and lifecycle values", () => {
    expect(INBOX_CHANNELS).toEqual(expect.arrayContaining(["ima", "feishu"]));
    expect(KNOWLEDGE_CORPUS_STATES).toEqual(["pending", "ready", "skipped"]);
    expect(KNOWLEDGE_ACTION_STATES).toEqual(["pending", "converted", "dismissed"]);
    expect(REVIEW_ACTIONS).toEqual([
      "add_to_corpus",
      "create_goal",
      "create_calendar",
      "create_radar_signal",
      "archive",
      "snooze",
      "dismiss",
    ]);
  });

  it("keeps service-role routes behind session or private integration auth", () => {
    for (const path of [
      "app/api/review-queue/route.js",
      "app/api/knowledge-actionize/route.js",
      "app/api/timeline/route.js",
      "app/api/journal/route.js",
      "app/api/product-metrics/route.js",
    ]) {
      expect(read(path)).toContain("resolveAuthorizedUser");
    }
    expect(read("components/review/ReviewQueue.jsx")).not.toContain("NEXT_PUBLIC_INBOX_TOKEN");
    expect(read("components/HumanerDiary.jsx")).not.toContain("NEXT_PUBLIC_INBOX_TOKEN");
  });
});
