import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { applyGoalPatch } from "../components/goal-patch-state.js";

const TIDE = fs.readFileSync(path.join(process.cwd(), "components/TideCalendar.jsx"), "utf8");
const NOTION_ROUTE = fs.readFileSync(path.join(process.cwd(), "app/api/notion-goals/route.js"), "utf8");

function patchGoalSource() {
  return TIDE.match(/const patchGoal = useCallback\([\s\S]*?\n  \}, \[[^\]]*\]\);/)?.[0] || "";
}

describe("fast goal patches", () => {
  it("moves a goal between time columns without mutating either list", () => {
    const active = [
      { id: "goal-1", text: "Ship", column: "today", archived: false },
      { id: "goal-2", text: "Read", column: "this_week", archived: false },
    ];
    const archived = [{ id: "goal-3", text: "Old", column: "inbox", archived: true }];

    const next = applyGoalPatch(active, archived, "goal-1", { column: "next_week" });

    expect(next.active.find(goal => goal.id === "goal-1")?.column).toBe("next_week");
    expect(next.archived).toEqual(archived);
    expect(active[0].column).toBe("today");
    expect(next.active).not.toBe(active);
  });

  it("moves archived and restored goals to the correct collection immediately", () => {
    const active = [{ id: "goal-1", text: "Ship", column: "today", archived: false }];

    const archivedResult = applyGoalPatch(active, [], "goal-1", { archived: true });
    expect(archivedResult.active).toEqual([]);
    expect(archivedResult.archived).toEqual([
      { id: "goal-1", text: "Ship", column: "today", archived: true },
    ]);

    const restoredResult = applyGoalPatch(
      archivedResult.active,
      archivedResult.archived,
      "goal-1",
      { archived: false },
    );
    expect(restoredResult.archived).toEqual([]);
    expect(restoredResult.active).toEqual([
      { id: "goal-1", text: "Ship", column: "today", archived: false },
    ]);
  });

  it("uses the canonical cloud API and does not full-refresh after a single patch", () => {
    const source = patchGoalSource();

    expect(TIDE).toMatch(/const GOALS_API = "\/api\/life\/goals"/);
    expect(source).toMatch(/applyGoalPatch\(/);
    expect(source).toMatch(/const requestFields = fields\.column !== undefined/);
    expect(source).toMatch(/ifUnmodifiedSince: currentGoal\?\.updatedAt \|\| currentGoal\?\.updated_at \|\| null/);
    expect(source).toMatch(/url: `\$\{GOALS_API\}\?id=/);
    expect(source).toMatch(/body: requestFields/);
    expect(source).not.toMatch(/fetchNotionGoals\(/);
  });

  it("keeps the Notion compatibility mirror outside the response path", () => {
    expect(NOTION_ROUTE).toMatch(/import \{ waitUntil \} from "@vercel\/functions"/);
    expect(NOTION_ROUTE).toMatch(/waitUntil\(mirrorToNotionCreate\(/);
    expect(NOTION_ROUTE).toMatch(/waitUntil\(mirrorToNotionUpdate\(/);
    expect(NOTION_ROUTE).not.toMatch(/await mirrorToNotionCreate\(/);
    expect(NOTION_ROUTE).not.toMatch(/await mirrorToNotionUpdate\(/);
  });
});
