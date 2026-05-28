'use client';

import { useEffect, useMemo, useRef, useState } from "react";
import { COLS, I, ld, sv } from "./lib";
import {
  DEFAULT_GOAL_PRIORITY,
  enrichGoalPriority,
  sortGoalsForPriorityList,
  upsertGoalPriorityNote,
} from "./goal-priority";
import { QUADRANTS, clampPriorityValue } from "./project-priority";

const AXIS_PAD = 34;
const TIME_FILTERS = [
  { id: "all", label: "全部" },
  { id: "today", label: "今日" },
  { id: "tomorrow", label: "明日" },
  { id: "this_week", label: "本周" },
  { id: "next_week", label: "下周" },
];
const HIDDEN_COLUMNS_STORAGE_KEY = "tidecal:goal-board-hidden-columns-v1";
const GOAL_PRIORITY_SPLIT_STORAGE_KEY = "tidecal:goal-priority-split-v1";
const REQUIRED_COLUMN_IDS = new Set(["inbox"]);

function clampSplitRatio(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 45;
  return Math.max(36, Math.min(64, Math.round(n)));
}

function loadHiddenColumnIds() {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(HIDDEN_COLUMNS_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter(id => COLS.some(col => col.id === id) && !REQUIRED_COLUMN_IDS.has(id)) : [];
  } catch {
    return [];
  }
}

function columnForNewGoal(timeFilter) {
  return timeFilter === "all" ? "inbox" : timeFilter;
}

function tierColor(tier) {
  if (tier === "P0") return "#e07c6f";
  if (tier === "P1") return "#5dafb8";
  if (tier === "P2") return "#e8a93e";
  return "#8b95a1";
}

function axisPosition(percent) {
  const p = clampPriorityValue(percent);
  const offset = AXIS_PAD - ((AXIS_PAD * 2 * p) / 100);
  return `calc(${p}% + ${offset.toFixed(2)}px)`;
}

function coordinateFromPointer(event, rect) {
  const usableW = Math.max(1, rect.width - AXIS_PAD * 2);
  const usableH = Math.max(1, rect.height - AXIS_PAD * 2);
  return {
    urgencyManual: clampPriorityValue(((event.clientX - rect.left - AXIS_PAD) / usableW) * 100),
    importanceManual: clampPriorityValue(100 - ((event.clientY - rect.top - AXIS_PAD) / usableH) * 100),
  };
}

function GoalChip({ goal, selected, onSelect, onPointerDown, onRename }) {
  return (
    <div
      role="button"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onClick={onSelect}
      onKeyDown={e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      style={{
        position: "absolute",
        left: axisPosition(goal.urgencyManual),
        top: axisPosition(100 - goal.importanceManual),
        transform: "translate(-50%, -50%)",
        minWidth: 112,
        maxWidth: 178,
        padding: "7px 9px",
        borderRadius: 7,
        border: selected ? "1px solid var(--primary)" : "1px solid rgba(255,255,255,.12)",
        background: selected ? "rgba(93,175,184,.23)" : "rgba(18,28,42,.94)",
        color: "var(--text)",
        cursor: "grab",
        boxShadow: "0 10px 24px rgba(0,0,0,.24)",
        textAlign: "left",
        touchAction: "none",
        zIndex: selected ? 4 : 3,
      }}
      aria-label={`移动目标 ${goal.text}`}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <span style={{ width: 7, height: 7, borderRadius: 2, background: tierColor(goal.priorityTier), flexShrink: 0 }} />
        <InlineNameEditor
          compact
          value={goal.text}
          ariaLabel={`改名目标 ${goal.text}`}
          onSave={text => onRename(goal.id, text)}
        />
      </span>
      <span style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 4, fontSize: 9.5, color: "rgba(232,230,225,.48)" }}>
        <span>{goal.priorityTier}</span>
        <span>{goal.importanceManual}/{goal.dynamicUrgency}</span>
      </span>
    </div>
  );
}

