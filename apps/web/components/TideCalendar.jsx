'use client';
// TideCalendar.jsx — osbornpa.com Alpha 0.9 主应用入口
// 变更：
//   - 移除 GCal 依赖（gcal state / DEF_GCAL / SK.GCAL / Settings GCal 字段）
//   - 新增时段判断（morning 6-12 / evening 20+ / default 4-tab）
//   - MorningView / EveningView 进入对应仪式界面
//   - ScheduleView → DailyScheduleView（Notion 后端）

import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { SK, ld, sv, todayStr, todayLabel, I, S, COLS, TIMEZONES, setTZ, getTZ } from "./lib";
import { DEFAULT_TIMEZONE, localHHMM } from "../lib/i18n/timezone.js";
import GoalBoard from "./GoalBoard";
import WeekScheduleView from "./WeekScheduleView";
import WeekGridView from "./WeekGridView";
import MonthCalendarView from "./MonthCalendarView";
import TaskPanel from "./TaskPanel";
import ProjectPriorityMatrix from "./ProjectPriorityMatrix";
import GoalPriorityMatrix from "./GoalPriorityMatrix";
import HumanerDiary from "./HumanerDiary";
import ErrorBoundary from "./ErrorBoundary";
import MorningView from "./MorningView";
import EveningView from "./EveningView";
import AppHeaderNav from "./AppHeaderNav";
import { upsertGoalDueDateNote } from "./goal-metadata";
import { applyGoalPatch } from "./goal-patch-state";
import { buildGoalCreatePayload } from "./goal-create";
import goalRepo from "../lib/local/repos/goal";
import outbox from "../lib/local/outbox";
import { getScopeUserId, onScopeChange, scopedGetItem, scopedSetItem, storageKey } from "../lib/local/scope";
import { ensureScope } from "../lib/local/session-scope";

// --- 演示数据 ---
const DEMO_G = [
  { id: "g1", text: "今天要完成的最重要一件事", column: "today",    done: false, status: "todo", color: null, createdAt: todayStr(), doneAt: null },
  { id: "g2", text: "读书/学习 30 分钟",         column: "tomorrow", done: false, status: "todo", color: null, createdAt: todayStr(), doneAt: null },
  { id: "g3", text: "本周工作计划",               column: "this_week",done: false, status: "in_progress", color: "#5dafb8", createdAt: todayStr(), doneAt: null },
  { id: "g4", text: "长期健康目标",               column: "lifetime", done: false, status: "todo", color: "#d4a96a", createdAt: todayStr(), doneAt: null },
];

// --- 时段判断 ---
function getTimeMode(tz) {
  const hour = Number(localHHMM(tz || DEFAULT_TIMEZONE).split(":")[0]);
  if (hour >= 6 && hour < 12) return "morning";
  if (hour >= 20) return "evening";
  return "default";
}

