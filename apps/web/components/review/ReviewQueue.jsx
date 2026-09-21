'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { groupReviewItems } from "../../lib/review/view-model.js";
import ReviewActionMenu from "./ReviewActionMenu.jsx";
import GoalRecovery from "./GoalRecovery.jsx";
import { useGoalIntents } from "./useGoalIntents.js";
import ReviewSessionSummary from "./ReviewSessionSummary.jsx";

export default function ReviewQueue({ initialLane }) {
  const [snapshot, setSnapshot] = useState(null), [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current, controller = new AbortController();
    setSnapshot(null); setError("");
    const query = initialLane ? `?lane=${encodeURIComponent(initialLane)}&limit=50` : "?limit=50";
    (async () => {
      try {
        const response = await fetch(`/api/review-queue${query}`, { signal: controller.signal, cache: 'no-store', credentials: 'same-origin' });
        const body = await response.json();
        if (controller.signal.aborted || current !== generation.current) return;
        if (!response.ok || typeof body.user_id !== 'string' || !body.user_id) throw new Error('review_load_failed');
        setSnapshot({ userId: body.user_id, items: body.items || [], lane: initialLane });
      } catch {
        if (!controller.signal.aborted && current === generation.current) setError('复盘队列暂时无法载入，请重新载入。');
      }
    })();
    return () => { controller.abort(); generation.current++; };
  }, [initialLane]);
  if (error) return <p role="alert" style={styles.error}>{error}</p>;
  if (!snapshot || snapshot.lane !== initialLane) return <p style={styles.muted}>正在载入复盘队列...</p>;
  return <AccountReviewQueue key={`${snapshot.userId}:${initialLane ?? ''}`} userId={snapshot.userId} initialItems={snapshot.items} />;
}

function AccountReviewQueue({ userId, initialItems }) {
  const [items, setItems] = useState(initialItems);
  const [patchErrors, setPatchErrors] = useState({}), [pending, setPending] = useState({});
  const patchFlights = useRef(new Set());
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const remove = useCallback(id => { if (mounted.current) setItems(current => current.filter(item => item.id !== id)); }, []);
  const goals = useGoalIntents(userId, remove);
  const grouped = useMemo(() => groupReviewItems(items.filter(item => !goals.records.some(record => record.payload.review_id === item.id && record.state === 'confirmed'))), [items, goals.records]);
  const patch = async (item, action) => {
    if (patchFlights.current.has(item.id)) return;
    patchFlights.current.add(item.id);
    setPending(current => ({ ...current, [item.id]: true }));
    setPatchErrors(current => ({ ...current, [item.id]: '' }));
    const until = action === "snooze" ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : undefined;
    try {
      const response = await fetch("/api/review-queue", {
        method: "PATCH", cache: 'no-store', credentials: 'same-origin',
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: item.id, action, until }),
      });
      if (!response.ok) throw new Error('review_patch_failed');
      remove(item.id);
    } catch {
      if (mounted.current) setPatchErrors(current => ({ ...current, [item.id]: '操作失败，请稍后重试。' }));
    } finally {
      patchFlights.current.delete(item.id);
      if (mounted.current) setPending(current => ({ ...current, [item.id]: false }));
    }
  };


  return (
    <div>
      <GoalRecovery goals={goals} />
      <ReviewSessionSummary grouped={grouped} />
      {[["execution", "执行线", grouped.execution], ["knowledge", "认知线", grouped.knowledge]].map(([lane, label, laneItems]) => (
        <section key={lane} style={styles.section}>
          <h2 style={styles.heading}>{label}<span style={styles.count}>{laneItems.length}</span></h2>
          {laneItems.length === 0 ? <p style={styles.muted}>当前没有待判断事项</p> : laneItems.map((item) => (
            <article key={item.id} style={styles.item}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                <div><strong style={{ fontSize: 14 }}>{item.reason}</strong><p style={styles.meta}>{item.source_type} · 优先级 {item.priority}</p></div>
                <span style={styles.lane}>{lane === "knowledge" ? "KNOWLEDGE" : "EXECUTION"}</span>
              </div>
              {lane === "knowledge" ? <ReviewActionMenu item={item} onDone={remove} userId={userId} goals={goals} /> : (
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <button style={styles.secondary} disabled={pending[item.id]} onClick={() => patch(item, "snooze")}>明天提醒</button>
                  <button style={styles.secondary} disabled={pending[item.id]} onClick={() => patch(item, "dismiss")}>忽略</button>
                  {patchErrors[item.id] && <p role="alert" style={styles.error}>{patchErrors[item.id]}</p>}
                </div>
              )}
            </article>
          ))}
        </section>
      ))}
    </div>
  );
}

const styles = {
  section: { padding: "20px 0", borderBottom: "1px solid rgba(255,255,255,.08)" },
  heading: { margin: "0 0 10px", fontSize: 15, display: "flex", alignItems: "center", gap: 8 },
  count: { fontSize: 11, color: "#73b8ae" },
  item: { padding: 14, borderTop: "1px solid rgba(255,255,255,.08)", color: "#e7ecef" },
  meta: { margin: "5px 0 0", color: "#7f8d94", fontSize: 11 },
  lane: { color: "#73b8ae", fontSize: 10, fontFamily: "monospace" },
  muted: { color: "#7f8d94", fontSize: 12 },
  error: { color: "#d98f7c", fontSize: 12 },
  secondary: { padding: "7px 11px", borderRadius: 6, border: "1px solid rgba(255,255,255,.12)", background: "transparent", color: "#b8c2c7", cursor: "pointer" },
};
