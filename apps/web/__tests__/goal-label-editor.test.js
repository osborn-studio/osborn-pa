import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, "..", rel), "utf-8");

const GOAL_BOARD = read("components/GoalBoard.jsx");
const TIDE = read("components/TideCalendar.jsx");
const NOTION_ROUTE = read("app/api/notion-goals/route.js");
const NOTION_GOALS = read("app/api/lib/repositories/notion-goals.js");
const CANONICAL_GOALS = read("app/api/lib/services/canonical-goals.js");

describe("Goal card labels and expanded editor", () => {
  it("GoalBoard accepts onPatchGoal and renders label/editor helpers", () => {
    expect(GOAL_BOARD).toMatch(/function GoalBoard\(\{[^}]*onPatchGoal[^}]*\}\)/);
    expect(GOAL_BOARD).toMatch(/function GoalLabelChip/);
    expect(GOAL_BOARD).toMatch(/function CardEditorModal/);
    expect(GOAL_BOARD).toMatch(/labelName/);
    expect(GOAL_BOARD).toMatch(/labelColor/);
  });

  it("card menu exposes edit and label actions before destructive actions", () => {
    expect(GOAL_BOARD).toMatch(/编辑卡片/);
    expect(GOAL_BOARD).toMatch(/设置标签/);
    expect(GOAL_BOARD.indexOf("编辑卡片")).toBeLessThan(GOAL_BOARD.indexOf("删除"));
  });

  it("uses explicit label color for the card stripe without falling back to column color", () => {
    expect(GOAL_BOARD).toMatch(/const color = goal\?\.labelColor \|\| \(name \? goal\?\.color : null\)/);
    expect(GOAL_BOARD).toMatch(/return name \|\| color \? \{ name, color: color \|\| "#5dafb8" \} : null/);
    expect(GOAL_BOARD).toMatch(/delete cardStyle\.borderLeft/);
    expect(GOAL_BOARD).toMatch(/borderLeftWidth:3,borderLeftStyle:"solid",borderLeftColor:label\?\.color\|\|"transparent"/);
    expect(GOAL_BOARD).not.toMatch(/borderLeftColor:label\?\.color\|\|g\.color\|\|col\.color/);
  });

  it("lets color-only labels save and update the board immediately", () => {
    expect(GOAL_BOARD).toMatch(/labelActive: Boolean\(goal\?\.labelName \|\| goal\?\.labelColor\)/);
    expect(GOAL_BOARD).toMatch(/labelColor:\(draft\.labelActive\|\|draft\.labelName\.trim\(\)\)\?draft\.labelColor:null/);
    expect(GOAL_BOARD).toMatch(/onClick=\{\(\)=>update\(\{labelColor:color,labelActive:true\}\)\}/);
    expect(TIDE).toMatch(/const next = applyGoalPatch\(/);
    expect(TIDE).toMatch(/setGoals\(next\.active\)/);
  });

  it("offers existing labels below the color swatches for quick reuse", () => {
    expect(GOAL_BOARD).toMatch(/function collectLabelOptions\(goals\)/);
    expect(GOAL_BOARD).toMatch(/const labelOptions=useMemo\(\(\)=>collectLabelOptions\(goals\),\[goals\]\)/);
    expect(GOAL_BOARD).toMatch(/labelOptions=\{labelOptions\}/);
    expect(GOAL_BOARD).toMatch(/aria-label="已有标签"/);
    expect(GOAL_BOARD).toMatch(/onClick=\{\(\)=>update\(\{labelName:label\.name,labelColor:label\.color,labelActive:true\}\)\}/);
  });

  it("expanded editor supports long title, note, color swatches, and save/cancel", () => {
    expect(GOAL_BOARD).toMatch(/textarea[\s\S]*value=\{draft\.text\}/);
    expect(GOAL_BOARD).toMatch(/textarea[\s\S]*value=\{draft\.note\}/);
    expect(GOAL_BOARD).toMatch(/LABEL_COLOR_SWATCHES\.map/);
    expect(GOAL_BOARD).toMatch(/保存修改/);
    expect(GOAL_BOARD).toMatch(/取消/);
  });

  it("lets the user remove an existing label", () => {
    expect(GOAL_BOARD).toMatch(/清除标签/);
    expect(GOAL_BOARD).toMatch(/update\(\{labelName:"",labelColor:null,labelActive:false\}\)/);
  });

  it("keeps the card menu reachable and the editor responsive on mobile", () => {
    expect(GOAL_BOARD).toMatch(/goal-card-actionable \.goal-card-menu-trigger[\s\S]*pointer-events: auto/);
    expect(GOAL_BOARD).toMatch(/goal-card-editor-modal/);
    expect(GOAL_BOARD).toMatch(/@media \(max-width: 720px\)[\s\S]*grid-template-columns: minmax\(0, 1fr\) !important/);
    expect(GOAL_BOARD).toMatch(/goal-card-editor-side[\s\S]*border-top: 1px solid/);
  });

  it("TideCalendar wires patchGoal into GoalBoard for modal saves", () => {
    expect(TIDE).toMatch(/onPatchGoal=\{patchGoal\}/);
  });

  it("data layer persists label fields in both canonical and Notion paths", () => {
    expect(CANONICAL_GOALS).toMatch(/label_name/);
    expect(CANONICAL_GOALS).toMatch(/label_color/);
    expect(CANONICAL_GOALS).toMatch(/export function goalPayloadToInsertRow/);
    expect(CANONICAL_GOALS).toMatch(/insert\.label_color = payload\.labelColor \|\| payload\.color/);
    expect(CANONICAL_GOALS).not.toMatch(/\n\s*color:\s*payload\.color/);
    expect(NOTION_ROUTE).toMatch(/createGoalCanonical\(payload, buildScope\(\{ userId \}\)\)/);
    expect(NOTION_ROUTE).not.toMatch(/const wire = \{ text: body\.text/);
    expect(NOTION_GOALS).toMatch(/props\.Label = \{ rich_text:/);
    expect(NOTION_GOALS).toMatch(/fields\.labelName/);
    expect(NOTION_GOALS).toMatch(/fields\.labelColor/);
  });
});
