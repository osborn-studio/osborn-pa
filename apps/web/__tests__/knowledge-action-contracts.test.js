import { describe, expect, it } from "vitest";
import {
  INBOX_CHANNELS,
  KNOWLEDGE_ACTION_STATES,
  KNOWLEDGE_CORPUS_STATES,
  REVIEW_ACTIONS,
} from "@osborn-pa/domain";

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
});
