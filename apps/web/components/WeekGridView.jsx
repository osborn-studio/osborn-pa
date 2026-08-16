'use client';
// WeekGridView.jsx — GCal 风格周视图，支持跨天/跨时段拖拽
// 数据来自 /api/notion-schedule?from=&to=
// 拖拽落地 → PATCH /api/notion-schedule?id=

import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { enrichTitle, getWeekDays, formatWeekRange, getTZ } from "./lib";
import { addDaysToISODate, localDateISO, localHHMM } from "../lib/i18n/timezone.js";
import MicButton from "./MicButton";
import useCoarsePointer from "./useCoarsePointer";
import { collectGoalDueDatesFromEvents } from "./goal-metadata";
import scheduleRepo from "../lib/local/repos/schedule";
import outbox from "../lib/local/outbox";
import EventActionMenu from "./schedule/EventActionMenu";
import AddLinkedGoalModal from "./schedule/AddLinkedGoalModal";
import {
  DELETE_SCOPES,
  defaultRecurrenceUntil,
  expandRecurringEvents,
  hasRecurrenceDeleteOptions,
  recurrenceDeleteFetchRange,
  selectEventsForRecurrenceDelete,
} from "./schedule/recurrence";

// ── 常量 ──────────────────────────────────────────────────────────────────────
// 2026-05-13 — show the full 0:00-24:00 day so the user can see the whole
// timeline on one screen. SLOT_H is no longer a module-level constant; it
// becomes responsive state inside the component (slotH) so 24 rows of hour
// labels exactly fill the available scroll area instead of overflowing.
const HOUR_START  = 0;      // 显示起始小时（00:00）
const HOUR_END    = 24;     // 显示结束小时（24:00 / 次日 00:00）
const TOTAL_HOURS = HOUR_END - HOUR_START; // = 24
const NATURAL_SLOT_H = 52;  // 自然像素高度；当容器够大时使用
const MIN_SLOT_H     = 18;  // 最小像素高度；低于此值会显示滚动条而非压缩到不可读
const MAX_SLOT_H     = 80;  // 防止超大屏上小时格被过度拉伸
const HEADER_H    = 44;     // 顶部日期头高度
const TIME_W      = 36;     // 时间轴宽度
const MIN_EV_H    = 20;     // 最小事件块高度
const AUTO_SCROLL_ZONE  = 56;   // 拖拽时进入边缘多少像素触发自动滚动
const AUTO_SCROLL_SPEED = 18;   // 自动滚动最大速率（px/帧）

const CATEGORY_COLORS = { Work: "#4285F4", Event: "#d4a96a", Family: "#5dafb8" };
const CATEGORY_LABELS = { Work: "工作", Event: "事件", Family: "家庭" };
const DAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];
const MODAL_OVERLAY = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,.6)",
  backdropFilter: "blur(4px)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 200,
  padding: 16,
  boxSizing: "border-box",
  overflowY: "auto",
};
const MODAL_CARD = {
  width: "100%",
  maxWidth: 480,
  maxHeight: "calc(100vh - 32px)",
  overflowY: "auto",
  background: "#1a2a3a",
  border: "1px solid rgba(255,255,255,.08)",
  borderRadius: 14,
  padding: "20px 16px 24px",
  boxSizing: "border-box",
  WebkitOverflowScrolling: "touch",
};

// ── 时间工具 ──────────────────────────────────────────────────────────────────
// 2026-05-13: factored so slotH is passed in. The component owns the
// responsive slotH state; helpers below stay pure for testability.
function timeToY(t, slotH) {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return (h + m / 60 - HOUR_START) * slotH;
}

