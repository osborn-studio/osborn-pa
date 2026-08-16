'use client';

import { useEffect, useMemo, useState } from "react";
import { localDateISO } from "../lib/i18n/timezone.js";
import { getTZ } from "./lib";
import useCoarsePointer from "./useCoarsePointer";

const DAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];
const NAV_BTN = { background: "rgba(255,255,255,.04)", border: "1px solid rgba(93,175,184,.18)", borderRadius: 6, color: "rgba(232,230,225,.7)", fontSize: 12, padding: "3px 8px", cursor: "pointer" };

function iso(date) {
  return date.toISOString().slice(0, 10);
}

function monthRange(today, offset) {
  const [year, month] = today.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + offset, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  const mondayOffset = (first.getUTCDay() + 6) % 7;
  const start = new Date(first);
  start.setUTCDate(start.getUTCDate() - mondayOffset);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 41);
  return { first, last, start: iso(start), end: iso(end), month: first.getUTCMonth(), label: `${first.getUTCFullYear()}年${first.getUTCMonth() + 1}月` };
}

function addDays(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return iso(date);
}

// 2026-08-15 手机端修复：去掉强制 520px 最小宽度（横向滚动），7 列用
// minmax(0, 1fr) 自适应任意屏宽；窄屏事件条只显示色点（globals.css 的
// .mc-ev-text），点格子进当日时间轴看详情。
export default function MonthCalendarView({ onOpenDay }) {
  const today = useMemo(() => localDateISO(getTZ()), []);
  const isCoarse = useCoarsePointer();
  const [offset, setOffset] = useState(0);
  const [events, setEvents] = useState([]);
  const range = useMemo(() => monthRange(today, offset), [today, offset]);
  const days = useMemo(() => Array.from({ length: 42 }, (_, index) => addDays(range.start, index)), [range.start]);

  useEffect(() => {
    let active = true;
    fetch(`/api/notion-schedule?from=${range.start}&to=${range.end}`)
      .then((response) => response.ok ? response.json() : [])
      .then((items) => { if (active) setEvents(items || []); })
      .catch(() => { if (active) setEvents([]); });
    return () => { active = false; };
  }, [range.start, range.end]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", paddingBottom: 8 }}>
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <button type="button" onClick={() => setOffset((value) => value - 1)} title="上个月" style={{ ...NAV_BTN, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}>‹</button>
          <button type="button" onClick={() => setOffset(0)} title="本月" style={{ ...NAV_BTN, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}>本月</button>
          <button type="button" onClick={() => setOffset((value) => value + 1)} title="下个月" style={{ ...NAV_BTN, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}>›</button>
        </div>
        <strong style={{ color: "rgba(232,230,225,.72)", fontSize: 12 }}>{range.label}</strong>
        <span />
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", flex: "0 0 24px" }}>
        {DAY_LABELS.map((label) => <div key={label} style={{ textAlign: "center", fontSize: 9.5, color: "rgba(232,230,225,.35)" }}>{label}</div>)}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gridTemplateRows: "repeat(6, minmax(48px, 1fr))", flex: 1, minHeight: 390, overflow: "auto", borderTop: "1px solid rgba(255,255,255,.06)", borderRight: "1px solid rgba(255,255,255,.06)" }}>
        {days.map((date) => {
          const dayEvents = events.filter((event) => event.date === date);
          const inMonth = new Date(`${date}T00:00:00Z`).getUTCMonth() === range.month;
          return (
            <button type="button" key={date} onClick={() => onOpenDay?.(date)} style={{ minWidth: 0, overflow: "hidden", padding: 5, textAlign: "left", border: "none", borderLeft: "1px solid rgba(255,255,255,.06)", borderBottom: "1px solid rgba(255,255,255,.06)", background: date === today ? "rgba(93,175,184,.07)" : "transparent", color: inMonth ? "rgba(232,230,225,.7)" : "rgba(232,230,225,.22)", cursor: "pointer" }}>
              <span style={{ display: "block", fontSize: 10, marginBottom: 3 }}>{Number(date.slice(8))}</span>
              {dayEvents.slice(0, 3).map((event) => (
                <span key={event.id} style={{ display: "flex", alignItems: "center", gap: 3, overflow: "hidden", fontSize: 9, lineHeight: 1.5, color: event.done ? "rgba(232,230,225,.3)" : "#5dafb8" }}>
                  <span aria-hidden="true" style={{ flexShrink: 0, width: 5, height: 5, borderRadius: "50%", background: event.done ? "rgba(232,230,225,.3)" : "#5dafb8" }} />
                  <span className="mc-ev-text" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{event.timeStart || "全天"} {event.title}</span>
                </span>
              ))}
              {dayEvents.length > 3 && <span style={{ fontSize: 9, color: "rgba(232,230,225,.35)" }}>+{dayEvents.length - 3}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
