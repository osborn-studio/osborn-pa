import { describe, expect, it } from "vitest";
import { computeKnowledgeFunnel, computeProductMetrics } from "../app/api/lib/services/product-metrics.js";

describe("privacy-safe product metrics", () => {
  it("computes capture-to-action within seven days without reading content", () => {
    const events = [
      { event_type: "knowledge.captured", entity_id: "k1", occurred_at: "2026-07-01T00:00:00Z", content: "private" },
      { event_type: "knowledge.captured", entity_id: "k2", occurred_at: "2026-07-01T00:00:00Z", content: "private" },
      { event_type: "knowledge.actionized", entity_id: "k1", occurred_at: "2026-07-05T00:00:00Z", content: "private" },
      { event_type: "knowledge.actionized", entity_id: "k2", occurred_at: "2026-07-10T00:00:00Z", content: "private" },
    ];
    expect(computeKnowledgeFunnel(events)).toEqual({ captured: 2, actionized_7d: 1, rate: 0.5 });
    expect(JSON.stringify(computeProductMetrics(events))).not.toContain("private");
    expect(JSON.stringify(computeProductMetrics(events))).not.toContain("content");
  });
});