// --- 面板组件 ---
function SearchPanel({ goals, archived, onRestore, onClose }) {
  const [q, setQ] = useState("");
  const kw = q.toLowerCase().trim();
  const all = [...goals.map(g => ({ ...g, src: "active" })), ...archived.map(g => ({ ...g, src: "archived" }))];
  const res = kw ? all.filter(g => g.text.toLowerCase().includes(kw)) : [];
  return (
    <div style={S.panel}>
      <div style={S.panelHead}><h3 style={S.panelTitle}><I.Search /> 搜索</h3><button style={S.xBtn} onClick={onClose}><I.X /></button></div>
      <input style={S.inp} placeholder="搜索所有目标（含已归档）…" value={q} onChange={e => setQ(e.target.value)} autoFocus />
      <div style={{ marginTop: 8, maxHeight: 200, overflowY: "auto" }}>
        {kw && res.length === 0 && <p style={{ fontSize: 11, color: "rgba(232,230,225,.3)", margin: "12px 0" }}>无结果</p>}
        {res.map(g => (
          <div key={g.id} style={{ display: "flex", gap: 8, padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,.03)", alignItems: "center", opacity: g.src === "archived" ? .6 : 1 }}>
            <div style={{ flex: 1 }}>
              <p style={{ margin: 0, fontSize: 12, color: "#e8e6e1" }}>{g.text}</p>
              <span style={{ fontSize: 10, color: "rgba(232,230,225,.3)" }}>{g.src === "archived" ? "📦 已归档" : COLS.find(c => c.id === g.column)?.label}</span>
            </div>
            {g.src === "archived" && <button style={{ padding: "3px 8px", background: "rgba(93,175,184,.12)", border: "1px solid rgba(93,175,184,.2)", borderRadius: 5, color: "#5dafb8", fontSize: 10, cursor: "pointer" }} onClick={() => onRestore(g.id)}>恢复</button>}
          </div>
        ))}
      </div>
    </div>
  );
}

// 2026-05-16 — SummaryPanel deleted. 每日摘要 is now a standalone page
// at /summary (design doc 26). The accordion-style panel was wrong UX
// (pushed page content down, same problem we fixed for Settings in PR
// #10), and listing individual goal titles inside it conflated summary
// with project management. The header gear-icon now navigates to the
// dedicated route instead of toggling local state.

// Four iCalendar subscription feeds — design doc §4 / §3.2.
// `key` matches the API's `?category=…` query param (omit for "all").
// `chip` is the suggested chip color shown in the Settings panel; it is
// only a visual nudge — actual color enforcement happens in the user's
// external calendar app via COLOR / X-APPLE-CALENDAR-COLOR hints.
const CALENDAR_FEEDS = [
  { key: "all",    label: "全部 (合并)", chip: "#5dafb8", suggested: "teal · 默认" },
  { key: "work",   label: "工作 Work",   chip: "#F4A03F", suggested: "orange · 橙色" },
  { key: "family", label: "家庭 Family", chip: "#34A853", suggested: "green · 绿色" },
  { key: "event",  label: "事件 Event",  chip: "#F4C430", suggested: "yellow · 黄色" },
];

// 2026-07-14 — subscription URLs come from the session-gated
// /api/calendar-feed-urls endpoint (dedicated revocable feed credential).
// No credential lives in the browser bundle anymore.

// 2026-05-14 — Settings UI shifted from "accordion that pushes content
// down" to "dropdown menu anchored to the gear button", to align with
// the same React-Portal pattern already used by GoalBoard's CardMenuPortal
// and schedule/EventActionMenu. Design rationale: 22_SETTINGS_DROPDOWN_MENU.md.
function SettingsDropdown({ tz, onTzChange, onClose, anchorRef }) {
  const [feedUrls, setFeedUrls] = useState(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/calendar-feed-urls")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (alive) setFeedUrls(j?.feeds || null); })
      .catch(() => { if (alive) setFeedUrls(null); });
    return () => { alive = false; };
  }, []);
  const [tzVal, setTzVal] = useState(tz);
  const [copiedKey, setCopiedKey] = useState(null);
  const [coords, setCoords] = useState(null);
  const dropdownRef = useRef(null);
  const origin = typeof window !== "undefined" ? window.location.origin : "https://osbornpa.com";

  // Anchor math — mirrors CardMenuPortal §3.2 of the design doc. Right-aligned
  // to the gear button, flipped upward if the menu would overflow the viewport.
  useLayoutEffect(() => {
    if (!anchorRef?.current) return;
    const r = anchorRef.current.getBoundingClientRect();
    const MENU_W = 360;
    const MENU_MAX_H = Math.min(window.innerHeight * 0.7, 540);
    const BUFFER = 6;
    const fitsBelow = r.bottom + MENU_MAX_H + BUFFER < window.innerHeight;
    setCoords({
      top: fitsBelow ? r.bottom + BUFFER : Math.max(8, r.top - MENU_MAX_H - BUFFER),
      right: Math.max(8, window.innerWidth - r.right),
      width: MENU_W,
      maxH: MENU_MAX_H,
    });
  }, [anchorRef]);

  // Close triggers — §3.3. Outside-click in capture phase so the listener
  // sees the event before stopPropagation in nested children. Scroll +
  // resize also close (avoids the floating menu drifting away from the
  // anchor button mid-interaction).
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const handlePointer = (e) => {
      const panel = dropdownRef.current;
      const trigger = anchorRef?.current;
      if (!panel) return;
      // If the click is on either the trigger button (toggle) or inside
      // the dropdown body, leave it alone; otherwise close.
      if (panel.contains(e.target)) return;
      if (trigger && trigger.contains(e.target)) return;
      onClose && onClose();
    };
    const handleKey = (e) => {
      if (e.key === "Escape") onClose && onClose();
    };
    const handleEnv = () => onClose && onClose();
    document.addEventListener("mousedown", handlePointer, true);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("scroll", handleEnv, { capture: true, passive: true });
    window.addEventListener("resize", handleEnv, { passive: true });
    return () => {
      document.removeEventListener("mousedown", handlePointer, true);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("scroll", handleEnv, { capture: true });
      window.removeEventListener("resize", handleEnv);
    };
  }, [onClose, anchorRef]);

  const copy = async (key, url) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        setCopiedKey(key);
        setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 2000);
      }
    } catch {
      /* clipboard write blocked — silently no-op */
    }
  };

  if (!coords || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={dropdownRef}
      role="menu"
      data-settings-dropdown
      style={{
        position: "fixed",
        top: coords.top,
        right: coords.right,
        width: coords.width,
        maxHeight: coords.maxH,
        overflowY: "auto",
        background: "var(--bg-2)",
        border: "1px solid var(--border-glow)",
        borderRadius: "var(--radius-lg)",
        padding: "12px 14px",
        zIndex: 9999,
        boxShadow: "0 8px 24px rgba(0,0,0,.5), 0 0 1px rgba(78,205,196,.15)",
      }}
    >
      <div style={S.panelHead}><h3 style={S.panelTitle}><I.Gear /> 设置</h3><button style={S.xBtn} onClick={onClose}><I.X /></button></div>
      <div style={{ marginBottom: 14, padding: "10px", background: "rgba(255,255,255,.02)", border: "1px solid rgba(255,255,255,.04)", borderRadius: 7 }}>
        <label style={{ ...S.lbl, marginBottom: 6, fontSize: 11, color: "rgba(232,230,225,.6)" }}>🌐 时区</label>
        <select style={{ ...S.inp, cursor: "pointer" }} value={tzVal} onChange={e => setTzVal(e.target.value)}>
          {TIMEZONES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </div>
      {/* iCal 订阅说明 — 2026-05-14 重做为 4 链接列表（design doc 21） */}
      <div style={{ padding: "10px 10px 8px", background: "rgba(93,175,184,.06)", border: "1px solid rgba(93,175,184,.12)", borderRadius: 7, marginBottom: 10 }}>
        <p style={{ margin: "0 0 4px", fontSize: 11, fontWeight: 600, color: "rgba(93,175,184,.7)" }}>📅 日历订阅</p>
        <p style={{ margin: "0 0 8px", fontSize: 10, color: "rgba(232,230,225,.4)", lineHeight: 1.5 }}>
          GCal / Apple Calendar / 钉钉 / 飞书 都可订阅。建议给每条链接配建议色，方便外部日历一眼区分。
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {CALENDAR_FEEDS.map((feed) => {
            const url = feedUrls?.[feed.key] || "登录后自动获取订阅链接…";
            const isCopied = copiedKey === feed.key;
            return (
              <div
                key={feed.key}
                data-calendar-feed={feed.key}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 3,
                  padding: "6px 8px",
                  background: "rgba(13,20,32,.45)",
                  border: "1px solid rgba(255,255,255,.04)",
                  borderRadius: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: feed.chip, flexShrink: 0, boxShadow: `0 0 4px ${feed.chip}66` }} />
                    <span style={{ fontSize: 11, fontWeight: 600, color: "rgba(232,230,225,.75)" }}>{feed.label}</span>
                    <span style={{ fontSize: 9.5, color: "rgba(232,230,225,.35)", fontFamily: "var(--font-mono)" }}>{feed.suggested}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => copy(feed.key, url)}
                    disabled={!feedUrls}
                    title={feedUrls ? "复制订阅 URL" : "订阅链接加载中（需登录且已配置日历凭据）"}
                    style={{
                      flexShrink: 0,
                      padding: "2px 8px",
                      fontSize: 10,
                      fontWeight: 600,
                      borderRadius: 4,
                      border: `1px solid ${isCopied ? feed.chip : "rgba(255,255,255,.08)"}`,
                      background: isCopied ? `${feed.chip}22` : "transparent",
                      color: isCopied ? feed.chip : (feedUrls ? "rgba(232,230,225,.55)" : "rgba(232,230,225,.25)"),
                      cursor: feedUrls ? "pointer" : "not-allowed",
                      transition: "all .15s",
                    }}
                  >
                    {isCopied ? "已复制" : "复制"}
                  </button>
                </div>
                <code style={{ fontSize: 9.5, color: feed.chip, wordBreak: "break-all", lineHeight: 1.4, fontFamily: "var(--font-mono)" }}>
                  {url}
                </code>
              </div>
            );
          })}
        </div>
      </div>
      {/* 设置中心 — 2026-10-18 (settings hub design §2): account / channels / clipper / knowledge entries live on /settings */}
      <a
        href="/settings"
        aria-label="账号设置"
        style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: "9px 11px", marginBottom: 10,
          background: "rgba(255,255,255,.02)", border: "1px solid rgba(255,255,255,.06)",
          borderRadius: 7, textDecoration: "none", color: "rgba(232,230,225,.75)", fontSize: 12,
        }}
      >
        <span>👤 设置（账号 / 渠道 / 剪藏）</span>
        <span style={{ color: "rgba(232,230,225,.35)" }}>›</span>
      </a>
      <button style={S.saveBtn} onClick={() => { onTzChange(tzVal); onClose(); }}>保存</button>
    </div>,
    document.body,
  );
}

