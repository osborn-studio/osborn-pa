'use client';

import { useCallback, useEffect, useMemo, useState } from "react";
import { groupReviewItems } from "../../lib/review/view-model.js";
import ReviewActionMenu from "./ReviewActionMenu.jsx";
import ReviewSessionSummary from "./ReviewSessionSummary.jsx";

export default function ReviewQueue({ initialLane }) {
  const token = process.env.NEXT_PUBLIC_INBOX_TOKEN;
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const grouped = useMemo(() => groupReviewItems(items), [items]);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      const query = initialLane ? `?lane=${initialLane}&limit=50` : "?limit=50";
      const response = await fetch(`/api/review-queue${query}`, { headers: { authorization: `Bearer ${token}` } });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "review_load_failed");
      setItems(body.items || []);
    } catch (loadError) {
      setError(loadError.message || "review_load_failed");
    } finally { setLoading(false); }
  }, [initialLane, token]);

  useEffect(() => { load(); }, [load]);
  const remove = (id) => setItems((current) => current.filter((item) => item.id !== id));
  const patch = async (item, action) => {
    const until = action === "snooze" ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : undefined;
    const response = await fetch("/api/review-queue", {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: item.id, action, until }),
    });
    if (response.ok) remove(item.id);
  };

  if (!token) return <p style={styles.muted}>未配置访问令牌</p>;
  if (loading) return <p style={styles.muted}>正在载入复盘队列...</p>;
  if (error) return <p style={styles.error}>复盘队列暂时无法载入：{error}</p>;

  return (
    <div>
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
              {lane === "knowledge" ? <ReviewActionMenu item={item} token={token} onDone={remove} /> : (
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <button style={styles.secondary} onClick={() => patch(item, "snooze")}>明天提醒</button>
                  <button style={styles.secondary} onClick={() => patch(item, "dismiss")}>忽略</button>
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
