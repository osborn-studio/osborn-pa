import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = fs.readFileSync(path.join(process.cwd(), "components/GoalBoard.jsx"), "utf8");

describe("GoalBoard add destination routing", () => {
  it("stores the add form target column in an explicit draft state", () => {
    expect(SRC).toMatch(/const \[addDraft,setAddDraft\]=useState\(\{openColumnId:null,targetColumnId:null,text:""\}\)/);
    expect(SRC).toMatch(/setAddDraft\(\{openColumnId:col\.id,targetColumnId:col\.id,text:""\}\)/);
    expect(SRC).toMatch(/const targetColumn=addDraft\.targetColumnId\|\|addDraft\.openColumnId/);
  });

  it("submits the explicit draft target as both column and client intent", () => {
    expect(SRC).toMatch(/onAdd\(enrichTitle\(text\),\{column:targetColumn,clientColumnIntent:targetColumn\}\)/);
    expect(SRC).not.toContain("sub(col.id)");
  });

  it("shows and exposes the destination column in the add form", () => {
    expect(SRC).toMatch(/data-goal-add-form/);
    expect(SRC).toMatch(/data-goal-open-column=\{col\.id\}/);
    expect(SRC).toMatch(/data-goal-target-column=\{selectedColumn\.id\}/);
    expect(SRC).toMatch(/添加到/);
    expect(SRC).toMatch(/<select/);
    expect(SRC).toMatch(/aria-label=\{`选择新增目标看板，当前为\$\{selectedColumn\.label\}`\}/);
    expect(SRC).toMatch(/data-goal-add-open=\{col\.id\}/);
    expect(SRC).toMatch(/aria-label=\{`在\$\{col\.label\}添加卡片`\}/);
  });
});
