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

  it("uses a checkbox-style dropdown for row actions instead of inline action buttons", () => {
    expect(SRC).toMatch(/const \[actionMenuGoalId, setActionMenuGoalId\]/);
    expect(SRC).toMatch(/aria-label=\{`打开目标操作菜单 \$\{goal\.text\}`\}/);
    expect(SRC).toMatch(/role="menu"/);
    expect(SRC).toMatch(/role="menuitemcheckbox"/);
    expect(SRC).toMatch(/aria-checked="false"/);
    expect(SRC).toMatch(/归档/);
    expect(SRC).toMatch(/删除/);
    expect(SRC).not.toMatch(/styles\.archiveButton/);
    expect(SRC).not.toMatch(/styles\.deleteButton/);
  });

  it("keeps the goal priority matrix and project matrix as separate top-level entries", () => {
    expect(TIDE).toMatch(/import\s+ProjectPriorityMatrix\s+from\s+["']\.\/ProjectPriorityMatrix["']/);
    expect(TIDE).not.toMatch(/const \[priorityMode, setPriorityMode\]/);
    expect(TIDE).not.toMatch(/function renderPrioritySurface|const renderPrioritySurface = \(\) =>/);
    expect(TIDE).toMatch(/label: "轻重缓急"/);
    expect(TIDE).toMatch(/label: "要事矩阵"/);
    expect(TIDE).toMatch(/view === "priority"/);
    expect(TIDE).toMatch(/view === "matrix"/);
    expect(TIDE).toMatch(/<GoalPriorityMatrix goals=\{goals\} onPatchGoal=\{patchGoal\}/);
    expect(TIDE).toMatch(/<ProjectPriorityMatrix \/>/);
  });
});