// --- Goals 本地缓存（云端 Supabase 为权威数据源） ---
// 按已验证的会话用户隔离：实际键为 `humaner_notion_goals_cache:<uid>`（设计 §3.7 / I10）。
// 没有会话用户时不读、不写——首屏绝不渲染别的账号的缓存。
const CACHE_KEY = "humaner_notion_goals_cache";
const CACHE_TTL = 5 * 60 * 1000;
const GOALS_API = "/api/life/goals";

function readCache() {
  try {
    const raw = scopedGetItem(CACHE_KEY);
    if (!raw) return null;
    const { data, ts } = JSON.parse(raw);
    if (Date.now() - ts > CACHE_TTL) return null;
    return data;
  } catch { return null; }
}

function writeCache(data) {
  scopedSetItem(CACHE_KEY, JSON.stringify({ data, ts: Date.now() }));
}

function splitGoals(all) {
  return {
    active:   all.filter(g => !g.archived),
    archived: all.filter(g => g.archived),
  };
}

// --- 主应用 ---

// 2026-05-28 — shell views are first-class peers in the title navigator.
// Keep the legacy `gantt` URL value as an alias for the goal priority
// surface so old bookmarks and links keep landing on a useful page.
const SHELL_VIEW_VALUES = new Set(["schedule", "workspace", "board", "priority", "matrix", "diary", "gantt"]);
const MODULE_NAV_ITEMS = [
  { k: "schedule", href: "/calendar", icon: <I.Cal />,     label: "日程" },
  { k: "workspace", href: "/workspace", icon: <I.Wave />,  label: "工作台" },
  { k: "board", href: "/goal", icon: <I.Board />,          label: "目标" },
  { k: "priority", href: "/workspace?view=priority", icon: <I.Diamond />, label: "轻重缓急" },
  { k: "matrix", href: "/workspace?view=matrix", icon: <I.Gantt />, label: "要事矩阵" },
];
function resolveShellView(v) {
  if (v === "gantt") return "priority";
  return SHELL_VIEW_VALUES.has(v) ? v : "workspace";
}

