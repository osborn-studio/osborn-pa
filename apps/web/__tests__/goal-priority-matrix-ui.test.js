import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = fs.readFileSync(path.join(process.cwd(), "components/GoalPriorityMatrix.jsx"), "utf8");
const TIDE = fs.readFileSync(path.join(process.cwd(), "components/TideCalendar.jsx"), "utf8");

describe("GoalPriorityMatrix time filters", () => {
  it("exposes the first time-dimension filters beside the title", () => {
    expect(SRC).toMatch(/const TIME_FILTERS = \[/);
    expect(SRC).toMatch(/id: "today", label: "今日"/);
    expect(SRC).toMatch(/id: "tomorrow", label: "明日"/);
    expect(SRC).toMatch(/id: "this_week", label: "本周"/);
    expect(SRC).toMatch(/id: "next_week", label: "下周"/);
    expect(SRC).toMatch(/aria-label="时间维度筛选"/);
  });

  it("uses one visible goal collection for both the table and matrix chips", () => {
    expect(SRC).toMatch(/const \[timeFilter, setTimeFilter\]/);
    expect(SRC).toMatch(/const timeScopedGoals = useMemo/);
    expect(SRC).toMatch(/const visibleRawGoals = useMemo/);
    expect(SRC).toMatch(/sortGoalsForPriorityList\(visibleRawGoals, sortMode\)/);
    expect(SRC).toMatch(/visibleEnriched\.map\(goal => \(/);
  });

  it("mounts the goal priority matrix from the top-level priority entry", () => {
    const ganttBlocks = TIDE.match(/view === "gantt"[\s\S]*?<\/ErrorBoundary>/g) || [];

    expect(ganttBlocks.length).toBeGreaterThanOrEqual(1);
    for (const block of ganttBlocks) {
      expect(block).toMatch(/<GoalPriorityMatrix goals=\{goals\} onPatchGoal=\{patchGoal\}/);
      expect(block).not.toMatch(/<ProjectPriorityMatrix/);
    }
  });
});
