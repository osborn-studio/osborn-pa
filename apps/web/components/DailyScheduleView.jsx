'use client';
// DailyScheduleView.jsx — Alpha 0.9 原生日程色块时间线
// 替代原 ScheduleView 的 GCal 依赖，数据来自 /api/notion-schedule
//
// Category 颜色：
//   Work   → #4285F4（蓝色，GCal 风格）
//   Event  → #d4a96a（琥珀色，与现有主题一致）
//   Family → #5dafb8（青色，陈正阳专色）

import { useState, useEffect, useRef, useCallback } from "react";
import { S, I, todayStr, enrichTitle } from "./lib";
import MicButton from "./MicButton";
import scheduleRepo from "../lib/local/repos/schedule";
import outbox from "../lib/local/outbox";
import { getScopeUserId } from "../lib/local/scope";
import { ensureScope } from "../lib/local/session-scope";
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

const CATEGORY_COLORS = {
  Work:   "#4285F4",
  Event:  "#d4a96a",
  Family: "#5dafb8",
};

const CATEGORIES = ["Work", "Event", "Family"];
const CATEGORY_LABELS = { Work: "工作", Event: "事件", Family: "家庭" };
const MODAL_OVERLAY = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,.55)",
  backdropFilter: "blur(3px)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 100,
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

