import { describe, expect, it } from "vitest";
import {
  deriveQuadrant,
  enrichProjectPriorityItem,
  sortProjectPriorityItems,
} from "../components/project-priority";

const NOW = new Date("2026-05-17T09:00:00+08:00");

describe("project priority matrix logic", () => {
  it("derives the four importance/urgency quadrants", () => {
    expect(deriveQuadrant(80, 80)).toBe("important_urgent");
    expect(deriveQuadrant(80, 20)).toBe("important_not_urgent");
    expect(deriveQuadrant(20, 80)).toBe("not_important_urgent");
    expect(deriveQuadrant(20, 20)).toBe("not_important_not_urgent");
  });

  it("keeps importance dominant while urgency can rise from time pressure", () => {
    const item = enrichProjectPriorityItem({
      id: "p1",
      title: "Strategic system",
      status: "active",
      importanceManual: 90,
      urgencyManual: 20,
      dueAt: "2026-05-19",
      stakeholders: [],
    }, NOW);

    expect(item.deadlinePressure).toBeGreaterThan(0);
    expect(item.dynamicUrgency).toBeGreaterThan(item.urgencyManual);
    expect(item.priorityScore).toBeGreaterThan(60);
    expect(item.priorityTier).toBe("P1");
  });

  it("lets important and urgent projects outrank noisy urgent work", () => {
    const sorted = sortProjectPriorityItems([
      {
        id: "noise",
        title: "Noisy request",
        status: "active",
        importanceManual: 30,
        urgencyManual: 85,
        stakeholders: [{ name: "Requester", influence: 50, sentiment: "neutral" }],
      },
      {
        id: "core",
        title: "Core project",
        status: "active",
        importanceManual: 88,
        urgencyManual: 60,
        stakeholders: [],
      },
    ], NOW);

    expect(sorted[0].id).toBe("core");
    expect(sorted[0].priorityTier).toBe("P0");
    expect(sorted[1].quadrant).toBe("not_important_urgent");
  });
});
