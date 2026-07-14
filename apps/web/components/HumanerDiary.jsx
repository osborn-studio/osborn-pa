'use client';
// HumanerDiary.jsx — 很萌日记：历史归档区（已完成目标 + 历史日程）P4
//
// SCOPE GUARD (2026-05-16, design doc 26):
//   This view shows historical goal + schedule entries ONLY. 每日摘要
//   (/summary) is a LIVE briefing view; it has no persistent records
//   and must NOT be surfaced here. Do not import any summary symbol
//   or write any "daily-summary" entry into the goals/archived/
//   schedules feed.
import { useEffect, useState, useMemo } from "react";
import { S, I, todayStr, toLocalDateString } from "./lib";

const COLS = { today:"今天", tomorrow:"明天", this_week:"本周", lifetime:"长期" };

const EVENT_LABELS = {
  "knowledge.captured": "保存知识",
  "knowledge.read": "阅读知识",
  "knowledge.unread": "标回未读",
  "knowledge.archived": "归档知识",
  "knowledge.unarchived": "恢复知识",
  "knowledge.starred": "收藏知识",
  "knowledge.unstarred": "取消收藏",
  "knowledge.actionized": "转化为行动",
  "goal.completed": "完成目标",
};

function dateLabel(d) {
  // 2026-05-16 (design doc 31, bug-4) — normalise to YYYY-MM-DD before
  // any parsing. Some entries come in as full ISO datetimes from Notion
  // and used to render as "Invalid Date".
  const norm = toLocalDateString(d);
  if (!norm) return d || "";  // graceful: show raw input rather than "Invalid Date"

  const today = todayStr();
  if (norm === today) return "今天";
  const yesterday = (() => { const dt = new Date(); dt.setDate(dt.getDate()-1); return dt.toLocaleDateString("sv",{timeZone:"Asia/Shanghai"}).slice(0,10); })();
  if (norm === yesterday) return "昨天";
  return new Date(norm+"T00:00:00").toLocaleDateString("zh-CN",{month:"long",day:"numeric",weekday:"short"});
}

function DayNarrative({ date, open }) {
  const token = process.env.NEXT_PUBLIC_INBOX_TOKEN;
  const [entry, setEntry] = useState(null);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !token || entry) return;
    let active = true;
    const headers = { authorization: `Bearer ${token}` };
    setLoading(true);
    setError("");
    Promise.all([
      fetch(`/api/timeline?date=${date}`, { headers }).then((response) => response.ok ? response.json() : Promise.reject(new Error("timeline_load_failed"))),
      fetch(`/api/journal?date=${date}`, { headers }).then((response) => response.ok ? response.json() : Promise.reject(new Error("journal_load_failed"))),
    ]).then(async ([timeline, journal]) => {
      let nextEntry = journal.entry;
      if (!nextEntry) {
        const generated = await fetch("/api/journal", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ date, refine: false }),
        });
        if (!generated.ok) throw new Error("journal_generate_failed");
        nextEntry = (await generated.json()).entry;
      }
      if (active) {
        setEvents(timeline.events || []);
        setEntry(nextEntry);
        setDraft(nextEntry?.narrative || "");
      }
    }).catch((loadError) => {
      if (active) setError(loadError.message || "journal_load_failed");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [date, entry, open, token]);

  const save = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/journal", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ date, narrative: draft }),
      });
      if (!response.ok) throw new Error("journal_save_failed");
      const body = await response.json();
      setEntry(body.entry);
      setEditing(false);
    } catch (saveError) { setError(saveError.message); }
    finally { setLoading(false); }
  };

  if (!open || !token) return null;
  return (
    <div style={{ margin: "8px 14px 4px", padding: "12px 0", borderTop: "1px solid rgba(255,255,255,.05)", borderBottom: "1px solid rgba(255,255,255,.05)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 8 }}>
        <strong style={{ fontSize: 11, color: "#5dafb8" }}>AI 日记</strong>
        {entry && !editing && <button onClick={() => setEditing(true)} style={{ border: 0, background: "transparent", color: "rgba(232,230,225,.4)", fontSize: 10, cursor: "pointer" }}>修正</button>}
      </div>
      {loading && !entry && <p style={{ margin: 0, fontSize: 11, color: "rgba(232,230,225,.35)" }}>正在整理当天记录...</p>}
      {error && <p style={{ margin: 0, fontSize: 11, color: "#d98f7c" }}>{error}</p>}
      {editing ? (
        <div style={{ display: "grid", gap: 8 }}>
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} rows={4} style={{ resize: "vertical", padding: 9, borderRadius: 6, border: "1px solid rgba(255,255,255,.1)", background: "#101923", color: "#e8e6e1", fontSize: 12, lineHeight: 1.6 }} />
          <div style={{ display: "flex", gap: 8 }}><button onClick={save} disabled={loading || !draft.trim()} style={{ padding: "5px 10px", borderRadius: 5, border: 0, background: "#5dafb8", color: "#071012", fontSize: 10, cursor: "pointer" }}>保存</button><button onClick={() => { setEditing(false); setDraft(entry?.narrative || ""); }} style={{ border: 0, background: "transparent", color: "rgba(232,230,225,.45)", fontSize: 10, cursor: "pointer" }}>取消</button></div>
        </div>
      ) : entry && <p style={{ margin: 0, color: "rgba(232,230,225,.7)", fontSize: 12, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{entry.narrative}</p>}
      {events.length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 9 }}>{events.map((event) => <span key={event.id} style={{ fontSize: 9, color: "rgba(232,230,225,.38)" }}>{EVENT_LABELS[event.event_type] || event.event_type}</span>)}</div>}
    </div>
  );
}

