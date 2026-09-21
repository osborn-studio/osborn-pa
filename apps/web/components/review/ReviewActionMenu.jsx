'use client';

import { useEffect, useRef, useState } from "react";
import GoalPreview from "./GoalPreview.jsx";

const ACTIONS = [
  ["add_to_corpus", "加入语料"],
  ["create_goal", "创建目标"],
  ["create_calendar", "排进日程"],
  ["create_radar_signal", "加入 Radar"],
  ["archive", "归档"],
];

export default function ReviewActionMenu({ item, onDone, userId, goals }) {
  const [action, setAction] = useState("add_to_corpus");
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const needsTitle = action === "create_calendar" || action === "create_radar_signal";

  const submit = async () => {
    if (action === "create_goal" || !goals?.ready || pending) return;
    setPending(true);
    setError("");
    try {
      const input = needsTitle ? { text: title, title, ...(date ? { date } : {}) } : {};
      const response = await fetch("/api/knowledge-actionize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          knowledge_id: item.source_id,
          review_id: item.id,
          action,
          input,
        }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "action_failed");
      if (mounted.current) onDone(item.id);
    } catch (submitError) {
      if (mounted.current) setError(submitError.message || "action_failed");
    } finally {
      if (mounted.current) setPending(false);
    }
  };

  // Until durable history loads, we cannot know whether legacy actions are safe
  // to expose. Even archived goal records keep those actions blocked.
  if (!goals?.ready) return <p style={{ fontSize: 12 }}>正在核实本机确认记录；操作暂不可用。</p>;
  if (goals.records.some(record => record.payload.review_id === item.id)) return <p style={{ fontSize: 12 }}>此复盘已有目标确认记录，请在上方查看。</p>;

  return (
    <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <select aria-label="复盘操作" value={action} onChange={(event) => setAction(event.target.value)} disabled={pending || goals?.sending[item.id]} style={styles.control}>
          {ACTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {needsTitle && (
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="标题" disabled={pending} style={{ ...styles.control, flex: "1 1 180px" }} />
        )}
        {action === "create_calendar" && (
          <input type="date" value={date} onChange={(event) => setDate(event.target.value)} disabled={pending} style={styles.control} />
        )}
        {action !== "create_goal" && <button onClick={submit} disabled={pending || (needsTitle && !title.trim())} style={styles.button}>确认</button>}
      </div>
      {action === "create_goal" && <GoalPreview key={`${userId}:${item.id}`} item={item} onConfirm={goals.confirm} disabled={!userId || !goals.ready || goals.sending[item.id]} />}
      {error && <p role="alert" style={styles.error}>操作失败：{error}</p>}
    </div>
  );
}

const styles = {
  control: { minHeight: 44, padding: "7px 10px", borderRadius: 6, border: "1px solid rgba(255,255,255,.12)", background: "#101923", color: "#e7ecef", fontSize: 12 },
  button: { minHeight: 44, padding: "7px 14px", borderRadius: 6, border: 0, background: "#4f9b92", color: "#07100f", fontWeight: 700, cursor: "pointer" },
  error: { margin: 0, color: "#d98f7c", fontSize: 11 },
};
