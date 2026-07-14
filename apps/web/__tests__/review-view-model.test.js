import { describe, expect, it } from "vitest";
import { groupReviewItems, reviewBadge } from "../lib/review/view-model.js";

describe("review view model", () => {
  it("keeps execution and knowledge decisions visually separate", () => {
    const grouped = groupReviewItems([
      { id: "1", lane: "knowledge", priority: 90 },
      { id: "2", lane: "execution", priority: 70 },
    ]);
    expect(grouped.knowledge.map((item) => item.id)).toEqual(["1"]);
    expect(grouped.execution.map((item) => item.id)).toEqual(["2"]);
    expect(reviewBadge(grouped)).toBe(2);
  });
});