// ── 新增日程弹窗 ──────────────────────────────────────────────────────────────
function AddSchModal({ onSave, onClose }) {
  const [f, setF] = useState({ title: "", date: todayStr(), timeStart: "", timeEnd: "", category: "Work", notes: "", recurrenceFrequency: "none", recurrenceEndMode: "date", recurrenceUntil: defaultRecurrenceUntil(todayStr()) });

  return (
    <div style={MODAL_OVERLAY}
      onClick={onClose}>
      <div style={MODAL_CARD}
        onClick={e => e.stopPropagation()}>
        <h3 style={{ fontSize: 15, fontWeight: 600, margin: "0 0 14px", color: "#e8e6e1" }}>新增日程</h3>

        {/* 标题 */}
        <div style={{ marginBottom: 10 }}>
          <label style={S.lbl}>名称</label>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input style={{ ...S.inp, flex: 1 }} placeholder="和谁做什么，或点麦克风说话…"
              value={f.title} onChange={e => setF({ ...f, title: e.target.value })} autoFocus />
            <MicButton onTranscript={t => setF(p => ({ ...p, title: t }))} style={{ height: 32 }} />
          </div>
        </div>

        {/* 日期 + 时间 */}
        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <div style={{ flex: 1 }}><label style={S.lbl}>日期</label>
            <input style={S.inp} type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value, recurrenceUntil: defaultRecurrenceUntil(e.target.value) })} /></div>
          <div style={{ flex: 1 }}><label style={S.lbl}>开始</label>
            <input style={S.inp} type="time" value={f.timeStart} onChange={e => setF({ ...f, timeStart: e.target.value })} /></div>
          <div style={{ flex: 1 }}><label style={S.lbl}>结束</label>
            <input style={S.inp} type="time" value={f.timeEnd} onChange={e => setF({ ...f, timeEnd: e.target.value })} /></div>
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <div style={{ flex: 1 }}>
            <label style={S.lbl}>重复</label>
            <select style={S.inp} value={f.recurrenceFrequency} onChange={e => setF({ ...f, recurrenceFrequency: e.target.value })}>
              <option value="none">不重复</option>
              <option value="daily">每日</option>
              <option value="weekly">每周</option>
            </select>
          </div>
          {f.recurrenceFrequency !== "none" && (
            <div style={{ flex: 1 }}>
              <label style={S.lbl}>结束方式</label>
              <select style={S.inp} value={f.recurrenceEndMode} onChange={e => setF({ ...f, recurrenceEndMode: e.target.value })}>
                <option value="date">结束日期</option>
                <option value="never">永不结束</option>
              </select>
            </div>
          )}
        </div>
        {f.recurrenceFrequency !== "none" && f.recurrenceEndMode === "date" && (
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <div style={{ flex: 1 }}>
              <label style={S.lbl}>结束日期</label>
              <input style={S.inp} type="date" min={f.date} value={f.recurrenceUntil} onChange={e => setF({ ...f, recurrenceUntil: e.target.value })} />
            </div>
          </div>
        )}

        {/* 分类 */}
        <div style={{ marginBottom: 10 }}>
          <label style={S.lbl}>分类</label>
          <div style={{ display: "flex", gap: 6 }}>
            {CATEGORIES.map(cat => (
              <button key={cat}
                style={{ flex: 1, padding: "6px 0", borderRadius: 6, border: `1px solid ${f.category === cat ? CATEGORY_COLORS[cat] : "rgba(255,255,255,.08)"}`, background: f.category === cat ? `${CATEGORY_COLORS[cat]}22` : "transparent", color: f.category === cat ? CATEGORY_COLORS[cat] : "rgba(232,230,225,.5)", fontSize: 12, cursor: "pointer" }}
                onClick={() => setF({ ...f, category: cat })}>
                {CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        </div>

        {/* 备注 */}
        <div style={{ marginBottom: 14 }}>
          <label style={S.lbl}>备注</label>
          <input style={S.inp} placeholder="可选" value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} />
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button style={{ flex: 1, padding: "8px", background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 7, color: "rgba(232,230,225,.55)", fontSize: 12, cursor: "pointer" }}
            onClick={onClose}>取消</button>
          <button style={S.saveBtn}
            onClick={() => { if (f.title.trim()) onSave({ title: enrichTitle(f.title.trim()), date: f.date, timeStart: f.timeStart || null, timeEnd: f.timeEnd || null, category: f.category, notes: f.notes, recurrence: { frequency: f.recurrenceFrequency, endMode: f.recurrenceEndMode, until: f.recurrenceUntil } }); }}>
            添加
          </button>
        </div>
      </div>
    </div>
  );
}

// ── 编辑日程弹窗 (Bug #3, 2026-05-13) ─────────────────────────────────────────
// Mirror AddSchModal layout but prefilled from `event` and titled "编辑日程".
// onSave(id, patch) sends only the changed fields; caller routes via
// scheduleRepo.patchEvent → outbox → PATCH /api/notion-schedule.
function EditSchModal({ event, onSave, onClose, onDelete, onToggleDone }) {
  const [f, setF] = useState({
    title: event.title || "",
    date: event.date || todayStr(),
    timeStart: event.timeStart || "",
    timeEnd: event.timeEnd || "",
    category: event.category || "Work",
    notes: event.notes || "",
  });
  const save = () => {
    if (!f.title.trim()) return;
    const cleanTitle = enrichTitle(f.title.trim());
    const patch = {};
    if (cleanTitle !== event.title) patch.title = cleanTitle;
    if (f.date !== event.date) patch.date = f.date;
    if ((f.timeStart || null) !== (event.timeStart || null)) patch.timeStart = f.timeStart || null;
    if ((f.timeEnd || null) !== (event.timeEnd || null)) patch.timeEnd = f.timeEnd || null;
    if (f.category !== event.category) patch.category = f.category;
    if ((f.notes || "") !== (event.notes || "")) patch.notes = f.notes;
    onSave(event.id, patch);
  };
  return (
    <div style={MODAL_OVERLAY}
      onClick={onClose}>
      <div style={{ ...MODAL_CARD, maxWidth: 460 }}
        onClick={e => e.stopPropagation()}>
        <h3 style={{ fontSize: 15, fontWeight: 600, margin: "0 0 14px", color: "#e8e6e1" }}>编辑日程</h3>
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          <input
            style={{ background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, color: "#e8e6e1", fontSize: 12, padding: "6px 8px", flex: 1, outline: "none", boxSizing: "border-box" }}
            placeholder="事件名称…"
            value={f.title}
            onChange={e => setF({ ...f, title: e.target.value })}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); } }}
            autoFocus
          />
          <MicButton onTranscript={t => setF(p => ({ ...p, title: t }))} style={{ height: 32 }} />
        </div>
        <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 10, color: "rgba(232,230,225,.4)", marginBottom: 4 }}>日期</div>
            <input type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} style={{ background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, color: "#e8e6e1", fontSize: 12, padding: "6px 8px", width: "100%", outline: "none", boxSizing: "border-box" }} />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 10, color: "rgba(232,230,225,.4)", marginBottom: 4 }}>开始</div>
            <input type="time" value={f.timeStart} onChange={e => setF({ ...f, timeStart: e.target.value })} style={{ background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, color: "#e8e6e1", fontSize: 12, padding: "6px 8px", width: "100%", outline: "none", boxSizing: "border-box" }} />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 10, color: "rgba(232,230,225,.4)", marginBottom: 4 }}>结束</div>
            <input type="time" value={f.timeEnd} onChange={e => setF({ ...f, timeEnd: e.target.value })} style={{ background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, color: "#e8e6e1", fontSize: 12, padding: "6px 8px", width: "100%", outline: "none", boxSizing: "border-box" }} />
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, marginBottom: 14 }}>
          {CATEGORIES.map(cat => (
            <button
              key={cat}
              onClick={() => setF({ ...f, category: cat })}
              style={{
                flex: 1, padding: "6px 0", borderRadius: 6, fontSize: 12, cursor: "pointer",
                border: `1px solid ${f.category === cat ? CATEGORY_COLORS[cat] : "rgba(255,255,255,.08)"}`,
                background: f.category === cat ? `${CATEGORY_COLORS[cat]}22` : "transparent",
                color: f.category === cat ? CATEGORY_COLORS[cat] : "rgba(232,230,225,.5)",
              }}
            >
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
            {event.done && <I.Check />}
          </button>
          <button
            type="button"
            style={{ flex: 1, padding: 8, background: "rgba(232,93,93,.08)", border: "1px solid rgba(232,93,93,.28)", borderRadius: 7, color: "#e85d5d", fontSize: 12, cursor: "pointer" }}
            onClick={() => onDelete(event)}
          >删除</button>
          <button
            style={{ flex: 1, padding: 8, background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", borderRadius: 7, color: "rgba(232,230,225,.5)", fontSize: 12, cursor: "pointer" }}
            onClick={onClose}
          >取消</button>
          <button
            style={{ flex: 2, padding: 8, background: "#5dafb8", border: "none", borderRadius: 7, color: "#fff", fontSize: 13, fontWeight: 600, cursor: "pointer" }}
            onClick={save}
          >保存</button>
        </div>
      </div>
    </div>
  );
}

function RecurrenceDeleteModal({ event, onClose, onSelect }) {
  return (
    <div style={{ ...MODAL_OVERLAY, background: "rgba(0,0,0,.58)", backdropFilter: "blur(4px)", zIndex: 120 }}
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

// ── 日程色块 ──────────────────────────────────────────────────────────────────
// 2026-05-13 layout swap (design doc 19_SCHEDULE_EVENT_MENU.md):
//   ✓ button moved from the right to BETWEEN the color strip and the
//     content. ✓ semantics = "event executed" — does NOT mark any linked
//     goal as done; goal achievement happens in Goal Skill.
//   `…` button NEW on the right, opens the EventActionMenu portal with
//     Mark Complete / Add Linked Goal / Edit / Delete items.
function EventBlock({ event, onToggleDone, onReschedule, onEdit, onMenuOpen, menuOpen, menuTriggerRef }) {
  const color = CATEGORY_COLORS[event.category] || CATEGORY_COLORS.Work;
  const timeLabel = event.timeStart ? `${event.timeStart}${event.timeEnd ? " – " + event.timeEnd : ""}` : "全天";
  const [rescheduling, setRescheduling] = useState(false);
  const [hint, setHint] = useState("");

  const handleVoice = (transcript) => {
    if (!transcript?.trim()) return;
    setRescheduling(true);
    setHint(`"${transcript.trim()}"…`);
    onReschedule(event, transcript.trim()).finally(() => {
      setRescheduling(false);
      setHint("");
    });
  };

  return (
    <div style={{ marginBottom: 6 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10, background: `${color}14`, border: `1px solid ${color}30`, opacity: event.done ? 0.5 : 1 }}>
        {/* 左侧色条 */}
        <div style={{ width: 3, alignSelf: "stretch", borderRadius: 2, background: color, flexShrink: 0 }} />

        {/* ✓ 按钮 — 2026-05-13 moved to the LEFT. Means "event executed"
            only; does NOT mark a linked goal as done. */}
        <button
          onClick={(e) => { e.stopPropagation(); onToggleDone(event); }}
          aria-label={event.done ? "取消完成" : "标记完成"}
          title={event.done ? "取消完成" : "标记完成（仅事件执行）"}
          style={{ width: 22, height: 22, borderRadius: "50%", border: `1.5px solid ${event.done ? color : "rgba(255,255,255,.18)"}`, background: event.done ? color : "transparent", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0, color: event.done ? "#fff" : "rgba(255,255,255,.3)", transition: "all .15s", padding: 0 }}
        >
          {event.done && <I.Check />}
        </button>

        {/* 内容 — 整块可点击进入编辑弹窗 (Bug #3 fix 2026-05-13) */}
        <div
          style={{ flex: 1, minWidth: 0, cursor: typeof onEdit === "function" ? "pointer" : "default" }}
          onClick={() => { if (typeof onEdit === "function") onEdit(event); }}
          title={typeof onEdit === "function" ? "点击编辑日程" : undefined}
        >
          <p style={{ margin: 0, fontSize: 13, fontWeight: 500, color: "#e8e6e1", textDecoration: event.done ? "line-through" : "none", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {event.title}
          </p>
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 3 }}>
            <span style={{ fontSize: 11, color: "rgba(232,230,225,.45)" }}>{timeLabel}</span>
            <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 4, background: `${color}22`, color }}>
              {CATEGORY_LABELS[event.category] || event.category}
            </span>
          </div>
        </div>

        {/* 语音改期按钮 */}
        <MicButton
          onTranscript={handleVoice}
          style={{ height: 26, padding: "0 6px", opacity: rescheduling ? 0.5 : 1 }}
          title="语音改期"
        />

        {/* `…` 更多操作 — 2026-05-13 (design doc 19). Anchor for the
            portal-rendered EventActionMenu. */}
        <button
          ref={menuTriggerRef}
          onClick={(e) => { e.stopPropagation(); onMenuOpen && onMenuOpen(event); }}
          aria-label="更多操作"
          aria-haspopup="menu"
          aria-expanded={!!menuOpen}
          title="更多操作"
          style={{ width: 26, height: 26, borderRadius: 7, border: "1px solid rgba(255,255,255,.1)", background: menuOpen ? "rgba(255,255,255,.08)" : "transparent", color: "rgba(232,230,225,.6)", fontSize: 16, lineHeight: 1, cursor: "pointer", flexShrink: 0, padding: 0 }}
        >⋯</button>
      </div>

      {/* 改期状态提示 */}
      {hint && (
        <div style={{ fontSize: 10, color: "rgba(232,230,225,.4)", padding: "3px 14px", fontStyle: "italic" }}>
          {rescheduling ? `🎤 解析中：${hint}` : hint}
        </div>
      )}
    </div>
  );
}

// ── 主组件 ────────────────────────────────────────────────────────────────────
// initialEvents: 周视图已拉取时直接传入，避免重复请求
export default function DailyScheduleView({ date = null, inboxToken, compact = false, initialEvents = null, onAddLinkedGoal }) {
  const targetDate = date || todayStr();
  const [events, setEvents] = useState(initialEvents || []);
  const [loading, setLoading] = useState(initialEvents === null);
  const [showAdd, setShowAdd] = useState(false);
  // Bug #3 (2026-05-13) — click on an event opens this edit modal.
  const [editTarget, setEditTarget] = useState(null);
  const [recurrenceDeleteTarget, setRecurrenceDeleteTarget] = useState(null);
  // 2026-05-13 overflow menu state (design doc 19_SCHEDULE_EVENT_MENU.md).
  const [menuOpenId, setMenuOpenId] = useState(null);
  const [addGoalEvent, setAddGoalEvent] = useState(null);
  const menuTriggerRefs = useRef({}); // { [eventId]: HTMLButtonElement }
  const debounceTimers = useRef({});

  const headers = inboxToken
    ? { "Content-Type": "application/json", Authorization: `Bearer ${inboxToken}` }
    : {};

  // ── 拉取日程（仅在没有 initialEvents 时拉取）──────────────────────────────
  // L1 缓存：先读 IDB（离线/弱网首屏立刻有内容），再发起网络请求；
  // 成功后用 scheduleRepo.replaceDate 替换该 date 的缓存
  const fetchEvents = useCallback(async () => {
    if (!inboxToken) { setLoading(false); return; }
    const sortInPlace = (data) => data.sort((a, b) => {
      if (!a.timeStart && !b.timeStart) return 0;
      if (!a.timeStart) return 1;
      if (!b.timeStart) return -1;
      return a.timeStart.localeCompare(b.timeStart);
    });

    const cached = await scheduleRepo.getCachedDate(targetDate);
    if (cached.length > 0) {
      sortInPlace(cached);
      setEvents(cached);
      setLoading(false);
    }

    try {
      await ensureScope(); // the account must be known before the request (I10)
      const requester = getScopeUserId(); // the response belongs to this account only
      const res = await fetch(`/api/notion-schedule?date=${targetDate}`, { headers });
      if (res.ok) {
        const data = await res.json();
        if (getScopeUserId() !== requester) return;
        sortInPlace(data);
        setEvents(data);
        scheduleRepo.replaceDate(data || [], targetDate, { userId: requester }).catch(() => {});
      }
    } catch (err) {
      console.error("[DailyScheduleView] fetch error:", err.message);
    } finally {
      setLoading(false);
    }
  }, [targetDate, inboxToken]);

  useEffect(() => {
    if (initialEvents !== null) { setEvents(initialEvents); setLoading(false); return; }
    fetchEvents();
  }, [fetchEvents, initialEvents]);

  // ── ✓ 防抖 PATCH（2 秒内多次点击合并为 1 次请求）──────────────────────────
  // Phase B: 走 outbox。outbox 自带 dedupe（同 entity:op:ref_id 合并 payload），
  // 所以 2 秒防抖逻辑保留作为 UX 节流；真正的网络请求由 outbox.replay 触发。
  const toggleDone = useCallback((event) => {
    // 乐观更新 UI + IDB 缓存
    setEvents(prev => prev.map(e => e.id === event.id ? { ...e, done: !e.done } : e));
    scheduleRepo.patchEvent(event.id, { done: !event.done }).catch(() => {});

    // 取消上一个待发送的请求
    if (debounceTimers.current[event.id]) {
      clearTimeout(debounceTimers.current[event.id]);
    }

    const newDone = !event.done;
    debounceTimers.current[event.id] = setTimeout(async () => {
      try {
        await outbox.enqueue({
          entity: "schedule",
          op: "patch",
          ref_id: event.id,
          request: {
            url: `/api/notion-schedule?id=${encodeURIComponent(event.id)}`,
            method: "PATCH",
            headers,
            body: { done: newDone },
          },
        });
        outbox.replay({ fetcher: fetch }).catch(() => {});
      } catch (err) {
        console.error("[DailyScheduleView] toggle done enqueue error:", err.message);
      }
    }, 2000);
  }, [headers]);

  const deleteEvents = useCallback(async (targetEvents) => {
    const ids = [...new Set(targetEvents.map(event => event.id).filter(Boolean))];
    if (ids.length === 0) return false;
    setEvents(prev => prev.filter(e => !ids.includes(e.id)));
    ids.forEach(id => scheduleRepo.removeEvent?.(id).catch(() => {}));
    try {
      const results = await Promise.all(ids.map(id => fetch(`/api/notion-schedule?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers,
      })));
      if (results.some(res => !res.ok)) {
        console.error("[DailyScheduleView] delete failed:", results.map(res => res.status).join(","));
        fetchEvents();
        return false;
      }
    } catch (err) {
      console.error("[DailyScheduleView] delete error:", err.message);
      fetchEvents();
      return false;
    }
    return true;
  }, [headers, fetchEvents]);

  const fetchEventsForDeleteScope = useCallback(async (event, scope) => {
    const range = recurrenceDeleteFetchRange(event, scope);
    if (!range || !inboxToken) return events;
    try {
      const res = await fetch(`/api/notion-schedule?from=${range.from}&to=${range.to}`, { headers });
      if (!res.ok) return events;
      return await res.json();
    } catch {
      return events;
    }
  }, [events, headers, inboxToken]);

  const deleteEvent = useCallback(async (event, scope = null) => {
    if (!scope && hasRecurrenceDeleteOptions(events, event)) {
      setRecurrenceDeleteTarget(event);
      return false;
    }
    const resolvedScope = scope || DELETE_SCOPES.one;
    if (!scope && typeof window !== "undefined" && !window.confirm(`删除「${event.title}」？此操作无法撤销。`)) return false;
    const sourceEvents = await fetchEventsForDeleteScope(event, resolvedScope);
    return deleteEvents(selectEventsForRecurrenceDelete(sourceEvents, event, resolvedScope));
  }, [deleteEvents, fetchEventsForDeleteScope]);

  // ── 语音改期 ─────────────────────────────────────────────────────────────────
  const rescheduleEvent = useCallback(async (event, transcript) => {
    if (!inboxToken) return;
    try {
      const res = await fetch("/api/reschedule", {
        method: "POST",
        headers,
        body: JSON.stringify({
          transcript,
          currentDate:      event.date,
          currentTimeStart: event.timeStart,
          currentTitle:     event.title,
          today:            targetDate,
        }),
      });
      if (!res.ok) return;
      const parsed = await res.json();

      if (parsed.action === "delete") {
        // 删除：直接从列表移除（乐观），不调 API（暂不支持删除）
        return;
      }

      // 构建更新字段（只传有效字段）
      const patch = {};
      if (parsed.date      && parsed.date      !== event.date)      patch.date      = parsed.date;
      if (parsed.timeStart !== undefined && parsed.timeStart !== event.timeStart) patch.timeStart = parsed.timeStart;
      if (parsed.timeEnd   !== undefined && parsed.timeEnd   !== event.timeEnd)   patch.timeEnd   = parsed.timeEnd;
      if (parsed.title     && parsed.title     !== event.title)      patch.title     = parsed.title;
      if (Object.keys(patch).length === 0) return;

      // 乐观更新 UI + IDB
      setEvents(prev => prev.map(e => e.id === event.id ? { ...e, ...patch } : e));
      scheduleRepo.patchEvent(event.id, patch).catch(() => {});

      // Phase B: 通过 outbox 写回，断网时自动重放
      await outbox.enqueue({
        entity: "schedule",
        op: "patch",
        ref_id: event.id,
        request: {
          url: `/api/notion-schedule?id=${encodeURIComponent(event.id)}`,
          method: "PATCH",
          headers,
          body: patch,
        },
      });
      outbox.replay({ fetcher: fetch }).catch(() => {});
    } catch (err) {
      console.error("[DailyScheduleView] reschedule error:", err.message);
    }
  }, [inboxToken, headers, targetDate]);

  // ── 新增日程 ────────────────────────────────────────────────────────────────
  const addEvent = useCallback(async (fields) => {
    setShowAdd(false);
    if (!inboxToken) return;
    try {
      const eventsToCreate = expandRecurringEvents(fields);
      const results = await Promise.all(eventsToCreate.map(eventFields => fetch("/api/notion-schedule", {
        method: "POST", headers, body: JSON.stringify(eventFields),
      })));
      if (results.some(res => res.ok)) fetchEvents();
    } catch (err) {
      console.error("[DailyScheduleView] add error:", err.message);
    }
  }, [inboxToken, headers, fetchEvents]);

  // ── 编辑日程 (Bug #3, 2026-05-13) ───────────────────────────────────────────
  // Save only diffed fields. Optimistic UI + IDB + outbox replay so offline
  // edits queue and the daily view stays consistent.
  const saveEdit = useCallback(async (id, patch) => {
    setEditTarget(null);
    if (Object.keys(patch).length === 0) return;
    setEvents(prev => prev.map(e => e.id === id ? { ...e, ...patch } : e));
    scheduleRepo.patchEvent(id, patch).catch(() => {});
    try {
      await outbox.enqueue({
        entity: "schedule",
        op: "patch",
        ref_id: id,
        request: {
          url: `/api/notion-schedule?id=${encodeURIComponent(id)}`,
          method: "PATCH",
          headers,
          body: patch,
        },
      });
      outbox.replay({ fetcher: fetch }).catch(() => {});
    } catch (err) {
      console.error("[DailyScheduleView] edit enqueue error:", err.message);
    }
  }, [headers]);

  if (loading) {
    return <div style={{ padding: "20px 0", textAlign: "center", color: "rgba(232,230,225,.3)", fontSize: 12 }}>加载日程…</div>;
  }

  return (
    <div>
      {events.length === 0 ? (
        <div style={{ padding: compact ? "8px 0" : "20px 0", textAlign: "center", color: "rgba(232,230,225,.25)", fontSize: 12 }}>
          暂无日程
        </div>
      ) : (
        events.map(ev => (
          <EventBlock
            key={ev.id}
            event={ev}
            onToggleDone={toggleDone}
            onReschedule={rescheduleEvent}
            onEdit={setEditTarget}
            onMenuOpen={() => setMenuOpenId(prev => prev === ev.id ? null : ev.id)}
            menuOpen={menuOpenId === ev.id}
            menuTriggerRef={(el) => { if (el) menuTriggerRefs.current[ev.id] = el; else delete menuTriggerRefs.current[ev.id]; }}
          />
        ))
      )}

      {/* 添加按钮 */}
      {!compact && (
        <button
          onClick={() => setShowAdd(true)}
          style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 12px", marginTop: 4, background: "rgba(255,255,255,.03)", border: "1px dashed rgba(255,255,255,.1)", borderRadius: 8, color: "rgba(232,230,225,.4)", fontSize: 12, cursor: "pointer", width: "100%" }}>
          <I.Plus /> 添加日程
        </button>
      )}

      {showAdd && <AddSchModal onSave={addEvent} onClose={() => setShowAdd(false)} />}
      {editTarget && (
        <EditSchModal
          event={editTarget}
          onSave={saveEdit}
          onClose={() => setEditTarget(null)}
          onToggleDone={(ev) => {
            toggleDone(ev);
            setEditTarget(null);
          }}
          onDelete={async (ev) => {
            const deleted = await deleteEvent(ev);
            if (deleted) setEditTarget(null);
          }}
        />
      )}
      {recurrenceDeleteTarget && (
        <RecurrenceDeleteModal
          event={recurrenceDeleteTarget}
          onClose={() => setRecurrenceDeleteTarget(null)}
          onSelect={async scope => {
            const event = recurrenceDeleteTarget;
            setRecurrenceDeleteTarget(null);
            const deleted = await deleteEvent(event, scope);
            if (deleted) setEditTarget(null);
          }}
        />
      )}
      {/* 2026-05-13 overflow menu (design doc 19_SCHEDULE_EVENT_MENU.md) */}
      {(() => {
        const ev = menuOpenId ? events.find(e => e.id === menuOpenId) : null;
        if (!ev) return null;
        return (
          <EventActionMenu
            open
            anchorRef={{ current: menuTriggerRefs.current[ev.id] }}
            onClose={() => setMenuOpenId(null)}
            onMarkDone={() => toggleDone(ev)}
            onAddGoal={() => setAddGoalEvent(ev)}
            onEdit={() => setEditTarget(ev)}
            onDelete={() => deleteEvent(ev)}
            eventDone={ev.done}
          />
        );
      })()}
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
