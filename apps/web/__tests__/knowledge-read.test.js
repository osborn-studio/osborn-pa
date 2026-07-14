import { describe, expect, it } from "vitest";
import { KNOWLEDGE_STATUS_EVENTS } from "../app/api/knowledge-read/route.js";

describe("knowledge read activity contract", () => {
  it("maps every supported state change to a timeline event", () => {
    expect(KNOWLEDGE_STATUS_EVENTS).toEqual({
      read: "knowledge.read",
      unread: "knowledge.unread",
      archive: "knowledge.archived",
      unarchive: "knowledge.unarchived",
      star: "knowledge.starred",
      unstar: "knowledge.unstarred",
    });
  });
});