function InlineNameEditor({ value, ariaLabel, onSave, compact = false, style }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value || "");
  const ref = useRef(null);
  useEffect(() => { if (editing) setDraft(value || ""); }, [editing, value]);
  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [editing]);
  const commit = () => {
    const clean = draft.trim();
    setEditing(false);
    if (clean && clean !== value && typeof onSave === "function") onSave(clean);
  };
  const cancel = () => {
    setDraft(value || "");
    setEditing(false);
  };
  if (!editing) {
    return (
      <button
        type="button"
        aria-label={ariaLabel}
        title="点击改名"
        onPointerDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); setEditing(true); }}
        style={{ ...(compact ? styles.chipNameButton : styles.nameButton), ...style }}
      >
        {value}
      </button>
    );
  }
  return (
    <textarea
      ref={ref}
      value={draft}
      rows={1}
      aria-label={ariaLabel}
      onChange={e => setDraft(e.target.value)}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onBlur={commit}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commit(); }
        if (e.key === "Escape") { e.preventDefault(); cancel(); }
      }}
      style={compact ? styles.chipNameInput : styles.nameInput}
    />
  );
}

function SortHeader({ id, label, active, onSort }) {
  return (
    <button type="button" onClick={() => onSort(id)} style={{ ...styles.sortButton, ...(active ? styles.sortButtonActive : {}) }}>
      {label}<span style={styles.sortArrow}>↓</span>
    </button>
  );
}

function GoalTimeDropdown({ goal, open, onToggle, columns, onMoveColumn }) {
  const currentColumn = goal.column || "inbox";
  const currentCol = columns.find(col => col.id === currentColumn) || COLS.find(col => col.id === currentColumn) || COLS[0];
  const run = (fn) => {
    fn();
    onToggle(null);
  };
  return (
    <div style={styles.actionMenuWrap} data-goal-priority-menu>
      <button
        type="button"
        aria-label={`选择目标时间看板 ${goal.text}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onToggle(open ? null : goal.id)}
        style={styles.actionMenuTrigger}
      >
        <span style={{ ...styles.actionMenuDot, background: currentCol.color }} />
        <span>{currentCol.short}</span>
        <span style={styles.actionMenuChevron}>⌄</span>
      </button>
      {open && (
        <div role="menu" aria-label={`${goal.text} 时间`} style={styles.actionMenu}>
          <div style={styles.actionMenuSectionTitle}>目标看板</div>
          {columns.map(col => {
            const checked = currentColumn === col.id;
            return (
              <button
                key={col.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked ? "true" : "false"}
                onClick={() => run(() => onMoveColumn(goal.id, col.id))}
                style={{ ...styles.actionMenuItem, ...(checked ? styles.actionMenuItemActive : {}) }}
              >
                <span style={{ ...styles.checkboxMark, ...(checked ? styles.checkboxMarkChecked : {}) }}>{checked ? <I.Check /> : null}</span>
                <span style={{ ...styles.actionMenuDot, background: col.color }} />
                <span>{col.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function GoalActionDropdown({ goal, open, onToggle, onArchive, onDelete }) {
  const run = (fn) => {
    fn();
    onToggle(null);
  };
  return (
    <div style={styles.actionMenuWrap} data-goal-priority-menu>
      <button
        type="button"
        aria-label={`打开目标操作菜单 ${goal.text}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onToggle(open ? null : goal.id)}
        style={{ ...styles.actionMenuTrigger, minWidth: 68 }}
      >
        <span>操作</span>
        <span style={styles.actionMenuChevron}>⌄</span>
      </button>
      {open && (
        <div role="menu" aria-label={`${goal.text} 操作`} style={{ ...styles.actionMenu, width: 128 }}>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked="false"
            onClick={() => run(() => onArchive(goal.id))}
            style={{ ...styles.actionMenuItem, color: "#5dafb8" }}
          >
            <span style={styles.checkboxMark}><I.Archive /></span>
            <span>归档</span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked="false"
            onClick={() => run(() => onDelete(goal.id))}
            style={{ ...styles.actionMenuItem, color: "#e85d5d" }}
          >
            <span style={styles.checkboxMark}><I.Trash /></span>
            <span>删除</span>
          </button>
        </div>
      )}
    </div>
  );
}

