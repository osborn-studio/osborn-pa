'use client';
// WeekScheduleView.jsx — Alpha 0.9 日程周视图
// 顶部 7 天选择栏 + 下方 DailyScheduleView（选中日）
// 一次拉取本周全部日程，顶部显示每天的事件数量点

import { useState, useEffect, useMemo } from "react";
import DailyScheduleView from "./DailyScheduleView";
import { collectGoalDueDatesFromEvents } from "./goal-metadata";

const CATEGORY_COLORS = {
  Work:   "#4285F4",
  Event:  "#d4a96a",
  Family: "#5dafb8",
};

// 获取以周一为首的本周日期列表（YYYY-MM-DD）
function getWeekDays(anchor = new Date()) {
  const days = [];
  // 获取上海今日
  const now = new Date(anchor.toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
  const dow = now.getDay(); // 0=Sun
  const mon = new Date(now);
  mon.setDate(now.getDate() - ((dow + 6) % 7)); // 周一
  for (let i = 0; i < 7; i++) {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    days.push(`${y}-${m}-${day}`);
  }
  return days;
}

function todaySh() {
  return new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }).split(",")[0]
    .split("/").map((s, i) => i === 2 ? s : s.padStart(2, "0"))
    .join("-");
}
// 将 M/D/YYYY → YYYY-MM-DD
function localeToISO(locale) {
  const [m, d, y] = locale.split("/");
  return `${y}-${m.padStart(2,"0")}-${d.padStart(2,"0")}`;
}

const DAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

function eventBelongsToGoal(event, goalId) {
  return typeof event?.notes === "string" && event.notes.includes(`"goal_id": "${goalId}"`);
}

function broadcastGoalDueDates(events) {
  const dueDates = collectGoalDueDatesFromEvents(events);
  if (Object.keys(dueDates).length === 0) return;

  window.dispatchEvent(new CustomEvent("osborn:goal-due-dates-loaded", {
    detail: { dueDates },
  }));
}

export default function WeekScheduleView({ inboxToken }) {
  const weekDays = useMemo(() => getWeekDays(), []);
  const todayISO = useMemo(() => localeToISO(
    new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }).split(",")[0]
  ), []);

  const [selectedDate, setSelectedDate] = useState(todayISO);
  const [weekEvents, setWeekEvents]     = useState({});  // { "YYYY-MM-DD": [event, ...] }
  const [loading, setLoading]           = useState(true);

  // 拉取本周全部日程
  useEffect(() => {
    if (!inboxToken || weekDays.length === 0) return;
    const from = weekDays[0];
    const to   = weekDays[6];
    setLoading(true);
    fetch(`/api/notion-schedule?from=${from}&to=${to}`, {
      headers: { Authorization: `Bearer ${inboxToken}` },
    })
      .then(r => r.ok ? r.json() : [])
      .then(items => {
        const map = {};
        weekDays.forEach(d => { map[d] = []; });
        (items || []).forEach(ev => {
          if (ev.date && map[ev.date]) map[ev.date].push(ev);
        });
        setWeekEvents(map);
        broadcastGoalDueDates(items || []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [inboxToken, weekDays.join(",")]);

  useEffect(() => {
    const handleGoalAchieved = (event) => {
      const goalId = event?.detail?.goalId;
      if (!goalId) return;
      setWeekEvents(prev => Object.fromEntries(
        Object.entries(prev).map(([date, events]) => [
          date,
          events.filter(ev => !eventBelongsToGoal(ev, goalId)),
        ])
      ));
    };

    window.addEventListener("osborn:goal-achieved", handleGoalAchieved);
    return () => window.removeEventListener("osborn:goal-achieved", handleGoalAchieved);
  }, []);

  return (
    <div style={{ padding: "0 4px" }}>

      {/* 周选择栏 */}
      <div style={{
        display: "flex", gap: 4, marginBottom: 16,
        background: "rgba(255,255,255,.03)",
        border: "1px solid rgba(255,255,255,.06)",
        borderRadius: 12, padding: "8px 6px",
      }}>
        {weekDays.map((date, idx) => {
          const isToday    = date === todayISO;
          const isSelected = date === selectedDate;
          const events     = weekEvents[date] || [];
          const dayNum     = parseInt(date.slice(8), 10);

          return (
            <button
              key={date}
              onClick={() => setSelectedDate(date)}
              style={{
                flex: 1, display: "flex", flexDirection: "column",
                alignItems: "center", gap: 4, padding: "6px 2px",
                background: isSelected ? "rgba(93,175,184,.15)" : "transparent",
                border: isSelected
                  ? "1px solid rgba(93,175,184,.3)"
                  : "1px solid transparent",
                borderRadius: 8, cursor: "pointer", transition: "all .15s",
              }}
            >
              {/* 星期几 */}
              <span style={{
                fontSize: 10, fontWeight: 500,
                color: isToday ? "#5dafb8" : "rgba(232,230,225,.35)",
                letterSpacing: "0.02em",
              }}>
                {DAY_LABELS[idx]}
              </span>

              {/* 日期数字 */}
              <span style={{
                fontSize: 15, fontWeight: isToday ? 700 : 500,
                color: isSelected ? "#5dafb8" : isToday ? "#e8e6e1" : "rgba(232,230,225,.6)",
                lineHeight: 1,
              }}>
                {dayNum}
              </span>

              {/* 事件色点 */}
              <div style={{ display: "flex", gap: 2, minHeight: 6, alignItems: "center" }}>
                {loading ? (
                  <div style={{ width: 4, height: 4, borderRadius: "50%", background: "rgba(255,255,255,.1)" }} />
                ) : events.slice(0, 3).map((ev, i) => (
                  <div key={i} style={{
                    width: 4, height: 4, borderRadius: "50%",
                    background: CATEGORY_COLORS[ev.category] || "#5dafb8",
                    opacity: isSelected ? 1 : 0.7,
                  }} />
                ))}
                {events.length > 3 && (
                  <span style={{ fontSize: 8, color: "rgba(232,230,225,.4)", lineHeight: 1 }}>+</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* 当日明细 */}
      <DailyScheduleView
        key={selectedDate}
        date={selectedDate}
        inboxToken={inboxToken}
        initialEvents={weekEvents[selectedDate]}
      />
    </div>
  );
}