function yToTime(y, slotH, snap = 30, allowEnd = false) {
  const totalMin = Math.round((y / slotH + HOUR_START) * 60 / snap) * snap;
  // allowEnd=true: 终止时间允许等于 HOUR_END（即 24:00）；否则起始时间最多到 HOUR_END - snap
  const maxMin = allowEnd ? HOUR_END * 60 : HOUR_END * 60 - snap;
  const clamped = Math.max(HOUR_START * 60, Math.min(maxMin, totalMin));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function durationH(ts, te) {
  if (!ts || !te) return 1;
  const [sh, sm] = ts.split(":").map(Number);
  const [eh, em] = te.split(":").map(Number);
  return Math.max(0.5, (eh * 60 + em - sh * 60 - sm) / 60);
}

function addHours(t, h) {
  if (!t) return null;
  const [hh, mm] = t.split(":").map(Number);
  const total = Math.min(HOUR_END * 60, hh * 60 + mm + h * 60);
  const nh = Math.floor(total / 60);
  const nm = total % 60;
  return `${String(nh).padStart(2, "0")}:${String(nm).padStart(2, "0")}`;
}

function readGoalDragPayload(dataTransfer) {
  const raw = dataTransfer?.getData("application/x-osborn-goal");
  if (!raw) return null;
  try {
    const payload = JSON.parse(raw);
    if (!payload?.id || !payload?.title) return null;
    return payload;
  } catch {
    return null;
  }
}

function canAcceptGoalDrag(dataTransfer) {
  return Array.from(dataTransfer?.types || []).includes("application/x-osborn-goal");
}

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

function todaySh() {
  return localDateISO(getTZ());
}

// ── AddSchModal (内联新增) ────────────────────────────────────────────────────
const CATS = ["Work", "Event", "Family"];
function AddModal({ defaultDate, defaultTime, onSave, onClose }) {
  const [f, setF] = useState({
    title: "", date: defaultDate, timeStart: defaultTime || "", timeEnd: "", category: "Work",
    recurrenceFrequency: "none", recurrenceEndMode: "date", recurrenceUntil: defaultRecurrenceUntil(defaultDate),
  });
  return (
    <div className="wk-modal-overlay" style={MODAL_OVERLAY}
      onClick={onClose}>
      <div className="wk-modal-card" style={MODAL_CARD}
        onClick={e => e.stopPropagation()}>
        <h3 style={{ fontSize: 15, fontWeight: 600, margin: "0 0 14px", color: "#e8e6e1" }}>新增日程</h3>
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          <input style={INP} placeholder="事件名称…" value={f.title}
            onChange={e => setF({ ...f, title: e.target.value })} autoFocus style={{ ...INP, flex: 1 }} />
          <MicButton onTranscript={t => setF(p => ({ ...p, title: t }))} style={{ height: 32 }} />
        </div>
        <div className="wk-modal-row" style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <div className="wk-modal-date"><LBL>日期</LBL><input style={INP} type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value, recurrenceUntil: defaultRecurrenceUntil(e.target.value) })} /></div>
          <div><LBL>开始</LBL><input style={INP} type="time" value={f.timeStart} onChange={e => setF({ ...f, timeStart: e.target.value })} /></div>
          <div><LBL>结束</LBL><input style={INP} type="time" value={f.timeEnd} onChange={e => setF({ ...f, timeEnd: e.target.value })} /></div>
        </div>
        <div className="wk-modal-row" style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <div>
            <LBL>重复</LBL>
            <select style={INP} value={f.recurrenceFrequency} onChange={e => setF({ ...f, recurrenceFrequency: e.target.value })}>
              <option value="none">不重复</option>
              <option value="daily">每日</option>
              <option value="weekly">每周</option>
            </select>
          </div>
          {f.recurrenceFrequency !== "none" && (
            <div>
              <LBL>结束方式</LBL>
              <select style={INP} value={f.recurrenceEndMode} onChange={e => setF({ ...f, recurrenceEndMode: e.target.value })}>
                <option value="date">结束日期</option>
                <option value="never">永不结束</option>
              </select>
            </div>
          )}
        </div>
        {f.recurrenceFrequency !== "none" && f.recurrenceEndMode === "date" && (
          <div className="wk-modal-row" style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <div className="wk-modal-date">
              <LBL>结束日期</LBL>
              <input style={INP} type="date" min={f.date} value={f.recurrenceUntil} onChange={e => setF({ ...f, recurrenceUntil: e.target.value })} />
            </div>
          </div>
        )}
        <div style={{ display: "flex", gap: 6, marginBottom: 14 }}>
          {CATS.map(cat => (
            <button key={cat} onClick={() => setF({ ...f, category: cat })}
              style={{ flex: 1, padding: "6px 0", borderRadius: 6, fontSize: 12, cursor: "pointer",
                border: `1px solid ${f.category === cat ? CATEGORY_COLORS[cat] : "rgba(255,255,255,.08)"}`,
                background: f.category === cat ? `${CATEGORY_COLORS[cat]}22` : "transparent",
                color: f.category === cat ? CATEGORY_COLORS[cat] : "rgba(232,230,225,.5)" }}>
              {CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="wk-btn" style={{ flex: 1, padding: 8, background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 7, color: "rgba(232,230,225,.5)", fontSize: 12, cursor: "pointer" }}
            onClick={onClose}>取消</button>
          <button className="wk-btn" style={{ flex: 2, padding: 8, background: "#5dafb8", border: "none", borderRadius: 7, color: "#fff", fontSize: 13, fontWeight: 600, cursor: "pointer" }}
            onClick={() => { if (f.title.trim()) onSave({ title: enrichTitle(f.title.trim()), date: f.date, timeStart: f.timeStart || null, timeEnd: f.timeEnd || null, category: f.category, recurrence: { frequency: f.recurrenceFrequency, endMode: f.recurrenceEndMode, until: f.recurrenceUntil } }); }}>
            添加
          </button>
        </div>
      </div>
    </div>
  );
}
// ── EditModal (Bug #3, 2026-05-13) ────────────────────────────────────────
// Edit an existing schedule event. Mirrors AddModal layout but prefilled
// from the event and titled "编辑日程". Calls onSave(id, patch) where
// patch contains only the changed fields (the caller routes through
// patchEvent → outbox → PATCH /api/notion-schedule).
function EditModal({ event, onSave, onClose, onDelete, onToggleDone }) {
  const [f, setF] = useState({
    title: event.title || "",
    date: event.date || "",
    timeStart: event.timeStart || "",
    timeEnd: event.timeEnd || "",
    category: event.category || "Work",
  });
  const save = () => {
    if (!f.title.trim()) return;
    const patch = {};
    const cleanTitle = enrichTitle(f.title.trim());
    if (cleanTitle !== event.title) patch.title = cleanTitle;
    if (f.date !== event.date) patch.date = f.date;
    if ((f.timeStart || null) !== (event.timeStart || null)) patch.timeStart = f.timeStart || null;
    if ((f.timeEnd || null) !== (event.timeEnd || null)) patch.timeEnd = f.timeEnd || null;
    if (f.category !== event.category) patch.category = f.category;
    onSave(event.id, patch);
  };
  return (
    <div className="wk-modal-overlay" style={MODAL_OVERLAY}
      onClick={onClose}>
      <div className="wk-modal-card" style={MODAL_CARD}
        onClick={e => e.stopPropagation()}>
        <h3 style={{ fontSize: 15, fontWeight: 600, margin: "0 0 14px", color: "#e8e6e1" }}>编辑日程</h3>
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          <input style={{ ...INP, flex: 1 }} placeholder="事件名称…" value={f.title}
            onChange={e => setF({ ...f, title: e.target.value })}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); } }}
            autoFocus />
          <MicButton onTranscript={t => setF(p => ({ ...p, title: t }))} style={{ height: 32 }} />
        </div>
        <div className="wk-modal-row" style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <div className="wk-modal-date"><LBL>日期</LBL><input style={INP} type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></div>
          <div><LBL>开始</LBL><input style={INP} type="time" value={f.timeStart} onChange={e => setF({ ...f, timeStart: e.target.value })} /></div>
          <div><LBL>结束</LBL><input style={INP} type="time" value={f.timeEnd} onChange={e => setF({ ...f, timeEnd: e.target.value })} /></div>
        </div>
        <div style={{ display: "flex", gap: 6, marginBottom: 14 }}>
          {CATS.map(cat => (
            <button key={cat} onClick={() => setF({ ...f, category: cat })}
              style={{ flex: 1, padding: "6px 0", borderRadius: 6, fontSize: 12, cursor: "pointer",
                border: `1px solid ${f.category === cat ? CATEGORY_COLORS[cat] : "rgba(255,255,255,.08)"}`,
                background: f.category === cat ? `${CATEGORY_COLORS[cat]}22` : "transparent",
                color: f.category === cat ? CATEGORY_COLORS[cat] : "rgba(232,230,225,.5)" }}>
              {CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            style={{ width: 34, height: 34, borderRadius: 17, border: `1px solid ${event.done ? "#5dafb8" : "rgba(255,255,255,.16)"}`, background: event.done ? "#5dafb8" : "transparent", color: event.done ? "#fff" : "rgba(232,230,225,.55)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", padding: 0, flexShrink: 0 }}
            aria-label={event.done ? "取消完成" : "标记完成"}
            title={event.done ? "取消完成" : "标记完成（仅事件执行）"}
            onClick={() => onToggleDone(event)}
          >
            {event.done && <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><polyline points="20 6 9 17 4 12"/></svg>}
          </button>
          <button
            type="button"
            className="wk-btn"
            style={{ flex: 1, padding: 8, background: "rgba(232,93,93,.08)", border: "1px solid rgba(232,93,93,.28)", borderRadius: 7, color: "#e85d5d", fontSize: 12, cursor: "pointer" }}
            onClick={() => onDelete(event)}
          >删除</button>
          <button
            type="button"
            className="wk-btn"
            style={{ flex: 1, padding: 8, background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 7, color: "rgba(232,230,225,.5)", fontSize: 12, cursor: "pointer" }}
            onClick={onClose}>取消</button>
          <button className="wk-btn" style={{ flex: 2, padding: 8, background: "#5dafb8", border: "none", borderRadius: 7, color: "#fff", fontSize: 13, fontWeight: 600, cursor: "pointer" }}
            onClick={save}>保存</button>
        </div>
      </div>
    </div>
  );
}

function RecurrenceDeleteModal({ event, onClose, onSelect }) {
  return (
    <div style={{ ...MODAL_OVERLAY, background: "rgba(0,0,0,.58)", zIndex: 260 }}
      onClick={onClose}>
      <div style={{ ...MODAL_CARD, maxWidth: 420, padding: "18px 16px 24px" }}
        onClick={e => e.stopPropagation()}>
        <h3 style={{ fontSize: 15, fontWeight: 650, margin: "0 0 6px", color: "#e8e6e1" }}>删除重复日程</h3>
        <p style={{ margin: "0 0 14px", color: "rgba(232,230,225,.52)", fontSize: 12, lineHeight: 1.5 }}>{event.title}</p>
        {[
          [DELETE_SCOPES.one, "仅此日程"],
          [DELETE_SCOPES.following, "此日程及后续"],
          [DELETE_SCOPES.all, "整个重复系列"],
        ].map(([scope, label]) => (
          <button key={scope} type="button" onClick={() => onSelect(scope)}
            style={{ width: "100%", display: "block", textAlign: "left", padding: "10px 11px", marginBottom: 7, borderRadius: 8, border: "1px solid rgba(232,93,93,.22)", background: "rgba(232,93,93,.07)", color: "#e8e6e1", cursor: "pointer", fontSize: 12 }}>
            {label}
          </button>
        ))}
        <button type="button" onClick={onClose} style={{ width: "100%", padding: 9, borderRadius: 8, border: "1px solid rgba(255,255,255,.08)", background: "rgba(255,255,255,.04)", color: "rgba(232,230,225,.55)", cursor: "pointer", fontSize: 12 }}>取消</button>
      </div>
    </div>
  );
}
const INP = { background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, color: "#e8e6e1", fontSize: 12, padding: "6px 8px", width: "100%", outline: "none", boxSizing: "border-box" };
const LBL = ({ children }) => <div style={{ fontSize: 10, color: "rgba(232,230,225,.4)", marginBottom: 4 }}>{children}</div>;
const NAV_BTN = { background: "rgba(255,255,255,.04)", border: "1px solid rgba(93,175,184,.18)", borderRadius: 6, color: "rgba(232,230,225,.7)", fontSize: 12, padding: "3px 8px", cursor: "pointer", lineHeight: 1.2 };

export function eventsForRenderedDate(events, date, drag) {
  const dayEvs = events.filter(ev => ev.date === date && ev.timeStart);
  if (!drag?.id || drag.curDate !== date) return dayEvs;

  const dragged = events.find(ev => ev.id === drag.id);
  if (!dragged || (!dragged.timeStart && !drag.curTs)) return dayEvs;
  if (dayEvs.some(ev => ev.id === dragged.id)) return dayEvs;

  return [...dayEvs, dragged];
}

// ── 主组件 ────────────────────────────────────────────────────────────────────
function visiblePeriodDays(anchorDate, dayCount, offset) {
  if (dayCount === 7) {
    const date = new Date(`${anchorDate}T00:00:00Z`);
    const mondayOffset = (date.getUTCDay() + 6) % 7;
    const monday = addDaysToISODate(anchorDate, -mondayOffset + offset * 7);
    return Array.from({ length: 7 }, (_, index) => addDaysToISODate(monday, index));
  }
  const start = addDaysToISODate(anchorDate, offset * dayCount);
  return Array.from({ length: dayCount }, (_, index) => addDaysToISODate(start, index));
}

export default function WeekGridView({ inboxToken, onAddLinkedGoal, dayCount = 7, anchorDate = null, onAnchorDateChange }) {
  const todayISO = useMemo(todaySh, []);
  const baseDate = anchorDate || todayISO;
  // 触屏主设备：卡片不拦截滚动手势、点击直接编辑、按钮按触控目标放大
  const isCoarse = useCoarsePointer();

  const [weekOffset, setWeekOffset] = useState(0);
  const weekDays = useMemo(
    () => dayCount === 7 && !anchorDate
      ? getWeekDays(weekOffset)
      : visiblePeriodDays(baseDate, dayCount, weekOffset),
    [anchorDate, baseDate, dayCount, weekOffset],
  );
  const isCurrentWeek = weekOffset === 0 && baseDate === todayISO;

  useEffect(() => { setWeekOffset(0); }, [anchorDate, dayCount]);

  const goToday = useCallback(() => {
    setWeekOffset(0);
    onAnchorDateChange?.(todayISO);
  }, [onAnchorDateChange, todayISO]);

  const [events,   setEvents]   = useState([]);
  const [loading,  setLoading]  = useState(true);
  const [addModal, setAddModal] = useState(null); // { date, time }
  // Bug #3 (2026-05-13) — click-without-drag on an event opens this edit
  // modal. Mirrors the AddModal layout but prefilled from the event.
  const [editModal, setEditModal] = useState(null); // event object or null
  const [recurrenceDeleteTarget, setRecurrenceDeleteTarget] = useState(null);

  // 2026-05-13 schedule overflow menu (design doc 19_SCHEDULE_EVENT_MENU.md)
  const [menuOpenId, setMenuOpenId] = useState(null); // event.id whose `…` panel is open
  const [addGoalEvent, setAddGoalEvent] = useState(null); // event to seed an AddLinkedGoalModal from
  const menuTriggerRefs = useRef({}); // { [eventId]: HTMLButtonElement }

  // Drag state (mode: "move" | "resize-top" | "resize-bottom")
  const [drag, setDrag] = useState(null);
  // drag = { id, mode, origDate, origTs, origTe, curDate, curTs, curTe, startClientX, startClientY, grabOffsetY, moved }

  const gridRef   = useRef(null);
  const colRefs   = useRef({});   // date → DOM element
  const headers   = useRef({});   // date → { left, width }
  const dragJustEnded = useRef(false); // 防止拖拽结束后触发新增弹窗

  // ── Responsive slotH (2026-05-13) ────────────────────────────────────────
  // 24 hours × NATURAL_SLOT_H (52) = 1248px, which overflows most laptops
  // when the day grid lives inside `calc(100vh - 106px - <chrome>)`. To
  // honour the user's "single page 0-24" requirement we measure the grid
  // container after layout and shrink each hour cell so the full 24h
  // exactly fills the available height. Clamped to [MIN_SLOT_H, MAX_SLOT_H]
  // so very small viewports gracefully fall back to internal scroll and
  // very large viewports do not stretch each row to absurd heights.
  const [slotH, setSlotH] = useState(NATURAL_SLOT_H);
  useLayoutEffect(() => {
    if (typeof window === "undefined") return undefined;
    const measure = () => {
      const gridEl = gridRef.current;
      if (!gridEl) return;
      // 2026-08-15 手机端：≤760px 时 .life-os-schedule-surface 高度改为
      // auto（TideCalendar CSS），容器高度 = 内容高度，"fit" 计算会自引
      // 用（含全天事件时正反馈把 slotH 推到 MAX）。窄屏直接用自然行高，
      // 24 小时网格在页面流中自然展开，由整页滚动。
      if (window.matchMedia?.("(max-width: 760px)").matches) {
        setSlotH(prev => (prev === NATURAL_SLOT_H ? prev : NATURAL_SLOT_H));
        return;
      }
      const available = gridEl.clientHeight - HEADER_H;
      if (available <= 0) return;
      const fitted = available / TOTAL_HOURS;
      const next = Math.max(MIN_SLOT_H, Math.min(MAX_SLOT_H, fitted));
      // Avoid sub-pixel thrash; only update if it actually moves > 0.5px.
      setSlotH((prev) => (Math.abs(prev - next) > 0.5 ? next : prev));
    };
    measure();
    let ro;
    if (typeof ResizeObserver !== "undefined" && gridRef.current) {
      ro = new ResizeObserver(measure);
      ro.observe(gridRef.current);
    }
    window.addEventListener("resize", measure);
    return () => {
      if (ro) ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const dragPosRef    = useRef({ x: 0, y: 0 }); // 最后一次指针位置（用于 rAF 自动滚动）
  const fetchSeqRef   = useRef(0); // 请求序列号（防快速切换周次时的竞态）

  const authHdr = inboxToken
    ? { "Content-Type": "application/json", Authorization: `Bearer ${inboxToken}` }
    : {};

  // ── 拉取数据 ────────────────────────────────────────────────────────────────
  // 先尝试读 IDB 缓存（即使网络断了也能看到上次的周视图），再发起网络请求；
  // 成功后用 scheduleRepo.replaceRange 把当前 from..to 区间的缓存替换为远端
  const fetchWeek = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    if (!inboxToken) { setLoading(false); return; }
    setLoading(true);

    const from = weekDays[0];
    const to = weekDays[weekDays.length - 1];

    const cached = await scheduleRepo.getCachedRange({ from, to });
    if (seq !== fetchSeqRef.current) return; // 过期 — 用户已经切到别的周
    if (cached.length > 0) {
      setEvents(cached);
      setLoading(false);
    }

    try {
      const res = await fetch(`/api/notion-schedule?from=${from}&to=${to}`, { headers: authHdr });
      if (res.ok) {
        const items = await res.json();
        if (seq !== fetchSeqRef.current) return; // 过期响应，丢弃
        setEvents(items);
        broadcastGoalDueDates(items);
        scheduleRepo.replaceRange(items || [], { from, to }).catch(() => {});
      }
    } catch { /* silent — 缓存兜底已生效（若有） */ }
    finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, [inboxToken, weekDays.join(",")]);

  useEffect(() => { fetchWeek(); }, [fetchWeek]);

  useEffect(() => {
    const handleGoalAchieved = (event) => {
      const goalId = event?.detail?.goalId;
      if (!goalId) return;
      setEvents(prev => prev.filter(ev => !eventBelongsToGoal(ev, goalId)));
    };

    window.addEventListener("osborn:goal-achieved", handleGoalAchieved);
    return () => window.removeEventListener("osborn:goal-achieved", handleGoalAchieved);
  }, []);

  // ── 测量列宽（用于拖拽定位）────────────────────────────────────────────────
  const measureCols = useCallback(() => {
    weekDays.forEach(date => {
      const el = colRefs.current[date];
      if (el) {
        const rect = el.getBoundingClientRect();
        headers.current[date] = { left: rect.left, width: rect.width };
      }
    });
  }, [weekDays]);

  // ── PATCH 日程 ──────────────────────────────────────────────────────────────
  // Phase B: 走 outbox。先把变更乐观写入 IDB 缓存，立刻入队，然后由 outbox
  // 自己 fetch；网络失败也不会丢操作 — 重连后 OutboxReplay 自动重放。
  const patchEvent = useCallback(async (id, fields) => {
    scheduleRepo.patchEvent(id, fields).catch(() => {});
    try {
      await outbox.enqueue({
        entity: "schedule",
        op: "patch",
        ref_id: id,
        request: {
          url: `/api/notion-schedule?id=${encodeURIComponent(id)}`,
          method: "PATCH",
          headers: authHdr,
          body: fields,
        },
      });
      // Best-effort immediate flush — gives the same UX as before when online.
      outbox.replay({ fetcher: fetch }).catch(() => {});
    } catch (e) {
      console.error("[WeekGridView] patch enqueue error:", e.message);
    }
  }, [authHdr]);

  // ── 新增日程 ────────────────────────────────────────────────────────────────
  const addEvent = useCallback(async (fields) => {
    setAddModal(null);
    if (!inboxToken) return;
    try {
      const eventsToCreate = expandRecurringEvents(fields);
      const results = await Promise.all(eventsToCreate.map(eventFields => fetch("/api/notion-schedule", {
        method: "POST", headers: authHdr, body: JSON.stringify(eventFields),
      })));
      if (results.some(res => res.ok)) fetchWeek();
    } catch { /* silent */ }
  }, [inboxToken, authHdr, fetchWeek]);

  const linkGoalAsEvent = useCallback(async (goal, eventInput) => {
    if (!inboxToken) return;
    try {
      const res = await fetch("/api/life/links", {
        method: "POST",
        headers: authHdr,
        body: JSON.stringify({
          operation: "link_goal_to_event",
          goal_id: goal.id,
          goal_title: goal.title,
          event: {
            date: eventInput.date,
            time_start: eventInput.timeStart,
            time_end: eventInput.timeEnd,
            timezone: getTZ(),
          },
          source: "workspace_drag",
          sync_completion: true,
        }),
      });

      if (!res.ok) return;
      window.dispatchEvent(new CustomEvent("osborn:goal-scheduled", {
        detail: { goalId: goal.id, dueDate: eventInput.date },
      }));
      const result = await res.json();
      if (result?.event) {
        setEvents(prev => [
          ...prev.filter(ev => ev.id !== result.event.id),
          result.event,
        ]);
        broadcastGoalDueDates([result.event]);
      } else {
        fetchWeek();
      }
    } catch (err) {
      console.error("[WeekGridView] goal drop link error:", err.message);
    }
  }, [inboxToken, authHdr, fetchWeek]);

  // ── 完成切换 ────────────────────────────────────────────────────────────────
  const toggleDone = useCallback(async (ev) => {
    setEvents(prev => prev.map(e => e.id === ev.id ? { ...e, done: !e.done } : e));
    await patchEvent(ev.id, { done: !ev.done });
  }, [patchEvent]);

  const deleteEvents = useCallback(async (targetEvents) => {
    const ids = [...new Set(targetEvents.map(event => event.id).filter(Boolean))];
    if (ids.length === 0) return false;
    setEvents(prev => prev.filter(e => !ids.includes(e.id)));
    ids.forEach(id => scheduleRepo.removeEvent?.(id).catch(() => {}));
    try {
      const results = await Promise.all(ids.map(id => fetch(`/api/notion-schedule?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: authHdr,
      })));
      if (results.some(res => !res.ok)) {
        console.error("[WeekGridView] delete failed:", results.map(res => res.status).join(","));
        fetchWeek();
        return false;
      }
    } catch (err) {
      console.error("[WeekGridView] delete error:", err.message);
      fetchWeek();
      return false;
    }
    return true;
  }, [authHdr, fetchWeek]);

  const fetchEventsForDeleteScope = useCallback(async (ev, scope) => {
    const range = recurrenceDeleteFetchRange(ev, scope);
    if (!range || !inboxToken) return events;
    try {
      const res = await fetch(`/api/notion-schedule?from=${range.from}&to=${range.to}`, { headers: authHdr });
      if (!res.ok) return events;
      return await res.json();
    } catch {
      return events;
    }
  }, [authHdr, events, inboxToken]);

  const deleteEvent = useCallback(async (ev, scope = null) => {
    if (!scope && hasRecurrenceDeleteOptions(events, ev)) {
      setRecurrenceDeleteTarget(ev);
      return false;
    }
    const resolvedScope = scope || DELETE_SCOPES.one;
    if (!scope && typeof window !== "undefined" && !window.confirm(`删除「${ev.title}」？此操作无法撤销。`)) return false;
    const sourceEvents = await fetchEventsForDeleteScope(ev, resolvedScope);
    return deleteEvents(selectEventsForRecurrenceDelete(sourceEvents, ev, resolvedScope));
  }, [deleteEvents, fetchEventsForDeleteScope]);

  // ── 拖拽逻辑 ────────────────────────────────────────────────────────────────
  const onPointerDown = useCallback((e, ev, mode = "move") => {
    if (e.button !== undefined && e.button !== 0) return; // left only
    e.preventDefault();
    e.stopPropagation();
    measureCols();
    dragPosRef.current = { x: e.clientX, y: e.clientY };

    // 记录指针落点相对于卡片顶部的偏移（仅 move 模式有意义）
    // 没有该偏移时，applyDragMove 会把光标 Y 直接当作卡片顶部 → 卡片瞬间"跳走"
    let grabOffsetY = 0;
    if (mode === "move") {
      const gridEl = gridRef.current;
      if (gridEl) {
        const gridRect = gridEl.getBoundingClientRect();
        const scrollTop = gridEl.scrollTop;
        const relY = e.clientY - gridRect.top + scrollTop - HEADER_H;
        const cardTopY = timeToY(ev.timeStart, slotH) ?? 0;
        grabOffsetY = relY - cardTopY;
      }
    }

    setDrag({
      id: ev.id, mode,
      origDate: ev.date, origTs: ev.timeStart, origTe: ev.timeEnd,
      curDate: ev.date,  curTs:  ev.timeStart,  curTe:  ev.timeEnd,
      startClientY: e.clientY, startClientX: e.clientX,
      grabOffsetY, moved: false,
    });
    e.target.setPointerCapture?.(e.pointerId);
  }, [measureCols, slotH]);

  // 根据指针位置计算并应用拖拽更新（拆出来以便 rAF 自动滚动复用）
  const applyDragMove = useCallback((clientX, clientY) => {
    if (!drag) return;
    const gridEl = gridRef.current;
    if (!gridEl) return;
    const gridRect = gridEl.getBoundingClientRect();
    const scrollTop = gridEl.scrollTop;
    const relY = clientY - gridRect.top + scrollTop - HEADER_H;

    if (drag.mode === "resize-top") {
      // Resize top: change start time, keep end time fixed
      const newTs = yToTime(relY, slotH, 15);
      // Prevent start from going past end (minimum 15 min)
      const endMin = drag.origTe ? (parseInt(drag.origTe.split(":")[0]) * 60 + parseInt(drag.origTe.split(":")[1])) : null;
      const startMin = parseInt(newTs.split(":")[0]) * 60 + parseInt(newTs.split(":")[1]);
      if (endMin !== null && startMin >= endMin - 14) return;
      setDrag(d => d ? { ...d, curTs: newTs, curTe: drag.origTe, curDate: drag.origDate } : null);
    } else if (drag.mode === "resize-bottom") {
      // Resize bottom: change end time, keep start time fixed (允许扩展到 24:00)
      const newTe = yToTime(relY, slotH, 15, true);
      const startMin = drag.origTs ? (parseInt(drag.origTs.split(":")[0]) * 60 + parseInt(drag.origTs.split(":")[1])) : null;
      const endMin = parseInt(newTe.split(":")[0]) * 60 + parseInt(newTe.split(":")[1]);
      if (startMin !== null && endMin <= startMin + 14) return;
      setDrag(d => d ? { ...d, curTs: drag.origTs, curTe: newTe, curDate: drag.origDate } : null);
    } else {
      // Move mode: Y → new timeStart, duration preserved
      // 用 grabOffsetY 把"光标在卡片内的相对落点"钉住，避免卡片瞬移到光标位置
      const anchoredY = relY - (drag.grabOffsetY || 0);
      const newTs = yToTime(anchoredY, slotH, 30);
      let newTe = drag.origTs && drag.origTe
        ? addHours(newTs, durationH(drag.origTs, drag.origTe))
        : null;

      // X → new date column
      let newDate = drag.origDate;
      for (const [date, pos] of Object.entries(headers.current)) {
        if (clientX >= pos.left && clientX < pos.left + pos.width) {
          newDate = date;
          break;
        }
      }
      setDrag(d => d ? { ...d, curDate: newDate, curTs: newTs, curTe: newTe } : null);
    }
  }, [drag, slotH]);

  const onPointerMove = useCallback((e) => {
    if (!drag) return;
    dragPosRef.current = { x: e.clientX, y: e.clientY };
    // 累计位移超过阈值视为真实拖拽/滚动 — pointerup 时不再当作点击
    if (!drag.moved && Math.abs(e.clientX - drag.startClientX) + Math.abs(e.clientY - drag.startClientY) > 6) {
      setDrag(d => d ? { ...d, moved: true } : d);
    }
    applyDragMove(e.clientX, e.clientY);
  }, [drag, applyDragMove]);

  // 浏览器接管手势（触屏上通常是滚动）时触发 pointercancel：只清状态，
  // 绝不当作点击打开编辑弹窗 — 否则手机上滚动网格会误弹编辑窗。
  const onPointerCancel = useCallback(() => {
    if (!drag) return;
    setDrag(null);
    dragJustEnded.current = true;
    setTimeout(() => { dragJustEnded.current = false; }, 200);
  }, [drag]);

  // 拖拽时自动滚动（指针靠近视口上下边缘时持续滚动）
  useEffect(() => {
    if (!drag) return;
    let rafId = null;
    const tick = () => {
      const gridEl = gridRef.current;
      if (gridEl) {
        const rect = gridEl.getBoundingClientRect();
        const y = dragPosRef.current.y;
        let dy = 0;
        if (y > rect.bottom - AUTO_SCROLL_ZONE) {
          const overage = Math.min(AUTO_SCROLL_ZONE, y - (rect.bottom - AUTO_SCROLL_ZONE));
          dy = Math.ceil(AUTO_SCROLL_SPEED * overage / AUTO_SCROLL_ZONE);
        } else if (y < rect.top + HEADER_H + AUTO_SCROLL_ZONE) {
          const overage = Math.min(AUTO_SCROLL_ZONE, (rect.top + HEADER_H + AUTO_SCROLL_ZONE) - y);
          dy = -Math.ceil(AUTO_SCROLL_SPEED * overage / AUTO_SCROLL_ZONE);
        }
        if (dy !== 0) {
          const before = gridEl.scrollTop;
          const max = gridEl.scrollHeight - gridEl.clientHeight;
          gridEl.scrollTop = Math.max(0, Math.min(max, before + dy));
          if (gridEl.scrollTop !== before) {
            applyDragMove(dragPosRef.current.x, dragPosRef.current.y);
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }, [drag, applyDragMove]);

  const onPointerUp = useCallback(async () => {
    if (!drag) return;
    const { id, mode, origDate, origTs, origTe, curDate, curTs, curTe } = drag;
    setDrag(null);

    // 标记拖拽刚结束，防止 click 事件触发新增弹窗
    dragJustEnded.current = true;
    setTimeout(() => { dragJustEnded.current = false; }, 200);

    const changed = curDate !== origDate || curTs !== origTs || curTe !== origTe;
    if (!changed) {
      // Bug #3 (2026-05-13) — pointerdown→pointerup without movement on
      // an event card (mode === "move") is treated as a click → open the
      // edit modal. Resize modes are ignored (they have dedicated handles).
      // 2026-08-15 — moved 阈值：轻微位移（<6px）仍算点击，真实拖拽后
      // 松手不再弹窗。
      if (mode === "move") {
        if (!drag.moved) {
          const ev = events.find(e => e.id === id);
          if (ev) setEditModal(ev);
        }
      }
      return;
    }

    // Optimistic update
    setEvents(prev => prev.map(e =>
      e.id === id ? { ...e, date: curDate, timeStart: curTs, timeEnd: curTe } : e
    ));

    const patch = { date: curDate, timeStart: curTs };
    if (curTe) patch.timeEnd = curTe;
    await patchEvent(id, patch);
  }, [drag, events, patchEvent]);

  // ── 手机端自动定位到当前时间（2026-08-15）────────────────────────────────
  // 手机上日程面是自然文档流（24×52px 网格约 1250px 高），首屏会落在
  // 00:00。进入本周视图时滚动页面让"现在"可见；仅在用户尚未滚动时执行
  // 一次，不打断用户的滚动位置。
  const autoScrolledRef = useRef(false);
  useEffect(() => {
    if (!isCoarse || autoScrolledRef.current) return;
    if (typeof window === "undefined" || window.innerWidth > 760) return;
    if (!isCurrentWeek || window.scrollY !== 0) return;
    const gridEl = gridRef.current;
    if (!gridEl) return;
    const [h, m] = localHHMM(getTZ()).split(":").map(Number);
    const nowY = (h + m / 60 - HOUR_START) * slotH;
    autoScrolledRef.current = true;
    if (nowY < 180) return; // 当前时间靠近顶部，无需滚动
    const top = gridEl.getBoundingClientRect().top + window.scrollY + HEADER_H + nowY - 140;
    window.scrollTo(0, Math.max(0, top));
  }, [isCoarse, slotH, isCurrentWeek]);

  // ── 点击空白区域新增 ────────────────────────────────────────────────────────
  const onGridClick = useCallback((e, date) => {
    // 拖拽中或拖拽刚结束时不弹新增窗口
    if (drag || dragJustEnded.current) return;
    // 点击事件块时不触发（只在空白区域触发）
    if (e.target.closest("[data-event-card]")) return;
    const gridEl = gridRef.current;
    if (!gridEl) return;
    const gridRect = gridEl.getBoundingClientRect();
    const relY = e.clientY - gridRect.top + gridEl.scrollTop - HEADER_H;
    const time = yToTime(relY, slotH, 60);
    setAddModal({ date, time });
  }, [drag, slotH]);

  const onGoalDrop = useCallback((e, date) => {
    const goal = readGoalDragPayload(e.dataTransfer);
    if (!goal) return;

    e.preventDefault();
    e.stopPropagation();
    dragJustEnded.current = true;
    setTimeout(() => { dragJustEnded.current = false; }, 200);

    const gridEl = gridRef.current;
    if (!gridEl) return;
    const gridRect = gridEl.getBoundingClientRect();
    const relY = e.clientY - gridRect.top + gridEl.scrollTop - HEADER_H;
    const timeStart = yToTime(relY, slotH, 30);
    const timeEnd = addHours(timeStart, 1);
    linkGoalAsEvent(goal, { date, timeStart, timeEnd });
  }, [linkGoalAsEvent, slotH]);

  // ── 重叠检测（Google Calendar 风格横向排列，上限 MAX_OVERLAP）──────────────
  const MAX_OVERLAP = 3; // 同一时段最多显示 3 个事件

  function layoutOverlaps(dayEvs) {
    // 按开始时间排序
    const sorted = [...dayEvs].sort((a, b) => (a.timeStart || "").localeCompare(b.timeStart || ""));
    const columns = []; // 每个 column 是一个数组，存放不重叠的事件
    const layout = new Map(); // ev.id → { col, totalCols }

    for (const ev of sorted) {
      const evStart = timeToY(ev.timeStart, slotH) ?? 0;
      const evEnd = evStart + Math.max(MIN_EV_H, durationH(ev.timeStart, ev.timeEnd) * slotH);

      // 找到第一个不冲突的列（最多 MAX_OVERLAP 列）
      let placed = false;
      for (let c = 0; c < Math.min(columns.length, MAX_OVERLAP); c++) {
        const lastInCol = columns[c][columns[c].length - 1];
        const lastEnd = (timeToY(lastInCol.timeStart, slotH) ?? 0) +
          Math.max(MIN_EV_H, durationH(lastInCol.timeStart, lastInCol.timeEnd) * slotH);
        if (evStart >= lastEnd - 1) { // -1 容差
          columns[c].push(ev);
          placed = true;
          break;
        }
      }
      if (!placed && columns.length < MAX_OVERLAP) {
        columns.push([ev]);
      } else if (!placed) {
        // 超过 MAX_OVERLAP，放入最后一列（堆叠）
        columns[MAX_OVERLAP - 1].push(ev);
      }
    }

    // 计算每个事件所属的列和总列数
    const totalCols = columns.length || 1;
    columns.forEach((col, colIdx) => {
      col.forEach(ev => layout.set(ev.id, { col: colIdx, totalCols }));
    });

    return layout;
  }

  // ── 渲染每天的事件 ──────────────────────────────────────────────────────────
  const renderEvents = (date) => {
    const dayEvs = eventsForRenderedDate(events, date, drag);
    const layout = layoutOverlaps(dayEvs);

    return dayEvs.map(ev => {
      const isDragging = drag?.id === ev.id;
      const showDate   = isDragging ? drag.curDate : ev.date;
      if (showDate !== date && isDragging) return null;

      const ts    = isDragging ? drag.curTs : ev.timeStart;
      const te    = isDragging ? drag.curTe : ev.timeEnd;
      const top   = timeToY(ts, slotH) ?? 0;
      const durH  = te ? durationH(ts, te) : 1;
      const height = Math.max(MIN_EV_H, durH * slotH - 2);
      const color  = CATEGORY_COLORS[ev.category] || CATEGORY_COLORS.Work;

      // 重叠布局：按列横向排列
      const pos = layout.get(ev.id) || { col: 0, totalCols: 1 };
      const colWidth = 100 / pos.totalCols;
      const leftPct = pos.col * colWidth;
      const widthPct = colWidth;

      const isResizing = isDragging && (drag.mode === "resize-top" || drag.mode === "resize-bottom");

      return (
        <div
          key={ev.id}
          data-event-card="true"
          onPointerDown={isCoarse ? undefined : e => onPointerDown(e, ev, "move")}
          onClick={isCoarse
            ? e => { e.stopPropagation(); setEditModal(ev); }
            : undefined}
          style={{
            position: "absolute",
            top,
            left: `calc(${leftPct}% + 1px)`,
            width: `calc(${widthPct}% - 3px)`,
            height,
            background: `${color}22`,
            border: `1px solid ${color}55`,
            borderLeft: `3px solid ${color}`,
            borderRadius: 5,
            padding: "2px 4px",
            cursor: isCoarse ? "pointer" : isDragging ? (isResizing ? "ns-resize" : "grabbing") : "grab",
            userSelect: "none",
            // 触屏：pan-y 让滚动手势穿透卡片（不启动拖拽）；桌面：none 保
            // 证拖拽期间浏览器不滚动
            touchAction: isCoarse ? "pan-y" : "none",
            opacity: isDragging ? 0.75 : ev.done ? 0.4 : 1,
            boxShadow: isDragging ? `0 4px 12px ${color}44` : "none",
            zIndex: isDragging ? 10 : 1,
            transition: isDragging ? "none" : "opacity .15s",
            overflow: "hidden",
          }}
        >
          {/* Top resize handle */}
          <div
            onPointerDown={e => onPointerDown(e, ev, "resize-top")}
            style={{
              position: "absolute", top: 0, left: 0, right: 0, height: isCoarse ? 14 : 6,
              cursor: "n-resize", zIndex: 2,
              touchAction: "none",
            }}
          />
          <p style={{ margin: 0, fontSize: isCoarse ? 11 : 10, fontWeight: 600, color, lineHeight: 1.3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {ev.title}
          </p>
          {height > 30 && (
            <p style={{ margin: 0, fontSize: 9, color: `${color}cc`, lineHeight: 1.2 }}>
              {ts}{te ? `–${te}` : ""}
            </p>
          )}
          {height > (isCoarse ? 36 : 50) && (
            <>
              {/* 2026-05-13: ✓ moved from right-bottom to left-bottom.
                  ✓ means "event executed" — does NOT mark any linked goal as done.
                  2026-08-15: 触屏 24px 触控目标（桌面 16px 不变）。 */}
              <button
                onPointerDown={e => e.stopPropagation()}
                onClick={e => { e.stopPropagation(); toggleDone(ev); }}
                aria-label={ev.done ? "取消完成" : "标记完成"}
                title={ev.done ? "取消完成" : "标记完成（仅事件执行）"}
                style={{ position: "absolute", bottom: 6, left: 4, width: isCoarse ? 24 : 16, height: isCoarse ? 24 : 16, borderRadius: "50%", border: `1px solid ${color}88`, background: ev.done ? color : "transparent", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", padding: 0, zIndex: 3 }}>
                {ev.done && <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3"><polyline points="20 6 9 17 4 12"/></svg>}
              </button>
              {/* 2026-05-13: NEW `…` overflow menu trigger. Panel renders via
                  portal in EventActionMenu (single instance below, outside the
                  per-event loop). Anchored to this button via menuTriggerRefs. */}
              <button
                ref={(el) => { if (el) menuTriggerRefs.current[ev.id] = el; else delete menuTriggerRefs.current[ev.id]; }}
                onPointerDown={e => e.stopPropagation()}
                onClick={e => { e.stopPropagation(); setMenuOpenId(prev => prev === ev.id ? null : ev.id); }}
                aria-label="更多操作"
                aria-haspopup="menu"
                aria-expanded={menuOpenId === ev.id}
                title="更多操作"
                style={{ position: "absolute", bottom: 6, right: 4, width: isCoarse ? 24 : 16, height: isCoarse ? 24 : 16, borderRadius: 4, border: `1px solid ${color}55`, background: menuOpenId === ev.id ? `${color}33` : "transparent", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", padding: 0, color, fontSize: 13, lineHeight: 1, zIndex: 3 }}
              >⋯</button>
            </>
          )}
          {/* Bottom resize handle */}
          <div
            onPointerDown={e => onPointerDown(e, ev, "resize-bottom")}
            style={{
              position: "absolute", bottom: 0, left: 0, right: 0, height: isCoarse ? 14 : 6,
              cursor: "s-resize", zIndex: 2,
              touchAction: "none",
            }}
          />
        </div>
      );
    });
  };

  // All-day events (no timeStart)
  const allDayFor = (date) =>
    events.filter(ev => ev.date === date && !ev.timeStart);

  // ── 渲染 ──────────────────────────────────────────────────────────────────
  const gridH = TOTAL_HOURS * slotH;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", userSelect: "none" }}>

      {/* ─── 顶部工具栏 ───────────────────────────────────────────────────── */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: 8, padding: "0 0 8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          <button
            onClick={() => setWeekOffset(o => o - 1)}
            title="上一周"
            style={{ ...NAV_BTN, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}
          >‹</button>
          <button
            onClick={goToday}
            disabled={isCurrentWeek}
            title="本周"
            style={{ ...NAV_BTN, opacity: isCurrentWeek ? 0.4 : 1, cursor: isCurrentWeek ? "default" : "pointer", minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}
          >本周</button>
          <button
            onClick={() => setWeekOffset(o => o + 1)}
            title="下一周"
            style={{ ...NAV_BTN, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}
          >›</button>
          <span style={{ fontSize: 11, color: "rgba(232,230,225,.5)", marginLeft: 6 }}>
            {formatWeekRange(weekDays)}
          </span>
        </div>
        <button
          onClick={goToday}
          disabled={isCurrentWeek}
          title="定位到今天所在周"
          style={{ ...NAV_BTN, opacity: isCurrentWeek ? 0.4 : 1, cursor: isCurrentWeek ? "default" : "pointer", minWidth: 46, minHeight: isCoarse ? 34 : undefined, padding: isCoarse ? "6px 12px" : "3px 8px" }}
        >今日</button>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          {loading && <span style={{ fontSize: 10, color: "rgba(232,230,225,.3)" }}>加载中…</span>}
        </div>
      </div>

      {/* ─── 可滚动主体 ───────────────────────────────────────────────────── */}
      <div
        ref={gridRef}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        style={{ flex: 1, overflowY: "auto", overflowX: "auto", position: "relative", touchAction: drag ? "none" : "pan-y" }}
      >
        <div style={{ display: "flex", minWidth: 320, position: "relative" }}>

          {/* 时间轴 */}
          <div style={{ width: TIME_W, flexShrink: 0, paddingTop: HEADER_H }}>
            {Array.from({ length: TOTAL_HOURS }, (_, i) => (
              <div key={i} style={{ height: slotH, display: "flex", alignItems: "flex-start", justifyContent: "flex-end", paddingRight: 6, boxSizing: "border-box" }}>
                <span style={{ fontSize: 9, color: "rgba(232,230,225,.25)", lineHeight: 1, marginTop: -5 }}>
                  {String(HOUR_START + i).padStart(2, "0")}
                </span>
              </div>
            ))}
          </div>

          {/* 7列 */}
          {weekDays.map((date, idx) => {
            const isToday = date === todayISO;
            const dayNum  = parseInt(date.slice(8), 10);
            const allDay  = allDayFor(date);

            // Today vertical line position
            const [nowH, nowM] = localHHMM(getTZ()).split(":").map(Number);
            const nowY = isToday ? (nowH + nowM / 60 - HOUR_START) * slotH : null;

            return (
              <div
                key={date}
                ref={el => { colRefs.current[date] = el; }}
                style={{ flex: 1, minWidth: 40, position: "relative", borderLeft: "1px solid rgba(255,255,255,.05)" }}
              >
                {/* 日期头 */}
                <div style={{
                  height: HEADER_H, display: "flex", flexDirection: "column",
                  alignItems: "center", justifyContent: "center", gap: 1,
                  position: "sticky", top: 0, zIndex: 5,
                  background: "#111c28", borderBottom: "1px solid rgba(255,255,255,.06)",
                }}>
                  <span style={{ fontSize: 9, color: isToday ? "#5dafb8" : "rgba(232,230,225,.35)", fontWeight: 500 }}>
                    {DAY_LABELS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]}
                  </span>
                  <span style={{
                    fontSize: 14, fontWeight: isToday ? 700 : 500, lineHeight: 1,
                    color: isToday ? "#fff" : "rgba(232,230,225,.7)",
                    background: isToday ? "#5dafb8" : "transparent",
                    borderRadius: "50%", width: 22, height: 22,
                    display: "flex", alignItems: "center", justifyContent: "center",
                  }}>
                    {dayNum}
                  </span>
                </div>

                {/* 全天事件 */}
                {allDay.length > 0 && (
                  <div style={{ padding: "2px 2px 3px", background: "rgba(255,255,255,.02)", borderBottom: "1px solid rgba(255,255,255,.04)" }}>
                    {allDay.map(ev => (
                      <div key={ev.id} style={{ fontSize: 9, padding: "1px 3px", borderRadius: 3, marginBottom: 1, background: `${CATEGORY_COLORS[ev.category] || "#5dafb8"}22`, color: CATEGORY_COLORS[ev.category] || "#5dafb8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {ev.title}
                      </div>
                    ))}
                  </div>
                )}

                {/* 时间网格 + 事件 */}
                <div
                  style={{ position: "relative", height: gridH, cursor: "crosshair" }}
                  onClick={e => onGridClick(e, date)}
                  onDragOver={e => {
                    if (canAcceptGoalDrag(e.dataTransfer)) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                    }
                  }}
                  onDrop={e => onGoalDrop(e, date)}
                >
                  {/* 小时分割线 */}
                  {Array.from({ length: TOTAL_HOURS }, (_, i) => (
                    <div key={i} style={{
                      position: "absolute", top: i * slotH, left: 0, right: 0,
                      borderTop: i === 0 ? "none" : "1px solid rgba(255,255,255,.04)",
                    }} />
                  ))}

                  {/* 半小时虚线 */}
                  {Array.from({ length: TOTAL_HOURS }, (_, i) => (
                    <div key={`h${i}`} style={{
                      position: "absolute", top: i * slotH + slotH / 2, left: 0, right: 0,
                      borderTop: "1px dashed rgba(255,255,255,.02)",
                    }} />
                  ))}

                  {/* 当前时间线 */}
                  {nowY !== null && nowY >= 0 && nowY <= gridH && (
                    <div style={{ position: "absolute", top: nowY, left: -1, right: 0, borderTop: "1.5px solid #5dafb8", zIndex: 3 }}>
                      <div style={{ width: 7, height: 7, borderRadius: "50%", background: "#5dafb8", position: "absolute", left: -3, top: -4 }} />
                    </div>
                  )}

                  {/* 事件块 */}
                  {renderEvents(date)}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 新增弹窗 */}
      {addModal && (
        <AddModal
          defaultDate={addModal.date}
          defaultTime={addModal.time}
          onSave={addEvent}
          onClose={() => setAddModal(null)}
        />
      )}
      {/* 编辑弹窗 — Bug #3 (2026-05-13) */}
      {editModal && (
        <EditModal
          event={editModal}
          onSave={(id, patch) => {
            if (Object.keys(patch).length === 0) { setEditModal(null); return; }
            // Optimistic local update so the user sees the change immediately.
            setEvents(prev => prev.map(e => e.id === id ? { ...e, ...patch } : e));
            patchEvent(id, patch);
            setEditModal(null);
          }}
          onClose={() => setEditModal(null)}
          onToggleDone={(ev) => {
            toggleDone(ev);
            setEditModal(null);
          }}
          onDelete={async (ev) => {
            const deleted = await deleteEvent(ev);
            if (deleted) setEditModal(null);
          }}
        />
      )}
      {recurrenceDeleteTarget && (
        <RecurrenceDeleteModal
          event={recurrenceDeleteTarget}
          onClose={() => setRecurrenceDeleteTarget(null)}
          onSelect={async scope => {
            const ev = recurrenceDeleteTarget;
            setRecurrenceDeleteTarget(null);
            const deleted = await deleteEvent(ev, scope);
            if (deleted) setEditModal(null);
          }}
        />
      )}
      {/* 2026-05-13 schedule overflow menu (portal-rendered, anchored to
          the `…` trigger of whichever card has menuOpenId set). */}
      {(() => {
        const ev = menuOpenId ? events.find(e => e.id === menuOpenId) : null;
        if (!ev) return null;
        return (
          <EventActionMenu
            open={true}
            anchorRef={{ current: menuTriggerRefs.current[ev.id] }}
            onClose={() => setMenuOpenId(null)}
            onMarkDone={() => toggleDone(ev)}
            onAddGoal={() => setAddGoalEvent(ev)}
            onEdit={() => setEditModal(ev)}
            onDelete={() => deleteEvent(ev)}
            eventDone={ev.done}
          />
        );
      })()}
      {/* 2026-05-13 add-linked-goal modal — creates a Goal Skill goal
          seeded from this event and POSTs via the parent's onAddLinkedGoal. */}
      {addGoalEvent && (
        <AddLinkedGoalModal
          event={addGoalEvent}
          onClose={() => setAddGoalEvent(null)}
          onSave={async ({ text, column }) => {
            const ev = addGoalEvent;
            setAddGoalEvent(null);
            if (typeof onAddLinkedGoal === "function") {
              await onAddLinkedGoal(ev, { text, column });
            }
          }}
        />
      )}
    </div>
  );
}