export default function GoalPriorityMatrix({ goals = [], onPatchGoal, onArchiveGoal, onDeleteGoal, onAddGoal }) {
  const [selectedId, setSelectedId] = useState(null);
  const [sortMode, setSortMode] = useState("priority");
  const [quadrantFilter, setQuadrantFilter] = useState("all");
  const [timeFilter, setTimeFilter] = useState("all");
  const [newGoalText, setNewGoalText] = useState("");
  const [newImportance, setNewImportance] = useState(DEFAULT_GOAL_PRIORITY.importanceManual);
  const [newUrgency, setNewUrgency] = useState(DEFAULT_GOAL_PRIORITY.urgencyManual);
  const [draftPriorities, setDraftPriorities] = useState({});
  const [hiddenColumnIds, setHiddenColumnIds] = useState(loadHiddenColumnIds);
  const [timeMenuGoalId, setTimeMenuGoalId] = useState(null);
  const [actionMenuGoalId, setActionMenuGoalId] = useState(null);
  const [splitRatio, setSplitRatio] = useState(45);
  const [addError, setAddError] = useState("");
  const [addingGoal, setAddingGoal] = useState(false);
  const matrixRef = useRef(null);
  const dragCleanupRef = useRef(null);
  const splitDragCleanupRef = useRef(null);
  const layoutRef = useRef(null);

  const availableGoalColumns = useMemo(() => (
    COLS.filter(col => !hiddenColumnIds.includes(col.id))
  ), [hiddenColumnIds]);
  const activeGoals = useMemo(() => goals.filter(goal => !goal.archived), [goals]);
  const displayGoals = useMemo(() => activeGoals.map(goal => {
    const draft = draftPriorities[goal.id];
    return draft ? { ...goal, note: upsertGoalPriorityNote(goal.note || "", draft) } : goal;
  }), [activeGoals, draftPriorities]);
  const timeScopedGoals = useMemo(() => (
    timeFilter === "all"
      ? displayGoals
      : displayGoals.filter(goal => (goal.column || "inbox") === timeFilter)
  ), [displayGoals, timeFilter]);
  const visibleRawGoals = useMemo(() => (
    quadrantFilter === "all"
      ? timeScopedGoals
      : timeScopedGoals.filter(goal => enrichGoalPriority(goal).quadrant === quadrantFilter)
  ), [timeScopedGoals, quadrantFilter]);
  const visibleEnriched = useMemo(() => visibleRawGoals.map(enrichGoalPriority), [visibleRawGoals]);
  const selected = visibleEnriched.find(goal => goal.id === selectedId) || visibleEnriched[0];
  const newGoalColumn = columnForNewGoal(timeFilter);
  const newGoalColumnLabel = (COLS.find(col => col.id === newGoalColumn)?.label || "目标 Inbox");
  const tableGoals = useMemo(() => {
    return sortGoalsForPriorityList(visibleRawGoals, sortMode);
  }, [visibleRawGoals, sortMode]);

  useEffect(() => () => {
    dragCleanupRef.current?.();
    splitDragCleanupRef.current?.();
  }, []);
  useEffect(() => {
    ld(GOAL_PRIORITY_SPLIT_STORAGE_KEY, 45).then(value => setSplitRatio(clampSplitRatio(value)));
  }, []);
  useEffect(() => {
    sv(GOAL_PRIORITY_SPLIT_STORAGE_KEY, splitRatio);
  }, [splitRatio]);
  useEffect(() => {
    if ((!actionMenuGoalId && !timeMenuGoalId) || typeof window === "undefined") return undefined;
    const close = event => {
      if (event.target?.closest?.("[data-goal-priority-menu]")) return;
      setActionMenuGoalId(null);
      setTimeMenuGoalId(null);
    };
    const closeOnEscape = event => {
      if (event.key === "Escape") {
        setActionMenuGoalId(null);
        setTimeMenuGoalId(null);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [actionMenuGoalId, timeMenuGoalId]);
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const refreshHiddenColumns = () => setHiddenColumnIds(loadHiddenColumnIds());
    window.addEventListener("storage", refreshHiddenColumns);
    window.addEventListener("focus", refreshHiddenColumns);
    return () => {
      window.removeEventListener("storage", refreshHiddenColumns);
      window.removeEventListener("focus", refreshHiddenColumns);
    };
  }, []);

  const patchPriority = (goal, priority) => {
    if (typeof onPatchGoal !== "function") return;
    onPatchGoal(goal.id, {
      note: upsertGoalPriorityNote(goal.note || "", priority),
    });
  };

  const updatePriority = (goalId, priority) => {
    const goal = activeGoals.find(item => item.id === goalId);
    if (!goal) return;
    setDraftPriorities(prev => {
      const next = { ...prev };
      delete next[goalId];
      return next;
    });
    patchPriority(goal, priority);
  };

  const renameGoal = (goalId, text) => {
    if (typeof onPatchGoal !== "function") return;
    onPatchGoal(goalId, { text });
  };

  const archiveGoal = (goalId) => {
    if (typeof onArchiveGoal === "function") onArchiveGoal(goalId);
  };

  const deleteGoal = (goalId) => {
    if (typeof onDeleteGoal === "function") onDeleteGoal(goalId);
  };

  const moveGoalColumn = (goalId, column) => {
    if (typeof onPatchGoal !== "function") return;
    onPatchGoal(goalId, { column });
  };

  const addPriorityGoal = async () => {
    const text = newGoalText.trim();
    if (!text || typeof onAddGoal !== "function" || addingGoal) return;
    setAddError("");
    setAddingGoal(true);
    let created = null;
    try {
      created = await onAddGoal(text, {
        column: newGoalColumn,
        note: upsertGoalPriorityNote("", {
          importanceManual: newImportance,
          urgencyManual: newUrgency,
        }),
      });
    } catch {
      created = null;
    } finally {
      setAddingGoal(false);
    }
    if (!created) {
      setAddError("新增失败，请稍后重试");
      return;
    }
    setQuadrantFilter("all");
    setSelectedId(created.id || null);
    setNewGoalText("");
    setNewImportance(DEFAULT_GOAL_PRIORITY.importanceManual);
    setNewUrgency(DEFAULT_GOAL_PRIORITY.urgencyManual);
  };

  const beginDrag = (event, goalId) => {
    event.preventDefault();
    setSelectedId(goalId);
    const rect = matrixRef.current?.getBoundingClientRect();
    const goal = visibleEnriched.find(item => item.id === goalId);
    if (!rect || !goal) return;
    const usableW = Math.max(1, rect.width - AXIS_PAD * 2);
    const usableH = Math.max(1, rect.height - AXIS_PAD * 2);
    const goalX = rect.left + AXIS_PAD + (goal.urgencyManual / 100) * usableW;
    const goalY = rect.top + AXIS_PAD + ((100 - goal.importanceManual) / 100) * usableH;
    const grabOffset = {
      x: event.clientX - goalX,
      y: event.clientY - goalY,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    let latestPriority = {
      importanceManual: goal.importanceManual,
      urgencyManual: goal.urgencyManual,
    };
    const move = nextEvent => {
      const nextRect = matrixRef.current?.getBoundingClientRect();
      if (!nextRect) return;
      latestPriority = coordinateFromPointer({
        clientX: nextEvent.clientX - grabOffset.x,
        clientY: nextEvent.clientY - grabOffset.y,
      }, nextRect);
      setDraftPriorities(prev => ({ ...prev, [goalId]: latestPriority }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("mousemove", move);
      dragCleanupRef.current = null;
      updatePriority(goalId, latestPriority);
    };
    dragCleanupRef.current?.();
    window.addEventListener("pointermove", move);
    window.addEventListener("mousemove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("mouseup", up, { once: true });
    dragCleanupRef.current = up;
  };

  const beginSplitDrag = event => {
    event.preventDefault();
    const move = event => {
      const rect = layoutRef.current?.getBoundingClientRect();
      if (!rect) return;
      const ratio = ((event.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(clampSplitRatio(ratio));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("mousemove", move);
      splitDragCleanupRef.current = null;
    };
    splitDragCleanupRef.current?.();
    window.addEventListener("pointermove", move);
    window.addEventListener("mousemove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("mouseup", up, { once: true });
    splitDragCleanupRef.current = up;
    move(event);
  };

  return (
    <section style={styles.root}>
      <div style={styles.hero}>
        <div>
          <div style={styles.titleRow}>
            <h2 style={styles.title}>轻重缓急</h2>
            <div style={styles.timeFilterBar} aria-label="时间维度筛选">
              {TIME_FILTERS.map(filter => (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setTimeFilter(filter.id)}
                  style={{ ...styles.timeChip, ...(timeFilter === filter.id ? styles.timeChipActive : {}) }}
                  aria-pressed={timeFilter === filter.id}
                >
                  {filter.label}
                </button>
              ))}
            </div>
          </div>
          <p style={styles.subtitle}>这里处理具体目标/任务；拖动右侧卡片后，左侧优先级和目标看板排序会同步变化。</p>
        </div>
        <div style={styles.summaryStrip}>
          <span>当前：<strong>{selected?.text || "无"}</strong></span>
          <span>优先级 <strong style={{ color: tierColor(selected?.priorityTier) }}>{selected?.priorityTier || "-"}</strong></span>
        </div>
      </div>

      <div
        ref={layoutRef}
        style={{
          ...styles.workflowLayout,
          gridTemplateColumns: `${splitRatio}fr 10px ${100 - splitRatio}fr`,
        }}
      >
        <section style={styles.leftPane} aria-label="目标优先级列表">
          <div style={styles.filterBar}>
            <button type="button" onClick={() => setQuadrantFilter("all")} style={{ ...styles.filterChip, ...(quadrantFilter === "all" ? styles.filterChipActive : {}) }}>全部</button>
            {Object.entries(QUADRANTS).map(([id, quadrant]) => (
              <button key={id} type="button" onClick={() => setQuadrantFilter(id)} style={{ ...styles.filterChip, ...(quadrantFilter === id ? styles.filterChipActive : {}), color: quadrantFilter === id ? quadrant.color : "rgba(232,230,225,.58)" }}>
                {quadrant.label}
              </button>
            ))}
          </div>
          <div style={styles.tableWrap}>
            <table style={styles.table}>
              <thead>
                <tr style={styles.headRow}>
                  <th style={{ ...styles.th, minWidth: 210 }}>目标</th>
                  <th style={styles.th}><SortHeader id="importance" label="重要性" active={sortMode === "importance"} onSort={setSortMode} /></th>
                  <th style={styles.th}><SortHeader id="urgency" label="紧急性" active={sortMode === "urgency"} onSort={setSortMode} /></th>
                  <th style={styles.th}><SortHeader id="priority" label="优先级" active={sortMode === "priority"} onSort={setSortMode} /></th>
                  <th style={styles.th}><SortHeader id="time" label="时间" active={sortMode === "time"} onSort={setSortMode} /></th>
                  <th style={styles.th}>操作</th>
                </tr>
              </thead>
              <tbody>
                {tableGoals.map(goal => {
                  const quadrant = QUADRANTS[goal.quadrant];
                  return (
                    <tr key={goal.id} onClick={() => setSelectedId(goal.id)} style={{ ...styles.bodyRow, background: goal.id === selected?.id ? "rgba(93,175,184,.1)" : "transparent" }}>
                      <td style={styles.td}>
                        <InlineNameEditor
                          value={goal.text}
                          ariaLabel={`改名目标 ${goal.text}`}
                          onSave={text => renameGoal(goal.id, text)}
                        />
                      </td>
                      <td style={styles.td} onClick={e => e.stopPropagation()}>
                        <input type="number" min="0" max="100" value={goal.importanceManual} onChange={e => updatePriority(goal.id, { importanceManual: e.target.value, urgencyManual: goal.urgencyManual })} style={styles.numberInput} />
                      </td>
                      <td style={styles.td} onClick={e => e.stopPropagation()}>
                        <input type="number" min="0" max="100" value={goal.urgencyManual} onChange={e => updatePriority(goal.id, { importanceManual: goal.importanceManual, urgencyManual: e.target.value })} style={styles.numberInput} />
                      </td>
                      <td style={styles.td}><span style={{ ...styles.tierPill, color: tierColor(goal.priorityTier), borderColor: `${tierColor(goal.priorityTier)}55` }}>{goal.priorityTier}</span></td>
                      <td style={{ ...styles.td, color: quadrant?.color || "rgba(232,230,225,.58)", position: "relative" }} onClick={e => e.stopPropagation()}>
                        <GoalTimeDropdown
                          goal={goal}
                          open={timeMenuGoalId === goal.id}
                          onToggle={setTimeMenuGoalId}
                          columns={availableGoalColumns}
                          onMoveColumn={moveGoalColumn}
                        />
                      </td>
                      <td style={{ ...styles.td, position: "relative" }} onClick={e => e.stopPropagation()}>
                        <GoalActionDropdown
                          goal={goal}
                          open={actionMenuGoalId === goal.id}
                          onToggle={setActionMenuGoalId}
                          onArchive={archiveGoal}
                          onDelete={deleteGoal}
                        />
                      </td>
                    </tr>
                  );
                })}
                {tableGoals.length === 0 && <tr><td colSpan={6} style={styles.emptyCell}>当前没有目标</td></tr>}
              </tbody>
            </table>
          </div>
          <div style={styles.addGoalBar} aria-label="新增轻重缓急目标">
            <input
              value={newGoalText}
              onChange={e => setNewGoalText(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") addPriorityGoal(); }}
              placeholder={`新增目标到 ${newGoalColumnLabel}`}
              style={styles.addGoalInput}
            />
            <label style={styles.addGoalNumberLabel}>
              重要性
              <input
                type="number"
                min="0"
                max="100"
                value={newImportance}
                onChange={e => setNewImportance(clampPriorityValue(e.target.value))}
                style={styles.addGoalNumber}
              />
            </label>
            <label style={styles.addGoalNumberLabel}>
              紧急性
              <input
                type="number"
                min="0"
                max="100"
                value={newUrgency}
                onChange={e => setNewUrgency(clampPriorityValue(e.target.value))}
                style={styles.addGoalNumber}
              />
            </label>
            {addError && <span role="status" style={styles.addGoalError}>{addError}</span>}
            <button type="button" onClick={addPriorityGoal} disabled={!newGoalText.trim() || addingGoal} style={{ ...styles.addGoalButton, opacity: newGoalText.trim() && !addingGoal ? 1 : .45 }}>
              {addingGoal ? "新增中" : "新增"}
            </button>
          </div>
        </section>

        <button
          type="button"
          aria-label="调整轻重缓急左右面板宽度"
          onPointerDown={beginSplitDrag}
          onMouseDown={beginSplitDrag}
          style={styles.splitHandle}
        >
          <span style={styles.splitGrip} />
        </button>

        <section style={styles.rightPane} aria-label="目标轻重缓急坐标系">
          <div ref={matrixRef} style={styles.matrix}>
            <div style={styles.quadrantTopLeft}><strong>战略推进</strong><span>重要 / 不紧急</span></div>
            <div style={styles.quadrantTopRight}><strong>立即处理</strong><span>重要 / 紧急</span></div>
            <div style={styles.quadrantBottomLeft}><strong>暂缓观察</strong><span>不重要 / 不紧急</span></div>
            <div style={styles.quadrantBottomRight}><strong>控制噪音</strong><span>不重要 / 紧急</span></div>
            <div style={styles.axisY}>重要性</div>
            <div style={styles.axisX}>紧急性</div>
            {visibleEnriched.map(goal => (
              <GoalChip key={goal.id} goal={goal} selected={goal.id === selected?.id} onSelect={() => setSelectedId(goal.id)} onPointerDown={event => beginDrag(event, goal.id)} onRename={renameGoal} />
            ))}
          </div>
        </section>
      </div>
    </section>
  );
}

const styles = {
  root: { padding: "0 12px 18px" },
  hero: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 14, padding: "14px 4px 12px", flexWrap: "wrap" },
  titleRow: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
  title: { margin: 0, fontSize: 18, fontWeight: 760, color: "var(--text)", fontFamily: "var(--font-display)" },
  timeFilterBar: { display: "inline-flex", alignItems: "center", gap: 5, padding: 3, border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, background: "rgba(6,10,18,.34)" },
  timeChip: { minHeight: 25, padding: "4px 8px", borderWidth: 1, borderStyle: "solid", borderColor: "transparent", borderRadius: 6, background: "transparent", color: "rgba(232,230,225,.55)", fontSize: 11, fontWeight: 680, cursor: "pointer", whiteSpace: "nowrap" },
  timeChipActive: { background: "rgba(93,175,184,.13)", color: "var(--primary)", borderColor: "rgba(93,175,184,.28)" },
  subtitle: { margin: "5px 0 0", fontSize: 12, color: "rgba(232,230,225,.52)", maxWidth: 660, lineHeight: 1.5 },
  summaryStrip: { display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", padding: "8px 11px", border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, background: "rgba(13,20,32,.5)", color: "rgba(232,230,225,.58)", fontSize: 11 },
  addGoalBar: { display: "flex", alignItems: "center", gap: 8, padding: "8px", borderTop: "1px solid rgba(255,255,255,.06)", background: "rgba(9,15,24,.5)", flexWrap: "wrap" },
  addGoalInput: { flex: "1 1 220px", minWidth: 180, height: 32, padding: "0 10px", borderRadius: 7, border: "1px solid rgba(255,255,255,.08)", background: "rgba(6,10,18,.62)", color: "var(--text)", fontSize: 12, outline: "none" },
  addGoalNumberLabel: { display: "inline-flex", alignItems: "center", gap: 5, color: "rgba(232,230,225,.52)", fontSize: 11, fontWeight: 680 },
  addGoalNumber: { width: 56, height: 30, padding: "0 6px", borderRadius: 7, border: "1px solid rgba(255,255,255,.08)", background: "rgba(6,10,18,.62)", color: "var(--text)", fontSize: 11 },
  addGoalError: { color: "#e85d5d", fontSize: 11, fontWeight: 700 },
  addGoalButton: { height: 32, padding: "0 12px", borderRadius: 7, border: "1px solid rgba(93,175,184,.28)", background: "rgba(93,175,184,.14)", color: "var(--primary)", fontSize: 12, fontWeight: 760, cursor: "pointer" },
  workflowLayout: { display: "grid", gap: 0, alignItems: "stretch" },
  leftPane: { minWidth: 0, border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, background: "rgba(13,20,32,.56)", overflow: "hidden", display: "flex", flexDirection: "column" },
  rightPane: { minWidth: 0, border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, background: "rgba(13,20,32,.44)", overflow: "hidden" },
  splitHandle: { width: 10, minWidth: 10, border: "none", background: "transparent", padding: 0, cursor: "col-resize", display: "flex", alignItems: "stretch", justifyContent: "center", touchAction: "none" },
  splitGrip: { width: 2, borderRadius: 999, background: "rgba(255,255,255,.12)", boxShadow: "0 0 0 1px rgba(93,175,184,.08)", margin: "4px 0" },
  filterBar: { display: "flex", gap: 6, padding: "8px", borderBottom: "1px solid rgba(255,255,255,.06)", overflowX: "auto" },
  filterChip: { padding: "5px 8px", border: "1px solid rgba(255,255,255,.08)", borderRadius: 999, background: "rgba(255,255,255,.025)", color: "rgba(232,230,225,.58)", fontSize: 11, cursor: "pointer", whiteSpace: "nowrap" },
  filterChipActive: { background: "rgba(93,175,184,.11)", color: "var(--primary)", borderColor: "rgba(93,175,184,.32)" },
  tableWrap: { flex: 1, minHeight: 0, overflow: "auto" },
  table: { width: "100%", borderCollapse: "collapse", minWidth: 640 },
  headRow: { position: "sticky", top: 0, zIndex: 2, background: "#101a28", color: "rgba(232,230,225,.44)", fontSize: 10, textTransform: "uppercase", letterSpacing: ".3px" },
  th: { textAlign: "left", padding: "9px 8px", borderBottom: "1px solid rgba(255,255,255,.07)", fontWeight: 650 },
  sortButton: { display: "inline-flex", alignItems: "center", gap: 4, padding: 0, border: "none", background: "transparent", color: "inherit", font: "inherit", fontWeight: 650, cursor: "pointer" },
  sortButtonActive: { color: "var(--primary)" },
  sortArrow: { fontSize: 10, opacity: .85 },
  bodyRow: { borderBottom: "1px solid rgba(255,255,255,.045)", color: "rgba(232,230,225,.78)", cursor: "pointer" },
  td: { padding: "8px", fontSize: 11.5, verticalAlign: "middle" },
  nameButton: { display: "block", width: "100%", padding: "4px 5px", border: "1px solid transparent", borderRadius: 5, background: "transparent", color: "rgba(232,230,225,.82)", font: "inherit", fontWeight: 620, textAlign: "left", cursor: "text", wordBreak: "break-word" },
  nameInput: { width: "100%", boxSizing: "border-box", minHeight: 30, padding: "5px 6px", borderRadius: 6, border: "1px solid rgba(93,175,184,.45)", background: "rgba(6,10,18,.72)", color: "var(--text)", fontSize: 11.5, fontFamily: "inherit", outline: "none", resize: "none" },
  chipNameButton: { display: "block", minWidth: 0, maxWidth: 138, padding: 0, border: "none", background: "transparent", color: "var(--text)", fontSize: 11.5, fontWeight: 650, fontFamily: "inherit", textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "text" },
  chipNameInput: { width: 132, minHeight: 24, padding: "3px 5px", borderRadius: 5, border: "1px solid rgba(93,175,184,.45)", background: "rgba(6,10,18,.86)", color: "var(--text)", fontSize: 11.5, fontFamily: "inherit", outline: "none", resize: "none" },
  numberInput: { width: 54, padding: "5px 6px", borderRadius: 6, border: "1px solid rgba(255,255,255,.08)", background: "rgba(6,10,18,.55)", color: "var(--text)", fontSize: 11 },
  columnPill: { display: "inline-flex", alignItems: "center", minWidth: 44, justifyContent: "center", padding: "4px 7px", borderRadius: 999, border: "1px solid rgba(255,255,255,.08)", background: "rgba(255,255,255,.025)", color: "rgba(232,230,225,.66)", fontSize: 10.5, fontWeight: 720 },
  actionMenuWrap: { position: "relative", display: "inline-flex" },
  actionMenuTrigger: { display: "inline-flex", alignItems: "center", gap: 5, minWidth: 84, justifyContent: "space-between", padding: "5px 7px", borderRadius: 6, border: "1px solid rgba(255,255,255,.1)", background: "rgba(255,255,255,.035)", color: "rgba(232,230,225,.76)", fontSize: 10.5, fontWeight: 740, cursor: "pointer", whiteSpace: "nowrap" },
  actionMenuChevron: { color: "rgba(232,230,225,.45)", fontSize: 12, lineHeight: 1 },
  actionMenu: { position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 12, width: 190, padding: 6, borderRadius: 8, border: "1px solid rgba(93,175,184,.2)", background: "#101a28", boxShadow: "0 16px 34px rgba(0,0,0,.42)", color: "rgba(232,230,225,.78)" },
  actionMenuSectionTitle: { padding: "5px 7px 4px", color: "rgba(232,230,225,.38)", fontSize: 10, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0 },
  actionMenuItem: { width: "100%", display: "flex", alignItems: "center", gap: 7, padding: "6px 7px", border: "none", borderRadius: 6, background: "transparent", color: "inherit", fontSize: 11, fontWeight: 680, textAlign: "left", cursor: "pointer" },
  actionMenuItemActive: { background: "rgba(93,175,184,.12)", color: "var(--primary)" },
  actionMenuDot: { width: 7, height: 7, borderRadius: 2, flexShrink: 0 },
  checkboxMark: { width: 15, height: 15, borderRadius: 4, border: "1px solid rgba(255,255,255,.14)", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0, color: "currentColor" },
  checkboxMarkChecked: { borderColor: "rgba(93,175,184,.45)", background: "rgba(93,175,184,.15)" },
  actionMenuDivider: { height: 1, margin: "5px 4px", background: "rgba(255,255,255,.07)" },
  tierPill: { display: "inline-flex", padding: "3px 7px", borderRadius: 999, border: "1px solid", fontSize: 10, fontWeight: 800, background: "rgba(255,255,255,.025)" },
  emptyCell: { padding: 18, textAlign: "center", color: "rgba(232,230,225,.4)", fontSize: 12 },
  matrix: { position: "relative", height: "calc(100vh - 205px)", minHeight: 460, background: "linear-gradient(90deg, transparent calc(50% - .5px), rgba(255,255,255,.14) calc(50% - .5px), rgba(255,255,255,.14) calc(50% + .5px), transparent calc(50% + .5px)), linear-gradient(0deg, transparent calc(50% - .5px), rgba(255,255,255,.14) calc(50% - .5px), rgba(255,255,255,.14) calc(50% + .5px), transparent calc(50% + .5px))", overflow: "hidden" },
  quadrantTopLeft: { position: "absolute", left: 18, top: 14, color: "#5dafb8", display: "flex", flexDirection: "column", gap: 3, fontSize: 11 },
  quadrantTopRight: { position: "absolute", right: 18, top: 14, color: "#e07c6f", display: "flex", flexDirection: "column", gap: 3, alignItems: "flex-end", fontSize: 11 },
  quadrantBottomLeft: { position: "absolute", left: 18, bottom: 18, color: "#8b95a1", display: "flex", flexDirection: "column", gap: 3, fontSize: 11 },
  quadrantBottomRight: { position: "absolute", right: 18, bottom: 18, color: "#e8a93e", display: "flex", flexDirection: "column", gap: 3, alignItems: "flex-end", fontSize: 11 },
  axisY: { position: "absolute", left: 8, top: "50%", transform: "translateY(-50%) rotate(-90deg)", color: "rgba(232,230,225,.34)", fontSize: 10, letterSpacing: 0 },
  axisX: { position: "absolute", left: "50%", bottom: 8, transform: "translateX(-50%)", color: "rgba(232,230,225,.34)", fontSize: 10, letterSpacing: 0 },
};
