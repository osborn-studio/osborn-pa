'use client';
// MorningView.jsx — Alpha 0.9 早晨仪式视图（6:00-11:59）
// 显示：早安问候 + 今日一件事（可编辑） + 今日日程
// 今日一件事：today 列第一个未完成目标（created_time asc，由 API 排序保证）

import { useMemo, useState } from "react";
import { resolveMorningPriorities } from "@osborn-pa/domain";
import { I, todayLabel } from "./lib";
import DailyScheduleView from "./DailyScheduleView";
import KnowledgeBriefing from "./KnowledgeBriefing";

export default function MorningView({ goals, inboxToken, onSwitchToBoard, onPatchGoal }) {
  const priorities = useMemo(() => resolveMorningPriorities(goals), [goals]);
  const topGoal = priorities[0] || null;

  const [showMenu, setShowMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");

  const greetings = ["早上好，", "Good morning，", "新的一天，"];
  const greeting = greetings[new Date().getDay() % greetings.length];

  const startEdit = () => {
    if (!topGoal) return;
    setEditText(topGoal.text);
    setEditing(true);
    setShowMenu(false);
  };

  const saveEdit = async () => {
    if (!topGoal || !onPatchGoal || !editText.trim()) return;
    await onPatchGoal(topGoal.id, { text: editText.trim() });
    setEditing(false);
  };

  const markDone = async (goal = topGoal) => {
    if (!goal || !onPatchGoal) return;
    await onPatchGoal(goal.id, { done: true });
    setShowMenu(false);
  };

  return (
    <div style={{ padding: "0 4px" }}>
      {/* 问候语 */}
      <div style={{ marginBottom: 20 }}>
        <p style={{ margin: 0, fontSize: 13, color: "rgba(232,230,225,.5)", fontWeight: 400 }}>🌅 {greeting}</p>
        <p style={{ margin: "2px 0 0", fontSize: 11, color: "rgba(232,230,225,.3)" }}>{todayLabel()}</p>
      </div>

      {priorities.length > 0 && (
      <div data-morning-focus style={{ marginBottom: 20, padding: "14px 16px", background: "rgba(93,175,184,.08)", border: "1px solid rgba(93,175,184,.2)", borderRadius: 8, position: "relative" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <p style={{ margin: 0, fontSize: 11, fontWeight: 600, color: "rgba(93,175,184,.7)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Morning Focus
          </p>
          {topGoal && onPatchGoal && (
            <button
              onClick={() => setShowMenu(!showMenu)}
              style={{ background: "none", border: "none", color: "rgba(232,230,225,.3)", cursor: "pointer", padding: "2px 4px", fontSize: 16, lineHeight: 1 }}
            >
              ⋯
            </button>
          )}
        </div>

        {/* 三点菜单 */}
        {showMenu && (
          <div style={{
            position: "absolute", right: 12, top: 38, zIndex: 10,
            background: "rgba(20,30,40,.95)", border: "1px solid rgba(255,255,255,.1)",
            borderRadius: 8, padding: 4, minWidth: 120,
            boxShadow: "0 4px 16px rgba(0,0,0,.4)",
          }}>
            <button onClick={startEdit} style={menuBtn}>✏️ 编辑内容</button>
            <button onClick={() => markDone()} style={menuBtn}>标为完成</button>
            <button onClick={() => setShowMenu(false)} style={menuBtn}>取消</button>
          </div>
        )}

        {editing ? (
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                value={editText}
                onChange={e => setEditText(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") setEditing(false); }}
                autoFocus
                style={{
                  flex: 1, padding: "8px 10px", fontSize: 14, fontWeight: 500,
                  background: "rgba(255,255,255,.06)", border: "1px solid rgba(93,175,184,.3)",
                  borderRadius: 8, color: "#e8e6e1", outline: "none",
                }}
              />
              <button onClick={saveEdit} style={{ background: "rgba(93,175,184,.2)", border: "none", borderRadius: 6, color: "#5dafb8", padding: "6px 12px", fontSize: 12, cursor: "pointer", fontWeight: 600 }}>
                保存
              </button>
              <button onClick={() => setEditing(false)} style={{ background: "none", border: "1px solid rgba(255,255,255,.1)", borderRadius: 6, color: "rgba(232,230,225,.4)", padding: "6px 10px", fontSize: 12, cursor: "pointer" }}>
                取消
              </button>
            </div>
          ) : priorities.map((goal) => (
            <div key={goal.id} data-focus-rank={goal.rank} style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 38, borderTop: goal.rank > 1 ? "1px solid rgba(255,255,255,.06)" : "none" }}>
              <span style={{ width: 18, color: "rgba(93,175,184,.65)", fontSize: 11, fontFamily: "var(--font-mono)", flexShrink: 0 }}>{goal.rank}</span>
              <p style={{ margin: 0, fontSize: 14, fontWeight: goal.rank === 1 ? 600 : 500, color: "#e8e6e1", lineHeight: 1.4, flex: 1 }}>
                {goal.text || goal.title}
              </p>
              <button type="button" onClick={() => markDone(goal)} title="标为完成" aria-label={`完成 ${goal.text || goal.title}`} style={{ width: 28, height: 28, borderRadius: "50%", border: "1px solid rgba(93,175,184,.28)", background: "transparent", color: "#5dafb8", cursor: "pointer", flexShrink: 0 }}>✓</button>
            </div>
          ))
        }
      </div>
      )}

      {/* 今日日程 */}
      <div style={{ marginBottom: 16 }}>
        <p style={{ margin: "0 0 10px", fontSize: 11, fontWeight: 600, color: "rgba(232,230,225,.4)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
          今日日程
        </p>
        <DailyScheduleView inboxToken={inboxToken} compact />
      </div>

      {/* 今日待读 */}
      <KnowledgeBriefing mode="morning" inboxToken={inboxToken} />

      {/* 操作按钮 */}
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button
          onClick={onSwitchToBoard}
          style={{ flex: 1, padding: "9px 0", background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 8, color: "rgba(232,230,225,.6)", fontSize: 12, cursor: "pointer" }}>
          查看目标看板
        </button>
      </div>
    </div>
  );
}

const menuBtn = {
  display: "block", width: "100%", textAlign: "left",
  background: "none", border: "none", color: "rgba(232,230,225,.7)",
  padding: "7px 10px", fontSize: 12, cursor: "pointer", borderRadius: 4,
};
