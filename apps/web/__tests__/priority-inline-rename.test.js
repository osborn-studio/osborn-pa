import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const GOAL_MATRIX = fs.readFileSync(path.join(process.cwd(), "components/GoalPriorityMatrix.jsx"), "utf8");
const PROJECT_MATRIX = fs.readFileSync(path.join(process.cwd(), "components/ProjectPriorityMatrix.jsx"), "utf8");

describe("priority matrices inline rename", () => {
  it("lets goal priority rows rename goals through onPatchGoal({ text })", () => {
    expect(GOAL_MATRIX).toMatch(/function InlineNameEditor/);
    expect(GOAL_MATRIX).toMatch(/const renameGoal = \(goalId,\s*text\) =>/);
    expect(GOAL_MATRIX).toMatch(/onPatchGoal\(goalId,\s*\{\s*text\s*\}\)/);
    expect(GOAL_MATRIX).toMatch(/ariaLabel=\{`改名目标 \$\{goal\.text\}`\}/);
    expect(GOAL_MATRIX).toMatch(/<GoalChip[\s\S]*?onRename=\{renameGoal\}/);
  });

  it("lets project priority table and canvas cards rename projects inline", () => {
    expect(PROJECT_MATRIX).toMatch(/function InlineNameEditor/);
    expect(PROJECT_MATRIX).toMatch(/ariaLabel=\{`改名项目 \$\{item\.title\}`\}/);
    expect(PROJECT_MATRIX).toMatch(/onSave=\{title => onUpdate\(item\.id,\s*\{\s*title\s*\}\)\}/);
    expect(PROJECT_MATRIX).toMatch(/onRename=\{\(id,\s*title\) => updateItem\(id,\s*\{\s*title\s*\}\)\}/);
  });

  it("supports Enter to save and Escape to cancel like the goal board editor", () => {
    expect(GOAL_MATRIX).toMatch(/e\.key === "Enter" && !e\.shiftKey/);
    expect(GOAL_MATRIX).toMatch(/e\.key === "Escape"/);
    expect(PROJECT_MATRIX).toMatch(/e\.key === "Enter" && !e\.shiftKey/);
    expect(PROJECT_MATRIX).toMatch(/e\.key === "Escape"/);
  });
});