function DayCard({ date, doneGoals, archivedGoals, pastSchedules }) {
  const [open, setOpen] = useState(date >= (() => { const d=new Date(); d.setDate(d.getDate()-7); return d.toLocaleDateString("sv",{timeZone:"Asia/Shanghai"}).slice(0,10); })());
  const total = doneGoals.length + archivedGoals.length + pastSchedules.length;
  if (total === 0) return null;
  return (
    <div style={{ margin: "0 12px 10px", borderRadius: 10, overflow: "hidden", border: "1px solid rgba(255,255,255,.06)" }}>
      {/* 日期头部 */}
      <button onClick={() => setOpen(o => !o)} style={{
        width: "100%", textAlign: "left", background: "rgba(255,255,255,.03)",
        border: "none", padding: "10px 14px", cursor: "pointer",
        display: "flex", alignItems: "center", justifyContent: "space-between"
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: "#e8e6e1" }}>{dateLabel(date)}</span>
          <span style={{ fontSize: 10, color: "rgba(232,230,225,.35)" }}>{date}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {doneGoals.length > 0 && <span style={{ fontSize: 10, color: "#34a853" }}>✓{doneGoals.length} 完成</span>}
          {archivedGoals.length > 0 && <span style={{ fontSize: 10, color: "#5dafb8" }}>📦{archivedGoals.length} 归档</span>}
          {pastSchedules.length > 0 && <span style={{ fontSize: 10, color: "rgba(232,230,225,.4)" }}>📅{pastSchedules.length} 日程</span>}
          <I.ChevD open={open} />
        </div>
      </button>
      {open && (
        <div style={{ padding: "0 0 8px" }}>
          <DayNarrative date={date} open={open} />
          {/* 完成的目标 */}
          {doneGoals.map(g => (
            <div key={g.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "6px 14px" }}>
              <span style={{ color: "#34a853", fontSize: 14, flexShrink: 0, marginTop: 1 }}>✓</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ margin: 0, fontSize: 12, color: "#e8e6e1", lineHeight: 1.4 }}>{g.text}</p>
                {g.column && <span style={{ fontSize: 10, color: "rgba(232,230,225,.3)" }}>{COLS[g.column] || g.column}</span>}
              </div>
            </div>
          ))}
          {/* 归档的目标 */}
          {archivedGoals.map(g => (
            <div key={g.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "6px 14px" }}>
              <span style={{ color: "#5dafb8", fontSize: 14, flexShrink: 0, marginTop: 1 }}>📦</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ margin: 0, fontSize: 12, color: "rgba(232,230,225,.65)", lineHeight: 1.4 }}>{g.text}</p>
                {g.column && <span style={{ fontSize: 10, color: "rgba(232,230,225,.3)" }}>{COLS[g.column] || g.column}</span>}
              </div>
            </div>
          ))}
          {/* 历史日程 */}
          {pastSchedules.length > 0 && (
            <div style={{ marginTop: 4, borderTop: "1px solid rgba(255,255,255,.04)", paddingTop: 6 }}>
              {pastSchedules.map(s => (
                <div key={s.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 14px" }}>
                  {s.time && <span style={{ fontSize: 10, color: "#5dafb8", fontWeight: 600, width: 36, flexShrink: 0 }}>{s.time.slice(0,5)}</span>}
                  <p style={{ margin: 0, fontSize: 12, color: "rgba(232,230,225,.55)", lineHeight: 1.4 }}>{s.title}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StatsBar({ goals, archived, schedules }) {
  const today = todayStr();
  const totalDone = goals.filter(g => g.done).length;
  const totalArchived = archived.length;
  // 连续完成天数（streak）
  const doneDates = new Set([
    ...goals.filter(g => g.done && g.doneAt).map(g => g.doneAt),
    ...archived.filter(g => g.archivedAt).map(g => g.archivedAt),
  ]);
  let streak = 0;
  const d = new Date();
  while (true) {
    const ds = d.toLocaleDateString("sv", { timeZone: "Asia/Shanghai" }).slice(0, 10);
    if (doneDates.has(ds)) { streak++; d.setDate(d.getDate()-1); }
    else break;
    if (streak > 365) break;
  }
  const pastS = schedules.filter(s => s.date < today).length;
  return (
    <div style={{ display: "flex", gap: 0, margin: "0 12px 14px", borderRadius: 10, overflow: "hidden", background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.06)" }}>
      {[
        { n: totalDone, label: "已完成", color: "#34a853" },
        { n: totalArchived, label: "已归档", color: "#5dafb8" },
        { n: streak, label: "连续天", color: "#e8a93e" },
        { n: pastS, label: "历史日程", color: "rgba(232,230,225,.5)" },
      ].map((s, i) => (
        <div key={i} style={{ flex: 1, padding: "10px 4px", textAlign: "center", borderRight: i<3?"1px solid rgba(255,255,255,.05)":"none" }}>
          <p style={{ margin: 0, fontSize: 18, fontWeight: 700, color: s.color }}>{s.n}</p>
          <p style={{ margin: 0, fontSize: 9, color: "rgba(232,230,225,.35)", marginTop: 2 }}>{s.label}</p>
        </div>
      ))}
    </div>
  );
}

export default function HumanerDiary({ goals, archived, schedules }) {
  const [filterMode, setFilterMode] = useState("all"); // all | done | schedule

  const today = todayStr();

  // 收集所有出现过的日期（完成/归档/历史日程）
  // 2026-05-16 (design doc 31, bug-4) — normalise every key through
  // toLocalDateString() before grouping. Mixed YYYY-MM-DD and ISO
  // datetime values used to fragment the day buckets AND surface
  // "Invalid Date" headers in the diary view.
  const dayMap = useMemo(() => {
    const map = {};
    const ensure = d => { if (d && !map[d]) map[d] = { doneGoals:[], archivedGoals:[], pastSchedules:[] }; };

    goals.filter(g => g.done && g.doneAt).forEach(g => {
      const k = toLocalDateString(g.doneAt) || g.doneAt;
      ensure(k);
      map[k].doneGoals.push(g);
    });
    archived.filter(g => g.archivedAt).forEach(g => {
      const k = toLocalDateString(g.archivedAt) || g.archivedAt;
      ensure(k);
      map[k].archivedGoals.push(g);
    });
    schedules.filter(s => s.date).forEach(s => {
      const k = toLocalDateString(s.date) || s.date;
      ensure(k);
      map[k].pastSchedules.push(s);
    });

    return map;
  }, [goals, archived, schedules]);

  const sortedDates = Object.keys(dayMap)
    .filter(d => {
      // 过滤模式
      const entry = dayMap[d];
      if (filterMode === "done") return entry.doneGoals.length > 0 || entry.archivedGoals.length > 0;
      if (filterMode === "schedule") return entry.pastSchedules.length > 0;
      return true;
    })
    .sort((a, b) => b.localeCompare(a)); // 最新在前

  const btnStyle = k => ({
    padding: "4px 10px", borderRadius: 6, fontSize: 11, cursor: "pointer",
    background: filterMode === k ? "rgba(93,175,184,.2)" : "rgba(255,255,255,.04)",
    border: `1px solid ${filterMode === k ? "rgba(93,175,184,.4)" : "rgba(255,255,255,.06)"}`,
    color: filterMode === k ? "#5dafb8" : "rgba(232,230,225,.5)",
    fontWeight: filterMode === k ? 600 : 400,
  });

  return (
    <div style={{ padding: "0 4px" }}>
      <div style={S.secHead}>
        <h2 style={S.secTitle}>OSBORN · 历史归档</h2>
      </div>

      <StatsBar goals={goals} archived={archived} schedules={schedules} />

      {/* 过滤 */}
      <div style={{ display: "flex", gap: 6, padding: "0 12px 12px" }}>
        <button style={btnStyle("all")} onClick={() => setFilterMode("all")}>全部</button>
        <button style={btnStyle("done")} onClick={() => setFilterMode("done")}>✓ 完成/归档</button>
        <button style={btnStyle("schedule")} onClick={() => setFilterMode("schedule")}>📅 日程</button>
      </div>

      {sortedDates.length === 0 && (
        <div style={S.empty}>
          <p style={{ fontSize: 32, margin: "0 0 8px" }}>📖</p>
          <p style={S.emptyT}>还没有历史记录</p>
        </div>
      )}

      {sortedDates.map(date => (
        <DayCard
          key={date}
          date={date}
          doneGoals={dayMap[date].doneGoals}
          archivedGoals={dayMap[date].archivedGoals}
          pastSchedules={dayMap[date].pastSchedules}
        />
      ))}
    </div>
  );
}
