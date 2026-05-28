import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = fs.readFileSync(path.join(process.cwd(), "components/GoalPriorityMatrix.jsx"), "utf8");
const TIDE = fs.readFileSync(path.join(process.cwd(), "components/TideCalendar.jsx"), "utf8");
const PROJECT_SRC = fs.readFileSync(path.join(process.cwd(), "components/ProjectPriorityMatrix.jsx"), "utf8");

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

  it("adds goals from the priority board with current time filter and default priority values", () => {
    expect(SRC).toMatch(/DEFAULT_GOAL_PRIORITY/);
    expect(SRC).toMatch(/const \[newGoalText, setNewGoalText\]/);
    expect(SRC).toMatch(/const \[addError, setAddError\]/);
    expect(SRC).toMatch(/const \[addingGoal, setAddingGoal\]/);
    expect(SRC).toMatch(/function columnForNewGoal\(timeFilter\)/);
    expect(SRC).toMatch(/return timeFilter === "all" \? "inbox" : timeFilter/);
    expect(SRC).toMatch(/const newGoalColumn = columnForNewGoal\(timeFilter\)/);
    expect(SRC).toMatch(/const newGoalColumnLabel = \(COLS\.find\(col => col\.id === newGoalColumn\)\?\.label \|\| "目标 Inbox"\)/);
    expect(SRC).toMatch(/function addPriorityGoal|const addPriorityGoal =/);
    expect(SRC).toMatch(/column:\s*newGoalColumn/);
    expect(SRC).toMatch(/useState\(DEFAULT_GOAL_PRIORITY\.importanceManual\)/);
    expect(SRC).toMatch(/useState\(DEFAULT_GOAL_PRIORITY\.urgencyManual\)/);
    expect(SRC).toMatch(/upsertGoalPriorityNote\(["'][^"']*["'],\s*\{\s*importanceManual:\s*newImportance,\s*urgencyManual:\s*newUrgency/s);
    expect(SRC).toMatch(/aria-label=["']新增轻重缓急目标["']/);
    expect(SRC).toMatch(/placeholder=\{`新增目标到 \$\{newGoalColumnLabel\}`\}/);
    expect(SRC).toMatch(/const created = await onAddGoal|created = await onAddGoal/);
    expect(SRC).toMatch(/if \(!created\) \{/);
    expect(SRC).toMatch(/setAddError\("新增失败，请稍后重试"\)/);
    expect(SRC).not.toMatch(/setTimeFilter\("all"\)/);
    expect(SRC).toMatch(/setQuadrantFilter\("all"\)/);
    expect(SRC).toMatch(/setSelectedId\(created\.id \|\| null\)/);
    expect(TIDE).toMatch(/onAddGoal=\{addGoal\}/);
    expect(TIDE).toMatch(/const res = await fetch\("\/api\/notion-goals"/);
    expect(TIDE).toMatch(/const created = await res\.json\(\)\.catch\(\(\) => null\)/);
    expect(TIDE).toMatch(/if \(!res\.ok\) \{/);
    expect(TIDE).toMatch(/setGoals\(prev => \[created, \.\.\.prev\.filter\(goal => goal\.id !== created\.id\)\]\)/);
    expect(TIDE).toMatch(/return created/);
  });

  it("places add controls at the bottom of the left-side lists", () => {
    const goalLeftPane = SRC.match(/<section style=\{styles\.leftPane\} aria-label="目标优先级列表">[\s\S]*?<\/section>\s*<button/)?.[0] || "";
    expect(goalLeftPane).toMatch(/<div style=\{styles\.tableWrap\}>[\s\S]*<\/div>\s*<div style=\{styles\.addGoalBar\} aria-label="新增轻重缓急目标">/);
    expect(SRC.indexOf("styles.addGoalBar")).toBeGreaterThan(SRC.indexOf("styles.tableWrap"));

    const projectLeftPane = PROJECT_SRC.match(/<section style=\{styles\.leftPane\} aria-label="项目优先级表格">[\s\S]*?<\/section>\s*<button/)?.[0] || "";
    expect(projectLeftPane).toMatch(/<ProjectPriorityTable[\s\S]*\/>\s*<form onSubmit=\{addProject\} style=\{styles\.addForm\} aria-label="新增要事矩阵项目">/);
    expect(PROJECT_SRC.indexOf("<form onSubmit={addProject}")).toBeGreaterThan(PROJECT_SRC.indexOf("<ProjectPriorityTable"));
  });

  it("supports a horizontally draggable split between the goal list and matrix", () => {
    expect(SRC).toMatch(/GOAL_PRIORITY_SPLIT_STORAGE_KEY = "tidecal:goal-priority-split-v1"/);
    expect(SRC).toMatch(/function clampSplitRatio/);
    expect(SRC).toMatch(/const \[splitRatio, setSplitRatio\] = useState\(45\)/);
    expect(SRC).toMatch(/const splitDragCleanupRef = useRef\(null\)/);
    expect(SRC).toMatch(/const layoutRef = useRef\(null\)/);
    expect(SRC).toMatch(/ld\(GOAL_PRIORITY_SPLIT_STORAGE_KEY,\s*45\)/);
    expect(SRC).toMatch(/sv\(GOAL_PRIORITY_SPLIT_STORAGE_KEY,\s*splitRatio\)/);
    expect(SRC).toMatch(/const beginSplitDrag = event =>/);
    expect(SRC).toMatch(/gridTemplateColumns:\s*`\$\{splitRatio\}fr 10px \$\{100 - splitRatio\}fr`/);
    expect(SRC).toMatch(/aria-label="调整轻重缓急左右面板宽度"/);
    expect(SRC).toMatch(/onPointerDown=\{beginSplitDrag\}/);
    expect(SRC).toMatch(/styles\.splitHandle/);
    expect(SRC).toMatch(/styles\.splitGrip/);
  });

  it("uses the Time column dropdown for board moves and respects hidden boards", () => {
    expect(SRC).toMatch(/HIDDEN_COLUMNS_STORAGE_KEY = "tidecal:goal-board-hidden-columns-v1"/);
    expect(SRC).toMatch(/function loadHiddenColumnIds/);
    expect(SRC).toMatch(/const \[hiddenColumnIds, setHiddenColumnIds\]/);
    expect(SRC).toMatch(/const availableGoalColumns = useMemo/);
    expect(SRC).toMatch(/COLS\.filter\(col => !hiddenColumnIds\.includes\(col\.id\)\)/);
    expect(SRC).toMatch(/function GoalTimeDropdown/);
    expect(SRC).toMatch(/aria-label=\{`选择目标时间看板 \$\{goal\.text\}`\}/);
    expect(SRC).toMatch(/role="menuitemcheckbox"/);
    expect(SRC).toMatch(/onMoveColumn\(goal\.id, col\.id\)/);
    const timeBlock = SRC.match(/function GoalTimeDropdown[\s\S]*?\n}\n\nfunction GoalActionDropdown/)?.[0] || "";
    expect(timeBlock).not.toMatch(/归档/);
    expect(timeBlock).not.toMatch(/删除/);
  });

  it("keeps the action dropdown focused on archive and delete only", () => {
    expect(SRC).toMatch(/const \[actionMenuGoalId, setActionMenuGoalId\]/);
    expect(SRC).toMatch(/aria-label=\{`打开目标操作菜单 \$\{goal\.text\}`\}/);
    expect(SRC).toMatch(/role="menu"/);
    expect(SRC).toMatch(/role="menuitemcheckbox"/);
    expect(SRC).toMatch(/aria-checked="false"/);
    expect(SRC).toMatch(/归档/);
    expect(SRC).toMatch(/删除/);
    const actionBlock = SRC.match(/function GoalActionDropdown[\s\S]*?\n}\n\nexport default/)?.[0] || "";
    expect(actionBlock).not.toMatch(/COLS\.map/);
    expect(actionBlock).not.toMatch(/onMoveColumn/);
    expect(actionBlock).not.toMatch(/目标看板/);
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
