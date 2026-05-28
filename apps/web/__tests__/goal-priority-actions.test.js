import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const MATRIX = fs.readFileSync(path.join(process.cwd(), "components/GoalPriorityMatrix.jsx"), "utf8");
const TIDE = fs.readFileSync(path.join(process.cwd(), "components/TideCalendar.jsx"), "utf8");

describe("GoalPriorityMatrix actions", () => {
  it("adds an action column after the time dimension", () => {
    expect(MATRIX).toMatch(/<th style=\{styles\.th\}>操作<\/th>/);
    expect(MATRIX).toMatch(/Archive/);
    expect(MATRIX).toMatch(/删除/);
    expect(MATRIX).toMatch(/colSpan=\{6\}/);
  });

  it("wires Archive to done plus existing archive flow", () => {
    expect(TIDE).toMatch(/const achieveAndArchiveGoal = useCallback/);
    expect(TIDE).toMatch(/patchGoal\(id,\s*\{\s*done:\s*true,\s*doneAt:\s*todayStr\(\)\s*\}\)/);
    expect(TIDE).toMatch(/archiveGoal\(id\)/);
    expect(TIDE).toMatch(/onArchiveGoal=\{achieveAndArchiveGoal\}/);
  });

  it("wires delete to the existing goal delete behavior", () => {
    expect(TIDE).toMatch(/onDeleteGoal=\{deleteGoal\}/);
    expect(MATRIX).toMatch(/onClick=\{\(\) => deleteGoal\(goal\.id\)\}/);
  });
});
