'use client';
// WeekScheduleView.jsx — Alpha 0.9 日程周视图
// 顶部 7 天选择栏 + 下方 DailyScheduleView（选中日）
// 一次拉取本周全部日程，顶部显示每天的事件数量点

import { useState, useEffect, useMemo } from "react";
import DailyScheduleView from "./DailyScheduleView";
import { getWeekDays, formatWeekRange, getTZ } from "./lib";
import { localDateISO } from "../lib/i18n/timezone.js";
import { collectGoalDueDatesFromEvents } from "./goal-metadata";
import scheduleRepo from "../lib/local/repos/schedule";
import useCoarsePointer from "./useCoarsePointer";

const CATEGORY_COLORS = {
  Work:   "#4285F4",
  Event:  "#d4a96a",
  Family: "#5dafb8",
};

const NAV_BTN = { background: "rgba(255,255,255,.04)", border: "1px solid rgba(93,175,184,.18)", borderRadius: 6, color: "rgba(232,230,225,.7)", fontSize: 12, padding: "3px 8px", cursor: "pointer", lineHeight: 1.2 };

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

export default function WeekScheduleView({ inboxToken, onAddLinkedGoal }) {
  const todayISO = useMemo(() => localDateISO(getTZ()), []);
  const isCoarse = useCoarsePointer();

  const [weekOffset, setWeekOffset]     = useState(0);
  const weekDays = useMemo(() => getWeekDays(weekOffset), [weekOffset]);
  const isCurrentWeek = weekOffset === 0;

  // 切换周时：本周→今日；非本周→该周周一
  const [selectedDate, setSelectedDate] = useState(todayISO);
  useEffect(() => {
    setSelectedDate(isCurrentWeek ? todayISO : weekDays[0]);
  }, [weekOffset, isCurrentWeek, todayISO, weekDays]);

  const [weekEvents, setWeekEvents]     = useState({});  // { "YYYY-MM-DD": [event, ...] }
  const [loading, setLoading]           = useState(true);

  // 拉取本周全部日程：先读 IDB 缓存（首屏即有内容 / 离线兜底），再发起网络请求；
  // 网络成功后用 scheduleRepo.replaceRange 覆盖该 from..to 区间的缓存
  useEffect(() => {
    if (!inboxToken || weekDays.length === 0) return;
    let cancelled = false;
    const from = weekDays[0];
    const to   = weekDays[6];

    const groupByDate = (items) => {
      const map = {};
      weekDays.forEach(d => { map[d] = []; });
      (items || []).forEach(ev => {
        if (ev.date && map[ev.date]) map[ev.date].push(ev);
      });
      return map;
    };

    setLoading(true);
    (async () => {
      const cached = await scheduleRepo.getCachedRange({ from, to });
      if (cancelled) return;
      if (cached.length > 0) {
        setWeekEvents(groupByDate(cached));
        setLoading(false); // 已经有内容可看
      }

      try {
        const res = await fetch(`/api/notion-schedule?from=${from}&to=${to}`, {
          headers: { Authorization: `Bearer ${inboxToken}` },
        });
        if (cancelled) return;
        const items = res.ok ? await res.json() : [];
        if (cancelled) return;
        setWeekEvents(groupByDate(items));
        broadcastGoalDueDates(items || []);
        scheduleRepo.replaceRange(items || [], { from, to }).catch(() => {});
      } catch {
        // 网络失败 — 已用缓存渲染过（若有），否则保持空
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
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

      {/* 周切换工具栏 */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: 8, marginBottom: 8, padding: "0 2px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          <button onClick={() => setWeekOffset(o => o - 1)} title="上一周" style={{ ...NAV_BTN, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}>‹</button>
          <button
            onClick={() => setWeekOffset(0)}
            disabled={isCurrentWeek}
            title="本周"
            style={{ ...NAV_BTN, opacity: isCurrentWeek ? 0.4 : 1, cursor: isCurrentWeek ? "default" : "pointer", minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}
          >本周</button>
          <button onClick={() => setWeekOffset(o => o + 1)} title="下一周" style={{ ...NAV_BTN, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}>›</button>
          <span style={{ fontSize: 11, color: "rgba(232,230,225,.5)", marginLeft: 6 }}>{formatWeekRange(weekDays)}</span>
        </div>
        <button
          onClick={() => setWeekOffset(0)}
          disabled={isCurrentWeek}
          title="定位到今天所在周"
          style={{ ...NAV_BTN, opacity: isCurrentWeek ? 0.4 : 1, cursor: isCurrentWeek ? "default" : "pointer", minWidth: 46, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}
        >今日</button>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          {loading && <span style={{ fontSize: 10, color: "rgba(232,230,225,.3)" }}>加载中…</span>}
        </div>
      </div>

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
        onAddLinkedGoal={onAddLinkedGoal}
      />
    </div>
  );
}
