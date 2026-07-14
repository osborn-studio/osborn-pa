'use client';
// EveningView.jsx — Alpha 0.9 晚间仪式视图（20:00+）
// 显示：今日完成情况 + 日记入口 + 明日一件事

import { I, todayLabel } from "./lib";
import KnowledgeBriefing from "./KnowledgeBriefing";

export default function EveningView({ goals, onSwitchToDiary, onSwitchToBoard, inboxToken }) {
  const todayDone    = goals.filter(g => g.column === "today" && g.done);
  const todayUndone  = goals.filter(g => g.column === "today" && !g.done);

  // 明日一件事：tomorrow 列，未完成，created_time asc 第一个
  const tomorrowTop = goals
    .filter(g => g.column === "tomorrow" && !g.done)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))[0] || null;

  const doneRate = todayDone.length + todayUndone.length > 0
    ? Math.round(todayDone.length / (todayDone.length + todayUndone.length) * 100)
    : 0;

  return (
    <div style={{ padding: "0 4px" }}>
      {/* 问候语 */}
      <div style={{ marginBottom: 20 }}>
        <p style={{ margin: 0, fontSize: 13, color: "rgba(232,230,225,.5)" }}>🌙 今天怎么样？</p>
        <p style={{ margin: "2px 0 0", fontSize: 11, color: "rgba(232,230,225,.3)" }}>{todayLabel()}</p>
      </div>

      {/* 今日完成情况 */}
      <div style={{ marginBottom: 20, padding: "14px 16px", background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)", borderRadius: 12 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <p style={{ margin: 0, fontSize: 11, fontWeight: 600, color: "rgba(232,230,225,.4)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            今日完成
          </p>
          <span style={{ fontSize: 12, fontWeight: 600, color: doneRate >= 80 ? "#5dafb8" : doneRate >= 50 ? "#e8a93e" : "rgba(232,230,225,.4)" }}>
            {doneRate}%
          </span>
        </div>

        {todayDone.length === 0 && todayUndone.length === 0 ? (
          <p style={{ margin: 0, fontSize: 12, color: "rgba(232,230,225,.25)" }}>今日无目标</p>
        ) : (
          <>
            {todayDone.map(g => (
              <div key={g.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,.03)" }}>
                <span style={{ color: "#5dafb8", fontSize: 12 }}>✓</span>
                <span style={{ fontSize: 12, color: "rgba(232,230,225,.55)", textDecoration: "line-through" }}>{g.text}</span>
              </div>
            ))}
            {todayUndone.map(g => (
              <div key={g.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,.03)" }}>
                <span style={{ color: "rgba(232,230,225,.2)", fontSize: 12 }}>○</span>
                <span style={{ fontSize: 12, color: "rgba(232,230,225,.4)" }}>{g.text}</span>
              </div>
            ))}
          </>
        )}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 14 }}>
        <a href="/review?lane=execution" style={{ padding: "11px 12px", border: "1px solid rgba(93,175,184,.22)", borderRadius: 8, color: "#9bc8c3", textDecoration: "none", fontSize: 12, textAlign: "center" }}>执行复盘</a>
        <a href="/review?lane=knowledge" style={{ padding: "11px 12px", border: "1px solid rgba(124,111,224,.24)", borderRadius: 8, color: "#aaa2e8", textDecoration: "none", fontSize: 12, textAlign: "center" }}>知识复盘</a>
      </div>

      {/* 日记入口 */}
      <button
        onClick={onSwitchToDiary}
        style={{ width: "100%", padding: "14px 16px", background: "rgba(212,169,106,.08)", border: "1px solid rgba(212,169,106,.2)", borderRadius: 12, cursor: "pointer", textAlign: "left", marginBottom: 14 }}>
        <p style={{ margin: "0 0 4px", fontSize: 11, fontWeight: 600, color: "rgba(212,169,106,.7)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
          日记
        </p>
        <p style={{ margin: 0, fontSize: 13, color: "#e8e6e1" }}>
          记录今天 →
        </p>
      </button>

      {/* 知识简报 */}
      <KnowledgeBriefing mode="evening" inboxToken={inboxToken} />

      {/* 明日一件事 */}
      <div style={{ marginBottom: 16, padding: "12px 16px", background: "rgba(124,111,224,.06)", border: "1px solid rgba(124,111,224,.15)", borderRadius: 12 }}>
        <p style={{ margin: "0 0 8px", fontSize: 11, fontWeight: 600, color: "rgba(124,111,224,.6)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
          明日一件事
        </p>
        {tomorrowTop ? (
          <p style={{ margin: 0, fontSize: 13, color: "#e8e6e1" }}>{tomorrowTop.text}</p>
        ) : (
          <p style={{ margin: 0, fontSize: 12, color: "rgba(232,230,225,.3)" }}>明日目标尚未设置</p>
        )}
        <button
          onClick={onSwitchToBoard}
          style={{ marginTop: 8, padding: "5px 12px", background: "transparent", border: "1px solid rgba(124,111,224,.2)", borderRadius: 6, color: "rgba(124,111,224,.6)", fontSize: 11, cursor: "pointer" }}>
          去目标看板设置 →
        </button>
      </div>
    </div>
  );
}
