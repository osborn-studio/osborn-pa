import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const BOARD = fs.readFileSync(path.join(process.cwd(), "components/GoalBoard.jsx"), "utf8");
const TIDE = fs.readFileSync(path.join(process.cwd(), "components/TideCalendar.jsx"), "utf8");

describe("GoalBoard column menu", () => {
  it("adds a title-side menu for column copy, move, and delete actions", () => {
    expect(BOARD).toMatch(/function ColumnHeaderMenu/);
    expect(BOARD).toMatch(/aria-label=\{`\$\{col\.label\} 更多看板操作`\}/);
    expect(BOARD).toMatch(/复制本看板/);
    expect(BOARD).toMatch(/移动到/);
    expect(BOARD).toMatch(/targetColumns=\{visibleColumns\.filter\(target=>target\.id!==col\.id\)\}/);
    expect(BOARD).toMatch(/onMoveColumn=\{targetId=>typeof onMoveColumn==="function"&&onMoveColumn\(col\.id,targetId\)\}/);
    expect(BOARD).toMatch(/targetColumns\.map\(target=>/);
    expect(BOARD).toMatch(/disabled=\{itemCount===0\}/);
    expect(BOARD).toMatch(/删除看板/);
  });

  it("protects Inbox and stores hidden columns as a recoverable view preference", () => {
    expect(BOARD).toMatch(/HIDDEN_COLUMNS_STORAGE_KEY/);
    expect(BOARD).toMatch(/REQUIRED_COLUMN_IDS = new Set\(\["inbox"\]\)/);
    expect(BOARD).toMatch(/目标 Inbox/);
    expect(BOARD).toMatch(/恢复 \{col\.short\}/);
  });

  it("requires a double check before deleting a board column", () => {
    expect(BOARD).toMatch(/const firstCheck = window\.confirm/);
    expect(BOARD).toMatch(/const secondCheck = window\.prompt/);
    expect(BOARD).toMatch(/secondCheck !== col\.short/);
    expect(BOARD).toMatch(/输入「\$\{col\.short\}」以删除该看板/);
  });

  it("wires copy, move, and delete column callbacks through TideCalendar", () => {
    expect(TIDE).toMatch(/const copyGoalColumn = useCallback/);
    expect(TIDE).toMatch(/const moveGoalColumn = useCallback/);
    expect(TIDE).toMatch(/body: JSON\.stringify\(\{ column: toColumnId, ifUnmodifiedSince: goal\.updatedAt \|\| goal\.updated_at \|\| null \}\)/);
    expect(TIDE).toMatch(/已移动 \$\{affected\.length\} 张卡片到\$\{target\}/);
    expect(TIDE).toMatch(/const deleteGoalColumn = useCallback/);
    expect(TIDE).toMatch(/onCopyColumn=\{copyGoalColumn\}/);
    expect(TIDE).toMatch(/onMoveColumn=\{moveGoalColumn\}/);
    expect(TIDE).toMatch(/onDeleteColumn=\{deleteGoalColumn\}/);
  });
});