export default function TideCalendar({ surface = "shell", queryView }) {
  const isGoalSurface = surface === "goal";
  const isCalendarSurface = surface === "calendar";
  const isMorningSurface = surface === "morning";
  const isShellSurface = !isGoalSurface && !isCalendarSurface && !isMorningSurface;
  const initMode = getTimeMode(DEFAULT_TIMEZONE);
  // On the shell, prefer ?view=<x> from the URL. Sub-surfaces ignore the
  // query param so their own initial view stays authoritative.
  const view = isGoalSurface
    ? "board"
    : isCalendarSurface
      ? "schedule"
      : isMorningSurface
        ? "_morning"
        : resolveShellView(queryView);
  const [goals, setGoals] = useState([]);
  const [archived, setArchived] = useState([]);
  const goalCollectionsRef = useRef({ active: [], archived: [] });
  const [showSettings, setShowSettings] = useState(false);
  // Anchor for the SettingsDropdown portal (2026-05-14, design doc 22).
  const gearRef = useRef(null);
  const [showSearch, setShowSearch] = useState(false);
  // 2026-05-16 — showSummary state removed; 每日摘要 is now a standalone page at /summary.
  const [loaded, setLoaded] = useState(false);
  const [animIn, setAnimIn] = useState(false);
  const [tz, setTzState] = useState(DEFAULT_TIMEZONE);
  const [, setTimeMode] = useState(initMode); // morning / evening / default
  const [notionToast, setNotionToast] = useState(null);
  const [scheduleView, setScheduleView] = useState("grid"); // "strip" | "grid" — default to weekly grid
  const [calendarRange, setCalendarRange] = useState("week");
  const [calendarAnchorDate, setCalendarAnchorDate] = useState(todayStr());

  // 2026-07-14 token split — /api/notion-* and /api/life/* authenticate via
  // the Supabase session cookie (this page only renders behind the auth
  // middleware). The legacy inbox-token gate is permanently satisfied and no
  // credential is attached to requests anymore.
  const inboxToken = true;
  const notionHeaders = useMemo(() => ({ "Content-Type": "application/json" }), []);

  useLayoutEffect(() => {
    goalCollectionsRef.current = { active: goals, archived };
  }, [goals, archived]);

  // ── 云端目标全量拉取 ─────────────────────────────────────────────────────
  // 拉取成功时同时写两份缓存：
  //   1. localStorage（同步快路径，下次首屏可立即渲染）
  //   2. goalRepo IDB（离线/弱网持久层，跨浏览器会话）
  const fetchNotionGoals = useCallback(async (silent = false) => {
    if (!inboxToken) return null;
    // The response belongs to the account that made the request: if the browser
    // switched accounts meanwhile, neither cache nor UI may receive it (I10).
    const requester = getScopeUserId();
    try {
      const res = await fetch(GOALS_API, { headers: notionHeaders });
      if (getScopeUserId() !== requester) return null;
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (!silent) setNotionToast({ type: "error", msg: err.message || "目标加载失败" });
        return null;
      }
      const all = await res.json();
      if (getScopeUserId() !== requester) return null;
      writeCache(all);
      goalRepo.replaceGoals(all || [], { userId: requester }).catch(() => {});
      return splitGoals(all);
    } catch {
      if (!silent) setNotionToast({ type: "error", msg: "云端连接失败，显示本地缓存" });
      return null;
    }
  }, [inboxToken, notionHeaders]);

  // ── PATCH 单个目标 ────────────────────────────────────────────────────────
  // Phase B: 走 outbox 队列。乐观更新 IDB，立即入队，由 outbox 负责 fetch；
  // 失败/离线时保留在队列里，下次 OutboxReplay 触发自动重放。
  const patchGoal = useCallback(async (id, fields) => {
    if (!inboxToken) return;
    const currentGoal = [
      ...goalCollectionsRef.current.active,
      ...goalCollectionsRef.current.archived,
    ].find(goal => goal.id === id);
    const requestFields = fields.column !== undefined
      ? { ...fields, ifUnmodifiedSince: currentGoal?.updatedAt || currentGoal?.updated_at || null }
      : fields;
    const next = applyGoalPatch(
      goalCollectionsRef.current.active,
      goalCollectionsRef.current.archived,
      id,
      fields,
    );
    goalCollectionsRef.current = next;
    setGoals(next.active);
    setArchived(next.archived);
    writeCache([...next.active, ...next.archived]);
    goalRepo.patchGoalCache(id, fields).catch(() => {});
    try {
      await outbox.enqueue({
        entity: "goals",
        op: "patch",
        ref_id: id,
        request: {
          url: `${GOALS_API}?id=${encodeURIComponent(id)}`,
          method: "PATCH",
          headers: notionHeaders,
          body: requestFields,
        },
      });
      await outbox.replay({ fetcher: fetch });
    } catch (err) {
      console.error("[TideCalendar] patchGoal enqueue error:", err.message);
    }
  }, [inboxToken, notionHeaders]);

  // ── 初始加载：stale-while-revalidate ─────────────────────────────────────
  // 目标状态属于当前会话用户（§3.7 / I10）：先确定会话用户再读缓存；账号在别的标签页切换或退出时，
  // 立即清空内存中的目标，再只为新账号重新加载。每次加载带 generation，过期结果一律丢弃。
  const goalLoadGeneration = useRef(0);
  const loadGoalsForScope = useCallback(async () => {
    const generation = ++goalLoadGeneration.current;
    const current = () => generation === goalLoadGeneration.current;
    const uid = getScopeUserId();
    if (!uid) { setLoaded(true); setTimeout(() => { if (current()) setAnimIn(true); }, 30); return; }
    // localStorage 同步快路径
    const cached = readCache();
    if (cached) {
      if (!current()) return;
      const { active, archived: arch } = splitGoals(cached);
      goalCollectionsRef.current = { active, archived: arch };
      setGoals(active);
      setArchived(arch);
      setLoaded(true);
      setTimeout(() => { if (current()) setAnimIn(true); }, 30);
    } else {
      // localStorage 没缓存（新浏览器/清过缓存）→ 试 IDB；都没有再用 DEMO
      const idb = await goalRepo.getCachedGoals();
      if (!current()) return;
      if (idb && idb.length > 0) {
        const { active, archived: arch } = splitGoals(idb);
        goalCollectionsRef.current = { active, archived: arch };
        setGoals(active);
        setArchived(arch);
      } else {
        setGoals(DEMO_G);
      }
      setLoaded(true);
      setTimeout(() => { if (current()) setAnimIn(true); }, 30);
    }

    // 后台拉取云端，静默更新（响应已绑定发起请求的账号）
    const result = await fetchNotionGoals(!!cached);
    if (result && current()) { setGoals(result.active); setArchived(result.archived); }
  }, [fetchNotionGoals]);

  useEffect(() => {
    let disposed = false;
    (async () => {
      const savedTz = await ld(SK.TZ, DEFAULT_TIMEZONE);
      setTZ(savedTz);
      setTzState(savedTz);
      setTimeMode(getTimeMode(savedTz));

      // 先确定会话用户（无会话则不读任何本地缓存）
      await ensureScope();
      if (!disposed) await loadGoalsForScope();
    })();
    // 账号切换 / 退出（本标签页或别的标签页）：先清空，再为新账号加载
    const unsubscribe = onScopeChange(() => {
      if (disposed) return;
      goalLoadGeneration.current += 1;
      goalCollectionsRef.current = { active: [], archived: [] };
      setGoals([]);
      setArchived([]);
      loadGoalsForScope();
    });
    // Unmount invalidates any in-flight load, including its deferred animation timer, so nothing
    // sets state after the component (or a test's window) is gone.
    return () => { disposed = true; goalLoadGeneration.current += 1; unsubscribe(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!inboxToken || typeof window === "undefined") return undefined;
    let disposed = false;
    let refreshTimer = null;
    const applyResult = (result) => {
      if (!result || disposed) return;
      setGoals(result.active);
      setArchived(result.archived);
    };
    const applyFreshCache = () => {
      const cached = readCache();
      if (!cached || disposed) return;
      const { active, archived: arch } = splitGoals(cached);
      setGoals(active);
      setArchived(arch);
    };
    const refreshFromCloud = async () => {
      refreshTimer = null;
      applyResult(await fetchNotionGoals(true));
    };
    const scheduleRefresh = () => {
      if (refreshTimer != null) return;
      refreshTimer = window.setTimeout(refreshFromCloud, 250);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") scheduleRefresh();
    };
    const onStorage = (event) => {
      // Only this account's cache key; other accounts' writes are ignored.
      const uid = getScopeUserId();
      if (!uid || event.key !== storageKey(CACHE_KEY, uid)) return;
      applyFreshCache();
      scheduleRefresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", scheduleRefresh);
    window.addEventListener("storage", onStorage);
    return () => {
      disposed = true;
      if (refreshTimer != null) window.clearTimeout(refreshTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", scheduleRefresh);
      window.removeEventListener("storage", onStorage);
    };
  }, [fetchNotionGoals, inboxToken]);

  const handleTzChange = useCallback((newTz) => {
    setTZ(newTz);
    setTzState(newTz);
    sv(SK.TZ, newTz);
    setTimeMode(getTimeMode(newTz));
  }, []);

  // ── Goal 操作 ──────────────────────────────────────────────────────────────
  const moveGoal = useCallback((id, to) => patchGoal(id, { column: to }), [patchGoal]);
  const toggleGoal = useCallback((id) => {
    const g = goals.find(x => x.id === id) || archived.find(x => x.id === id);
    if (!g) return;
    patchGoal(id, { done: !g.done });
  }, [goals, archived, patchGoal]);
  const deleteGoal = useCallback((id) => patchGoal(id, { archived: true, archivedAt: todayStr() }), [patchGoal]);
  const recordGoalReview = useCallback(async (goal, lifecycleAction) => {
    if (!goal) return;
    try {
      await fetch("/api/life/commands", {
        method: "POST",
        headers: notionHeaders,
        body: JSON.stringify({
          version: 1,
          source: "web",
          action: "review",
          resource: "goal",
          data: {
            period: "day",
            periodStart: todayStr(),
            content: { lifecycleAction, goalId: goal.id, goalTitle: goal.text },
          },
          query: {},
        }),
      });
    } catch { /* review recording must not block the primary goal action */ }
  }, [notionHeaders]);
  const archiveGoal = useCallback(async (id) => {
    const goal = goalCollectionsRef.current.active.find((item) => item.id === id);
    await patchGoal(id, { archived: true, archivedAt: todayStr() });

    if (inboxToken) {
      try {
        await fetch(`/api/life/links?goal_id=${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: notionHeaders,
        });
      } catch (err) {
        console.error("[TideCalendar] remove linked events error:", err.message);
      }
    }

    await recordGoalReview(goal, goal?.done ? "achieved" : "archived");
    window.dispatchEvent(new CustomEvent("osborn:goal-achieved", { detail: { goalId: id } }));
  }, [patchGoal, inboxToken, notionHeaders, recordGoalReview]);
  const achieveAndArchiveGoal = useCallback(async (id) => {
    await patchGoal(id, { done: true, doneAt: todayStr() });
    await archiveGoal(id);
  }, [patchGoal, archiveGoal]);
  const restoreGoal = useCallback(async (id) => {
    const goal = goalCollectionsRef.current.archived.find((item) => item.id === id);
    await patchGoal(id, { archived: false, archivedAt: null });
    await recordGoalReview(goal, "restored");
  }, [patchGoal, recordGoalReview]);
  const addGoal = useCallback(async (text, colOrOptions) => {
    if (!inboxToken) {
      setNotionToast({ type: "error", msg: "目标创建失败：未连接 Inbox Token" });
      setTimeout(() => setNotionToast(null), 3000);
      return null;
    }
    try {
      const payload = buildGoalCreatePayload(text, colOrOptions);
      const res = await fetch(GOALS_API, { method: "POST", headers: notionHeaders, body: JSON.stringify(payload) });
      const created = await res.json().catch(() => null);
      if (!res.ok) {
        const message = created?.message || "目标创建失败";
        setNotionToast({ type: "error", msg: message });
        setTimeout(() => setNotionToast(null), 3000);
        return null;
      }
      let result = await fetchNotionGoals(true);
      let repairedCreated = null;
      const persisted = (result
        ? [...result.active, ...result.archived].find((goal) => goal.id === created?.id)
        : null) || created;
      if (created?.id && persisted?.column !== payload.column) {
        const repairPrecondition = persisted?.updatedAt || created?.updatedAt || null;
        const repairRes = await fetch(`${GOALS_API}?id=${encodeURIComponent(created.id)}`, {
          method: "PATCH",
          headers: notionHeaders,
          body: JSON.stringify({ column: payload.column, ifUnmodifiedSince: repairPrecondition }),
        });
        const repaired = await repairRes.json().catch(() => null);
        if (!repairRes.ok) {
          setNotionToast({ type: "error", msg: "目标已创建，但目标列校验失败" });
          setTimeout(() => setNotionToast(null), 3000);
          return null;
        }
        repairedCreated = repaired || { ...created, column: payload.column };
        result = await fetchNotionGoals(true);
      }
      if (result) { setGoals(result.active); setArchived(result.archived); }
      else if (repairedCreated) { setGoals(prev => [repairedCreated, ...prev.filter(goal => goal.id !== repairedCreated.id)]); }
      else if (created) { setGoals(prev => [created, ...prev.filter(goal => goal.id !== created.id)]); }
      const columnLabel = COLS.find((column) => column.id === payload.column)?.label || payload.column;
      setNotionToast({ type: "ok", msg: `已添加到${columnLabel}` });
      setTimeout(() => setNotionToast(null), 2200);
      if (repairedCreated) return repairedCreated;
      return created;
    } catch (err) {
      console.error("[TideCalendar] addGoal error:", err.message);
      setNotionToast({ type: "error", msg: "目标创建失败" });
      setTimeout(() => setNotionToast(null), 3000);
      return null;
    }
  }, [inboxToken, notionHeaders, fetchNotionGoals]);
  const copyGoalColumn = useCallback(async (columnId) => {
    if (!inboxToken) return;
    const source = goals.filter(g => (g.column || "inbox") === columnId && !g.archived);
    if (source.length === 0) {
      setNotionToast({ type: "ok", msg: "当前看板没有可复制的卡片" });
      setTimeout(() => setNotionToast(null), 2200);
      return;
    }
    try {
      for (const goal of source) {
        await fetch(GOALS_API, {
          method: "POST",
          headers: notionHeaders,
          body: JSON.stringify({
            text: `${goal.text}（副本）`,
            column: columnId,
            source: "column-copy",
            note: goal.note || "",
            status: goal.status || "todo",
          }),
        });
      }
      const result = await fetchNotionGoals(true);
      if (result) { setGoals(result.active); setArchived(result.archived); }
      setNotionToast({ type: "ok", msg: `已复制 ${source.length} 张卡片` });
      setTimeout(() => setNotionToast(null), 2200);
    } catch (err) {
      console.error("[TideCalendar] copyGoalColumn error:", err.message);
      setNotionToast({ type: "error", msg: "复制看板失败" });
      setTimeout(() => setNotionToast(null), 3000);
    }
  }, [goals, inboxToken, notionHeaders, fetchNotionGoals]);
  const moveGoalColumn = useCallback(async (fromColumnId, toColumnId) => {
    if (!fromColumnId || !toColumnId || fromColumnId === toColumnId) return;
    const affected = goals.filter(g => (g.column || "inbox") === fromColumnId && !g.archived);
    if (affected.length === 0) {
      setNotionToast({ type: "ok", msg: "当前看板没有可移动的卡片" });
      setTimeout(() => setNotionToast(null), 2200);
      return;
    }
    setGoals(prev => prev.map(g => (g.column || "inbox") === fromColumnId ? { ...g, column: toColumnId } : g));
    if (!inboxToken) return;
    try {
      for (const goal of affected) {
        await fetch(`${GOALS_API}?id=${encodeURIComponent(goal.id)}`, {
          method: "PATCH",
          headers: notionHeaders,
          body: JSON.stringify({ column: toColumnId, ifUnmodifiedSince: goal.updatedAt || goal.updated_at || null }),
        });
      }
      const result = await fetchNotionGoals(true);
      if (result) { setGoals(result.active); setArchived(result.archived); }
      const target = COLS.find(col => col.id === toColumnId)?.label || "目标看板";
      setNotionToast({ type: "ok", msg: `已移动 ${affected.length} 张卡片到${target}` });
      setTimeout(() => setNotionToast(null), 2600);
    } catch (err) {
      console.error("[TideCalendar] moveGoalColumn error:", err.message);
      setNotionToast({ type: "error", msg: "移动看板失败，请刷新后重试" });
      setTimeout(() => setNotionToast(null), 3000);
    }
  }, [goals, inboxToken, notionHeaders, fetchNotionGoals]);
  const deleteGoalColumn = useCallback(async (columnId) => {
    const affected = goals.filter(g => (g.column || "inbox") === columnId && !g.archived);
    if (affected.length > 0) {
      setGoals(prev => prev.map(g => (g.column || "inbox") === columnId ? { ...g, column: "inbox" } : g));
    }
    if (!inboxToken) return;
    try {
      for (const goal of affected) {
        await fetch(`${GOALS_API}?id=${encodeURIComponent(goal.id)}`, {
          method: "PATCH",
          headers: notionHeaders,
          body: JSON.stringify({ column: "inbox", ifUnmodifiedSince: goal.updatedAt || goal.updated_at || null }),
        });
      }
      const result = await fetchNotionGoals(true);
      if (result) { setGoals(result.active); setArchived(result.archived); }
      setNotionToast({ type: "ok", msg: affected.length > 0 ? `已删除看板，${affected.length} 张卡片迁移到 Inbox` : "已删除空看板" });
      setTimeout(() => setNotionToast(null), 2600);
    } catch (err) {
      console.error("[TideCalendar] deleteGoalColumn error:", err.message);
      setNotionToast({ type: "error", msg: "删除看板失败，已保留本地视图" });
      setTimeout(() => setNotionToast(null), 3000);
    }
  }, [goals, inboxToken, notionHeaders, fetchNotionGoals]);
  const setGoalStatus = useCallback((id, status) => patchGoal(id, { status }), [patchGoal]);

  useEffect(() => {
    const setGoalDueDate = (goalId, dueDate, { persist = true } = {}) => {
      if (!goalId || !dueDate) return;
      const goal = goals.find(g => g.id === goalId);
      const nextNote = upsertGoalDueDateNote(goal?.note || "", dueDate);

      setGoals(prev => prev.map(g => g.id === goalId
        ? { ...g, dueDate, note: nextNote }
        : g
      ));

      if (persist) patchGoal(goalId, { note: nextNote });
    };

    const handleGoalScheduled = (event) => {
      const { goalId, dueDate } = event?.detail || {};
      setGoalDueDate(goalId, dueDate, { persist: true });
    };

    const handleGoalDueDatesLoaded = (event) => {
      const dueDates = event?.detail?.dueDates || {};
      setGoals(prev => prev.map(g => dueDates[g.id]
        ? { ...g, dueDate: dueDates[g.id] }
        : g
      ));
    };

    window.addEventListener("osborn:goal-scheduled", handleGoalScheduled);
    window.addEventListener("osborn:goal-due-dates-loaded", handleGoalDueDatesLoaded);
    return () => {
      window.removeEventListener("osborn:goal-scheduled", handleGoalScheduled);
      window.removeEventListener("osborn:goal-due-dates-loaded", handleGoalDueDatesLoaded);
    };
  }, [goals, patchGoal]);

  // ── 目标→日程：创建日程 + 归档原目标 + 可选新增目的目标 ───────────────────
  const goalToSchedule = useCallback(async (goal, opts) => {
    if (!inboxToken) return;
    try {
      // 1. 创建日程
      const res = await fetch("/api/notion-schedule", {
        method: "POST", headers: notionHeaders,
        body: JSON.stringify({ title: goal.text, date: opts.date, timeStart: opts.timeStart, timeEnd: opts.timeEnd, category: opts.category }),
      });
      if (!res.ok) { setNotionToast({ type: "error", msg: "日程创建失败" }); return; }

      // 2. 归档原目标
      await patchGoal(goal.id, { archived: true, archivedAt: todayStr() });

      // 3. 如果用户填写了目的，新增一条今日目标
      if (opts.purpose) {
        await fetch(GOALS_API, {
          method: "POST", headers: notionHeaders,
          body: JSON.stringify({ text: opts.purpose, column: "today", source: "goal-to-schedule" }),
        });
        const result = await fetchNotionGoals(true);
        if (result) { setGoals(result.active); setArchived(result.archived); }
        setNotionToast({ type: "ok", msg: `📅 已移到日程 + 🎯 新增目标` });
      } else {
        setNotionToast({ type: "ok", msg: `📅 已移到日程：${goal.text.slice(0,20)}` });
      }
      setTimeout(() => setNotionToast(null), 3000);
    } catch (err) {
      console.error("[TideCalendar] goalToSchedule error:", err.message);
      setNotionToast({ type: "error", msg: "日程创建失败" });
    }
  }, [inboxToken, patchGoal, fetchNotionGoals]);

  // ── Hooks must run on every render (React rules-of-hooks).
  //    These useCallbacks were originally placed AFTER the `if (!loaded)
  //    return …` early return below — which silently violated #310 because
  //    the first render (loaded=false) called fewer hooks than subsequent
  //    renders (loaded=true). Moving them above the early-return restores
  //    a constant hook count and fixes the production "Rendered more
  //    hooks than during the previous render" crash (2026-05-13).
  const renameGoal = useCallback((id, text) => {
    const trimmed = (text || "").trim();
    if (!trimmed) return;
    patchGoal(id, { text: trimmed });
  }, [patchGoal]);

  // 2026-05-13 — Schedule → Goal soft link (design doc 19_SCHEDULE_EVENT_MENU.md).
  // Creates a new goal in Goal Skill seeded from the schedule event. The
  // goal carries a `note` back-reference; we also best-effort append a
  // mirror reference into the event's `notes` so both surfaces show the
  // linkage even before Phase E formalises goal_event_links.
  const addLinkedGoalForEvent = useCallback(async (event, { text, column }) => {
    if (!inboxToken) return;
    const trimmed = (text || "").trim();
    if (!trimmed) return;
    const evRef = event?.id
      ? `关联日程: ${event.title || ""} | ${event.date || ""}${event.timeStart ? " " + event.timeStart : ""} | ${event.id}`
      : "";
    try {
      const goalRes = await fetch(GOALS_API, {
        method: "POST",
        headers: notionHeaders,
        body: JSON.stringify({
          text: trimmed,
          column,
          source: "schedule_link",
          note: evRef,
        }),
      });
      if (!goalRes.ok) {
        setNotionToast({ type: "error", msg: "目标创建失败" });
        setTimeout(() => setNotionToast(null), 3000);
        return;
      }
      const created = await goalRes.json().catch(() => null);

      // Best-effort: mirror back-ref onto the event's notes so the link is
      // visible from the schedule side too. Errors silently swallowed —
      // failure here does NOT roll back the goal create.
      try {
        const goalId = created?.id || created?.data?.id || "";
        const backref = `关联目标: ${trimmed}${goalId ? " | " + goalId : ""}`;
        const newNotes = (event.notes ? event.notes + "\n" : "") + backref;
        await fetch(`/api/notion-schedule?id=${encodeURIComponent(event.id)}`, {
          method: "PATCH",
          headers: notionHeaders,
          body: JSON.stringify({ notes: newNotes }),
        });
      } catch { /* silent */ }

      // Refresh Goal Board so the new goal appears in the chosen column.
      const result = await fetchNotionGoals(true);
      if (result) { setGoals(result.active); setArchived(result.archived); }
      setNotionToast({ type: "ok", msg: `🎯 已添加关联目标到「${trimmed.slice(0, 20)}」` });
      setTimeout(() => setNotionToast(null), 3000);
    } catch (err) {
      console.error("[TideCalendar] addLinkedGoalForEvent error:", err.message);
      setNotionToast({ type: "error", msg: "目标创建失败" });
      setTimeout(() => setNotionToast(null), 3000);
    }
  }, [inboxToken, notionHeaders, fetchNotionGoals]);

  if (!loaded) return (
    <div style={S.loadWrap}><div style={{ color: "#5dafb8" }}><I.Wave /></div><p style={S.loadText}>OSBORN 加载中…</p></div>
  );

  // ── 当前显示内容 ──────────────────────────────────────────────────────────
  const surfaceLabel = isGoalSurface ? "Goal Skill" : isCalendarSurface ? "Calendar Skill" : isMorningSurface ? "晨间要事" : "PA Shell";
  const renderGoalBoard = () => (
    <GoalBoard goals={goals} onMove={moveGoal} onToggle={toggleGoal} onDelete={deleteGoal} onArchive={archiveGoal} onAdd={addGoal} onStatus={setGoalStatus} onToSchedule={goalToSchedule} onRename={renameGoal} onCopyColumn={copyGoalColumn} onDeleteColumn={deleteGoalColumn} onMoveColumn={moveGoalColumn} />
  );
  const renderModuleNav = (activeKey) => (
    <nav style={S.nav} className="humaner-nav" aria-label="模块导航">
      {MODULE_NAV_ITEMS.map(t => {
        const active = activeKey === t.k;
        return (
          <Link
            key={t.k}
            href={t.href}
            style={{ ...S.navBtn, ...(active ? S.navAct : {}), textDecoration: "none" }}
          >
            {t.icon}<span>{t.label}</span>
          </Link>
        );
      })}
    </nav>
  );
  const renderGoalPrioritySurface = () => (
    <GoalPriorityMatrix goals={goals} onPatchGoal={patchGoal} onArchiveGoal={achieveAndArchiveGoal} onDeleteGoal={deleteGoal} onAddGoal={addGoal} />
  );
  const renderSchedule = ({ embedded = false } = {}) => (
    // 2026-05-13 — wrap Schedule in an explicit-height flex column so the
    // WeekGridView inside gets a finite parent to size its 0:00-24:00 grid
    // against. Without this, the standalone /schedule tab let the grid
    // expand the page (because <main> has no height), and the 24h grid
    // could not "single-page fit". Workbench got the same effect via its
    // grid row's bounded height. In workspace mode the parent owns the
    // height so mobile portrait/landscape can choose different layouts.
    <div className="life-os-schedule-surface" data-workspace-embedded={embedded ? "true" : undefined} style={{ height: embedded ? "100%" : "calc(100dvh - 106px)", display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "4px 12px 0", flexShrink: 0, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span style={{ fontSize: 10, color: "rgba(232,230,225,.35)", fontFamily: "var(--font-mono)", textTransform: "uppercase" }}>Calendar</span>
        </div>
        <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
          {scheduleView === "grid" && (
            <div role="group" aria-label="日历范围" style={{ display: "flex", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, overflow: "hidden" }}>
              {[["day", "日"], ["3day", "3日"], ["week", "周"], ["month", "月"]].map(([mode, label]) => (
                <button key={mode} type="button" onClick={() => setCalendarRange(mode)} aria-pressed={calendarRange === mode} style={{ height: 26, minWidth: 34, padding: "0 8px", border: "none", borderRight: mode === "month" ? "none" : "1px solid rgba(255,255,255,.06)", background: calendarRange === mode ? "rgba(93,175,184,.18)" : "rgba(255,255,255,.025)", color: calendarRange === mode ? "#5dafb8" : "rgba(232,230,225,.45)", fontSize: 10.5, cursor: "pointer" }}>{label}</button>
              ))}
            </div>
          )}
          <button
            onClick={() => setScheduleView("strip")}
            title="列表模式 — 每天日程按时间线性排列"
            style={{ background: scheduleView === "strip" ? "rgba(93,175,184,.18)" : "rgba(255,255,255,.04)", border: "1px solid rgba(93,175,184,.15)", borderRadius: 6, color: scheduleView === "strip" ? "#5dafb8" : "rgba(232,230,225,.4)", fontSize: 13, padding: "3px 8px", cursor: "pointer" }}>
            ☰
          </button>
          <button
            onClick={() => setScheduleView("grid")}
            title="日历模式 — 类似 Google Calendar 可拖拽调整"
            style={{ background: scheduleView === "grid" ? "rgba(93,175,184,.18)" : "rgba(255,255,255,.04)", border: "1px solid rgba(93,175,184,.15)", borderRadius: 6, color: scheduleView === "grid" ? "#5dafb8" : "rgba(232,230,225,.4)", fontSize: 13, padding: "3px 8px", cursor: "pointer" }}>
            ⊞
          </button>
        </div>
      </div>
      <div className="calendar-with-tasks" style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", minWidth: 0 }}>
          {scheduleView === "strip"
            ? <WeekScheduleView inboxToken={inboxToken} onAddLinkedGoal={addLinkedGoalForEvent} />
            : calendarRange === "month"
              ? <MonthCalendarView onOpenDay={(date) => { setCalendarAnchorDate(date); setCalendarRange("day"); }} />
              : <WeekGridView
                  inboxToken={inboxToken}
                  onAddLinkedGoal={addLinkedGoalForEvent}
                  dayCount={calendarRange === "day" ? 1 : calendarRange === "3day" ? 3 : 7}
                  anchorDate={calendarAnchorDate}
                  onAnchorDateChange={setCalendarAnchorDate}
                />}
        </div>
        {isCalendarSurface && <TaskPanel />}
      </div>
      <style>{`
        .calendar-task-panel {
          width: 248px;
          flex: 0 0 248px;
          min-height: 0;
          padding: 6px 12px 10px;
          border-left: 1px solid rgba(255,255,255,.06);
          display: flex;
          flex-direction: column;
          background: rgba(13,20,32,.24);
        }
        @media (max-width: 760px) {
          .calendar-with-tasks { flex-direction: column; overflow: auto !important; }
          .calendar-task-panel {
            width: auto;
            flex: 0 0 auto;
            max-height: 240px;
            border-left: none;
            border-top: 1px solid rgba(255,255,255,.06);
          }
        }
      `}</style>
    </div>
  );
  const renderWorkspace = () => (
    // Workbench split: Calendar Skill (left, 06:00-24:00 hour grid, fixed
    // pixel-per-hour internal scroll) + Goal Skill (right). Pre-2026-05-13
    // bug: grid used `minHeight` and the goal section had no flex chain, so
    // GoalBoard's columns capped at `calc(100vh - 150px)` and showed content-
    // height, leaving ~44px of empty space below the cards. The Calendar's
    // hour grid kept its full 18×52=936px container, producing visibly
    // mismatched heights. Fix: give the grid row explicit `height`, make
    // the right section a flex column, and override the GoalBoard tree's
    // height caps via scoped CSS so the columns stretch to match.
    <div className="life-os-workspace-stack" style={{ display: "grid", gridTemplateColumns: "minmax(340px, 0.95fr) minmax(360px, 1.05fr)", gap: 0, height: "calc(100dvh - 106px)", overflow: "hidden" }}>
      <section className="life-os-workspace-calendar-section" style={{ minWidth: 0, borderRight: "1px solid var(--border)", overflow: "hidden" }} aria-label="Calendar Skill">
        <a className="life-os-workspace-mobile-goal-link" href="/goal" aria-label="打开目标看板">
          <span>🎯 目标看板</span>
          <span>打开</span>
        </a>
        {renderSchedule({ embedded: true })}
      </section>
      <section className="life-os-workspace-goal-section" style={{ minWidth: 0, overflow: "hidden", display: "flex", flexDirection: "column" }} aria-label="Goal Skill">
        {renderGoalBoard()}
      </section>
      <style>{`
        .life-os-workspace-mobile-goal-link {
          display: none;
        }
        /* 2026-08-19 — mobile workspace split.
           Phone portrait is Calendar-first and hides the embedded Goal
           board to avoid the two independent scroll containers covering
           each other. The dedicated /goal surface remains one tap away.
           Phone landscape keeps the desktop mental model: Calendar + Goal
           visible side-by-side in compact columns. */
        @media (max-width: 760px) and (orientation: portrait) {
          .life-os-workspace-stack {
            grid-template-columns: 1fr !important;
            height: calc(100dvh - 122px - env(safe-area-inset-bottom, 0px)) !important;
            overflow: hidden !important;
          }
          .life-os-workspace-calendar-section {
            height: 100%;
            border-right: none !important;
            display: flex;
            flex-direction: column;
          }
          .life-os-workspace-goal-section {
            display: none !important;
          }
          .life-os-workspace-mobile-goal-link {
            display: flex !important;
            align-items: center;
            justify-content: space-between;
            flex: 0 0 auto;
            margin: 6px 10px 0;
            padding: 8px 10px;
            border: 1px solid rgba(93,175,184,.16);
            border-radius: var(--radius-md);
            background: rgba(93,175,184,.08);
            color: var(--primary);
            font-size: 12px;
            font-weight: 600;
            text-decoration: none;
            font-family: var(--font-body);
          }
          .life-os-workspace-calendar-section .life-os-schedule-surface {
            flex: 1 1 0;
            min-height: 0;
            height: 100% !important;
          }
        }
        @media (max-height: 520px) and (orientation: landscape) {
          .life-os-workspace-stack {
            grid-template-columns: minmax(300px, 1fr) minmax(260px, .9fr) !important;
            height: calc(100dvh - 92px) !important;
            overflow: hidden !important;
          }
          .life-os-workspace-calendar-section {
            border-right: 1px solid var(--border) !important;
          }
          .life-os-workspace-goal-section {
            display: flex !important;
          }
        }
        /* Workbench height alignment (Bug 2026-05-13).
           Stretch the GoalBoard's boardScroll → boardTrack → column chain
           so each column matches the Calendar's full grid row height
           rather than its content-natural height. We target :last-of-type
           on the section's direct div children because the GoalBoard
           fragment renders <style> + optional modal + boardScroll, and
           boardScroll is always the last <div>. The modal (when shown)
           uses position:fixed inset:0 so it ignores the flex chain. */
        .life-os-workspace-goal-section > div:last-of-type {
          flex: 1 1 0;
          min-height: 0;
          max-height: none !important;
          height: auto !important;
          display: flex;
          flex-direction: column;
        }
        .life-os-workspace-goal-section > div:last-of-type > div {
          flex: 1 1 0;
          min-height: 0;
          align-items: stretch;
        }
        .life-os-workspace-goal-section > div:last-of-type > div > div {
          max-height: none !important;
        }
      `}</style>
    </div>
  );

  return (
    <div style={{ ...S.root, opacity: animIn ? 1 : 0, transform: animIn ? "none" : "translateY(10px)", transition: "all .4s cubic-bezier(.23,1,.32,1)" }}>
      <div style={S.bgTex} />
      <header style={S.header} className="humaner-header">
        <div style={S.hLeft}>
          {/* 2026-05-16 — Persistent top-left home icon (design doc 27).
              Mirrors the same "back to home" affordance Knowledge has had
              from launch; replaces the inconsistent `I.Wave` fallback that
              used to sit on the top-RIGHT when off-shell. */}
          <a href="/" style={{ ...S.hBtn, textDecoration: "none" }} title="主页" aria-label="主页"><I.Home /></a>
          <a href="/portal" style={{ textDecoration: 'none', position: 'relative' }} title="OSBORN Portal">
            <img src="/avatars/osborn.png" alt="OSBORN" style={{ width: 34, height: 34, borderRadius: 9, objectFit: 'cover', display: 'block', border: '1.5px solid rgba(78,205,196,0.35)', boxShadow: '0 0 12px rgba(78,205,196,0.15)' }} />
            <span style={{ position: 'absolute', bottom: -1, right: -1, width: 8, height: 8, borderRadius: '50%', background: 'var(--green)', border: '2px solid var(--bg-0)', boxShadow: '0 0 6px rgba(74,222,128,0.4)', animation: 'jarvis-pulse 2s ease-in-out infinite' }} />
          </a>
          <div>
            <h1 style={S.title}>OSBORN <span style={{ color: 'var(--primary)', fontWeight: 500, fontSize: 12, fontFamily: 'var(--font-mono)', marginLeft: 4 }}>PA</span></h1>
            <p style={S.dateLabel}>{todayLabel()} · {surfaceLabel}</p>
          </div>
        </div>
        <AppHeaderNav
          currentPath={
            isCalendarSurface ? "/calendar"
            : isGoalSurface ? "/goal"
            : view === "priority" ? "/workspace?view=priority"
            : view === "matrix" ? "/workspace?view=matrix"
            : view === "diary" ? "/workspace?view=diary"
            : "/workspace"
          }
          onSearch={() => setShowSearch(!showSearch)}
          onSettings={() => setShowSettings(!showSettings)}
          settingsRef={gearRef}
          settingsOpen={showSettings}
        />
      </header>

      {/* Toast */}
      {notionToast && (
        <div style={{ padding: "8px 16px", background: notionToast.type === "error" ? "rgba(248,113,113,.1)" : "rgba(78,205,196,.1)", borderBottom: "1px solid var(--border)", fontSize: 12, color: notionToast.type === "error" ? "var(--red)" : "var(--primary)", display: "flex", alignItems: "center", justifyContent: "space-between", fontFamily: "var(--font-body)" }}>
          <span>{notionToast.msg}</span>
          <button style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: 14 }} onClick={() => setNotionToast(null)}>✕</button>
        </div>
      )}

      {/* 面板 */}
      {showSearch && <SearchPanel goals={goals} archived={archived} onRestore={restoreGoal} onClose={() => setShowSearch(false)} />}
      {/* 2026-05-16 — SummaryPanel mount removed; 每日摘要 lives at /summary now (design doc 26). */}
      {showSettings && <SettingsDropdown anchorRef={gearRef} tz={tz} onTzChange={handleTzChange} onClose={() => setShowSettings(false)} />}

      {isGoalSurface && (
        <>
          {renderModuleNav("board")}
          <main style={S.main} className="humaner-main">
            {renderGoalBoard()}
          </main>
        </>
      )}

      {isCalendarSurface && (
        <>
          {renderModuleNav("schedule")}
          <main style={S.main} className="humaner-main">
            {renderSchedule()}
          </main>
        </>
      )}

      {isMorningSurface && (
        <>
          {renderModuleNav(null)}
          <main style={{ ...S.main, padding: "0 12px 16px" }} className="humaner-main">
            <MorningView
              goals={goals}
              inboxToken={inboxToken}
              onSwitchToBoard={() => { window.location.href = "/goal"; }}
              onPatchGoal={patchGoal}
            />
          </main>
        </>
      )}

      {/* 主导航 */}
      {isShellSurface && (
        <>
          {renderModuleNav(view)}
          <main style={S.main} className="humaner-main">
            {view === "workspace" && renderWorkspace()}
            {view === "board"    && renderGoalBoard()}
            {view === "priority" && (
              <ErrorBoundary label="轻重缓急加载失败">
                {renderGoalPrioritySurface()}
              </ErrorBoundary>
            )}
            {view === "matrix" && (
              <ErrorBoundary label="要事矩阵加载失败">
                <ProjectPriorityMatrix />
              </ErrorBoundary>
            )}
            {view === "schedule" && renderSchedule()}
            {view === "diary"    && <HumanerDiary goals={goals} archived={archived} schedules={[]} />}
          </main>
        </>
      )}
    </div>
  );
}
