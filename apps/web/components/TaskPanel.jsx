'use client';

import { useCallback, useEffect, useState } from "react";
import { I } from "./lib";

export default function TaskPanel() {
  const [tasks, setTasks] = useState([]);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/life/tasks");
      if (response.ok) setTasks(await response.json());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const add = async () => {
    const value = title.trim();
    if (!value) return;
    const response = await fetch("/api/life/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: value, source: "web" }),
    });
    if (!response.ok) return;
    const task = await response.json();
    setTasks((current) => [task, ...current]);
    setTitle("");
  };

  const complete = async (task) => {
    const status = task.status === "done" ? "todo" : "done";
    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, status } : item));
    const response = await fetch(`/api/life/tasks?id=${encodeURIComponent(task.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!response.ok) load();
  };

  return (
    <aside className="calendar-task-panel" aria-label="任务">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", minHeight: 32 }}>
        <h2 style={{ margin: 0, fontSize: 12, fontWeight: 650, color: "rgba(232,230,225,.72)" }}>任务</h2>
        {loading && <span style={{ fontSize: 10, color: "rgba(232,230,225,.3)" }}>加载中…</span>}
      </div>
      <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") add(); }}
          placeholder="新任务"
          aria-label="新任务"
          style={{ flex: 1, minWidth: 0, height: 32, padding: "0 9px", border: "1px solid rgba(255,255,255,.08)", borderRadius: 6, background: "rgba(255,255,255,.04)", color: "#e8e6e1", outline: "none" }}
        />
        <button type="button" onClick={add} title="添加任务" aria-label="添加任务" style={{ width: 32, height: 32, display: "grid", placeItems: "center", borderRadius: 6, border: "1px solid rgba(93,175,184,.2)", background: "rgba(93,175,184,.1)", color: "#5dafb8", cursor: "pointer" }}><I.Plus /></button>
      </div>
      <div style={{ overflowY: "auto", minHeight: 0 }}>
        {tasks.filter((task) => task.status !== "archived" && task.status !== "cancelled").map((task) => {
          const done = task.status === "done";
          return (
            <div key={task.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "8px 0", borderTop: "1px solid rgba(255,255,255,.05)" }}>
              <button type="button" onClick={() => complete(task)} title={done ? "重新打开" : "完成任务"} aria-label={done ? `重新打开 ${task.title}` : `完成 ${task.title}`} style={{ width: 18, height: 18, marginTop: 1, borderRadius: 4, border: `1px solid ${done ? "#5dafb8" : "rgba(255,255,255,.2)"}`, background: done ? "#5dafb8" : "transparent", color: "white", padding: 1, display: "grid", placeItems: "center", cursor: "pointer", flexShrink: 0 }}>{done && <I.Check />}</button>
              <div style={{ minWidth: 0 }}>
                <p style={{ margin: 0, color: done ? "rgba(232,230,225,.35)" : "rgba(232,230,225,.76)", fontSize: 11.5, lineHeight: 1.45, textDecoration: done ? "line-through" : "none", overflowWrap: "anywhere" }}>{task.title}</p>
                {task.dueAt && <time style={{ fontSize: 9.5, color: "rgba(232,230,225,.3)" }}>{String(task.dueAt).slice(0, 10)}</time>}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
