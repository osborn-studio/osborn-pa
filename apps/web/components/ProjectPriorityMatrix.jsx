'use client';

import { useEffect, useMemo, useRef, useState } from "react";
import { I, ld, sv } from "./lib";
import GanttView from "./GanttView";
import MilestoneView from "./MilestoneView";
import {
  PROJECT_PRIORITY_STORAGE_KEY,
  QUADRANTS,
  buildDefaultProjectPriorityItems,
  enrichProjectPriorityItem,
  sortProjectPriorityItems,
} from "./project-priority";

const AXIS_PAD = 28;

function tierColor(tier) {
  if (tier === "P0") return "#e07c6f";
  if (tier === "P1") return "#5dafb8";
  if (tier === "P2") return "#e8a93e";
  return "#8b95a1";
}

function nextReviewLabel(value) {
  if (!value) return "未设";
  const d = new Date(`${value}T00:00:00+08:00`);
  if (Number.isNaN(d.getTime())) return "未设";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function coordinateFromPointer(event, rect) {
  const x = ((event.clientX - rect.left - AXIS_PAD) / Math.max(1, rect.width - AXIS_PAD * 2)) * 100;
  const y = 100 - ((event.clientY - rect.top - AXIS_PAD) / Math.max(1, rect.height - AXIS_PAD * 2)) * 100;
  return {
    urgencyManual: Math.max(0, Math.min(100, Math.round(x))),
    importanceManual: Math.max(0, Math.min(100, Math.round(y))),
  };
}

function ProjectChip({ item, selected, onSelect, onPointerDown }) {
  const left = `${AXIS_PAD + (item.urgencyManual / 100) * (100 - AXIS_PAD * 2 / 6)}%`;
  const top = `${AXIS_PAD / 6 + ((100 - item.importanceManual) / 100) * (100 - AXIS_PAD * 2 / 6)}%`;
  return (
    <button
      type="button"
      onPointerDown={onPointerDown}
      onClick={onSelect}
      style={{
        position: "absolute",
        left,
        top,
        transform: "translate(-50%, -50%)",
        minWidth: 104,
        maxWidth: 168,
        padding: "7px 9px",
        borderRadius: 8,
        border: selected ? "1px solid var(--primary)" : "1px solid rgba(255,255,255,.12)",
        background: selected ? "rgba(93,175,184,.22)" : "rgba(18,28,42,.92)",
        color: "var(--text)",
        cursor: "grab",
        boxShadow: "0 10px 24px rgba(0,0,0,.24)",
        textAlign: "left",
        touchAction: "none",
        zIndex: selected ? 4 : 3,
      }}
      aria-label={`移动项目 ${item.title}`}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <span style={{ width: 7, height: 7, borderRadius: 2, background: tierColor(item.priorityTier), flexShrink: 0 }} />
        <span style={{ fontSize: 11.5, fontWeight: 650, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.title}</span>
      </span>
      <span style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 4, fontSize: 9.5, color: "rgba(232,230,225,.48)" }}>
        <span>{item.priorityTier}</span>
        <span>{item.priorityScore}</span>
      </span>
    </button>
  );
}

function ProjectTable({ items, selectedId, onSelect }) {
  return (
    <div style={{ overflowX: "auto", borderTop: "1px solid rgba(255,255,255,.06)" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
        <thead>
          <tr style={{ color: "rgba(232,230,225,.42)", fontSize: 10, textTransform: "uppercase", letterSpacing: ".3px" }}>
            {["项目", "重要性", "紧急性", "优先级", "象限", "下次复盘", "动作"].map(h => (
              <th key={h} style={{ textAlign: "left", padding: "10px 12px", borderBottom: "1px solid rgba(255,255,255,.06)", fontWeight: 650 }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map(item => {
            const quadrant = QUADRANTS[item.quadrant];
            return (
              <tr
                key={item.id}
                onClick={() => onSelect(item.id)}
                style={{
                  background: item.id === selectedId ? "rgba(93,175,184,.08)" : "transparent",
                  cursor: "pointer",
                  borderBottom: "1px solid rgba(255,255,255,.035)",
                }}
              >
                <td style={{ padding: "10px 12px", color: "var(--text)", fontSize: 12, fontWeight: 600 }}>{item.title}</td>
                <td style={{ padding: "10px 12px", color: "rgba(232,230,225,.7)", fontSize: 12 }}>{item.importanceManual}</td>
                <td style={{ padding: "10px 12px", color: "rgba(232,230,225,.7)", fontSize: 12 }}>{item.dynamicUrgency}</td>
                <td style={{ padding: "10px 12px" }}><span style={{ color: tierColor(item.priorityTier), fontSize: 12, fontWeight: 750 }}>{item.priorityTier}</span></td>
                <td style={{ padding: "10px 12px", color: quadrant.color, fontSize: 12 }}>{quadrant.label}</td>
                <td style={{ padding: "10px 12px", color: "rgba(232,230,225,.58)", fontSize: 12 }}>{nextReviewLabel(item.nextReviewAt)}</td>
                <td style={{ padding: "10px 12px", color: "rgba(232,230,225,.58)", fontSize: 12 }}>{quadrant.action}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DetailsPanel({ item, onUpdate, onArchive }) {
  if (!item) {
    return (
      <aside style={styles.detailPanel}>
        <h3 style={styles.panelTitle}>项目详情</h3>
        <p style={styles.muted}>选择一个项目，查看优先级解释、利益相关人和复盘节奏。</p>
      </aside>
    );
  }
  const quadrant = QUADRANTS[item.quadrant];
  return (
    <aside style={styles.detailPanel}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
        <div>
          <h3 style={styles.panelTitle}>{item.title}</h3>
          <p style={{ ...styles.muted, marginTop: 4 }}>{quadrant.label} · {quadrant.action}</p>
        </div>
        <span style={{ color: tierColor(item.priorityTier), fontWeight: 800, fontSize: 18 }}>{item.priorityTier}</span>
      </div>

      <div style={styles.metricGrid}>
        <Metric label="重要性" value={item.importanceManual} />
        <Metric label="动态紧急性" value={item.dynamicUrgency} />
        <Metric label="利益相关人热度" value={item.stakeholderHeat} />
        <Metric label="评分" value={item.priorityScore} />
      </div>

      <label style={styles.label}>下次复盘</label>
      <input
        type="date"
        value={item.nextReviewAt || ""}
        onChange={e => onUpdate(item.id, { nextReviewAt: e.target.value })}
        style={styles.input}
      />

      <label style={styles.label}>状态</label>
      <select value={item.status} onChange={e => onUpdate(item.id, { status: e.target.value })} style={styles.input}>
        <option value="active">active</option>
        <option value="watch">watch</option>
        <option value="parked">parked</option>
        <option value="archived">archived</option>
      </select>

      <div style={{ marginTop: 14 }}>
        <h4 style={styles.subTitle}>判断依据</h4>
        <p style={styles.reason}>{item.importanceRationale || "尚未记录重要性依据。"}</p>
        <p style={styles.reason}>{item.urgencyRationale || "尚未记录紧急性依据。"}</p>
      </div>

      <div style={{ marginTop: 14 }}>
        <h4 style={styles.subTitle}>利益相关人</h4>
        {(item.stakeholders || []).map(s => (
          <div key={`${item.id}-${s.name}`} style={styles.stakeholderRow}>
            <span>{s.name}</span>
            <span style={{ color: s.sentiment === "blocked" ? "#e07c6f" : "rgba(232,230,225,.48)" }}>{s.role || s.sentiment || "stakeholder"}</span>
          </div>
        ))}
      </div>

      <button type="button" onClick={() => onArchive(item.id)} style={styles.archiveButton}>
        <I.Archive /> 暂缓/归档
      </button>
    </aside>
  );
}

function Metric({ label, value }) {
  return (
    <div style={styles.metric}>
      <span style={{ fontSize: 10, color: "rgba(232,230,225,.42)" }}>{label}</span>
      <strong style={{ fontSize: 16, color: "var(--text)" }}>{value}</strong>
    </div>
  );
}

export default function ProjectPriorityMatrix() {
  const [mode, setMode] = useState("matrix");
  const [items, setItems] = useState([]);
  const [title, setTitle] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const [draggingId, setDraggingId] = useState(null);
  const matrixRef = useRef(null);

  useEffect(() => {
    let mounted = true;
    ld(PROJECT_PRIORITY_STORAGE_KEY, null).then(saved => {
      if (!mounted) return;
      const next = Array.isArray(saved) && saved.length > 0 ? saved : buildDefaultProjectPriorityItems();
      setItems(next);
      setSelectedId(next[0]?.id || null);
    });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (items.length) sv(PROJECT_PRIORITY_STORAGE_KEY, items);
  }, [items]);

  const enriched = useMemo(() => sortProjectPriorityItems(items), [items]);
  const selected = enriched.find(item => item.id === selectedId) || enriched[0];

  const addProject = event => {
    event.preventDefault();
    const clean = title.trim();
    if (!clean) return;
    const next = {
      id: `proj-${Date.now()}`,
      title: clean,
      status: "active",
      importanceManual: 62,
      urgencyManual: 38,
      nextReviewAt: "",
      reviewCadenceDays: 7,
      stakeholders: [],
      importanceRationale: "手动新增，等待下一次复盘补充判断依据。",
      urgencyRationale: "默认不让新项目自动变成紧急事项。",
    };
    setItems(prev => [next, ...prev]);
    setSelectedId(next.id);
    setTitle("");
  };

  const updateItem = (id, patch) => setItems(prev => prev.map(item => item.id === id ? { ...item, ...patch } : item));
  const archiveItem = id => updateItem(id, { status: "archived", urgencyManual: 10 });

  const beginDrag = (event, id) => {
    event.preventDefault();
    setDraggingId(id);
    setSelectedId(id);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  useEffect(() => {
    if (!draggingId) return undefined;
    const move = event => {
      const rect = matrixRef.current?.getBoundingClientRect();
      if (!rect) return;
      updateItem(draggingId, coordinateFromPointer(event, rect));
    };
    const up = () => setDraggingId(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [draggingId]);

  if (mode === "timeline") {
    return (
      <div>
        <ProjectModeHeader mode={mode} setMode={setMode} />
        <GanttView />
        <MilestoneView />
      </div>
    );
  }

  return (
    <section style={styles.root}>
      <ProjectModeHeader mode={mode} setMode={setMode} />
      <div style={styles.hero}>
        <div>
          <h2 style={styles.title}>要事矩阵</h2>
          <p style={styles.subtitle}>按重要性与紧急性判断项目组合，把执行细节留给目标、日程和后续 Agent。</p>
        </div>
        <form onSubmit={addProject} style={styles.addForm}>
          <input value={title} onChange={e => setTitle(e.target.value)} placeholder="输入项目名称" style={styles.addInput} />
          <button type="submit" style={styles.addButton}><I.Plus /> 添加</button>
        </form>
      </div>

      <div style={styles.layout}>
        <div style={styles.mainColumn}>
          <div ref={matrixRef} style={styles.matrix} aria-label="项目重要性紧急性矩阵">
            <div style={styles.quadrantTopLeft}><strong>战略推进</strong><span>重要 / 不紧急</span></div>
            <div style={styles.quadrantTopRight}><strong>立即处理</strong><span>重要 / 紧急</span></div>
            <div style={styles.quadrantBottomLeft}><strong>暂缓观察</strong><span>不重要 / 不紧急</span></div>
            <div style={styles.quadrantBottomRight}><strong>控制噪音</strong><span>不重要 / 紧急</span></div>
            <div style={styles.axisY}>重要性</div>
            <div style={styles.axisX}>紧急性</div>
            {enriched.filter(item => item.status !== "archived").map(item => (
              <ProjectChip
                key={item.id}
                item={item}
                selected={item.id === selected?.id}
                onSelect={() => setSelectedId(item.id)}
                onPointerDown={event => beginDrag(event, item.id)}
              />
            ))}
          </div>
          <ProjectTable items={enriched} selectedId={selected?.id} onSelect={setSelectedId} />
        </div>
        <DetailsPanel item={selected} onUpdate={updateItem} onArchive={archiveItem} />
      </div>
    </section>
  );
}

function ProjectModeHeader({ mode, setMode }) {
  return (
    <div style={styles.modeHeader}>
      <button type="button" onClick={() => setMode("matrix")} style={{ ...styles.modeButton, ...(mode === "matrix" ? styles.modeButtonActive : {}) }}>
        要事矩阵
      </button>
      <button type="button" onClick={() => setMode("timeline")} style={{ ...styles.modeButton, ...(mode === "timeline" ? styles.modeButtonActive : {}) }}>
        时间线
      </button>
    </div>
  );
}

const styles = {
  root: { padding: "0 12px 18px" },
  modeHeader: { display: "flex", gap: 6, padding: "10px 4px 8px", borderBottom: "1px solid rgba(255,255,255,.05)" },
  modeButton: { padding: "6px 10px", borderRadius: 7, border: "1px solid rgba(255,255,255,.08)", background: "rgba(255,255,255,.03)", color: "rgba(232,230,225,.58)", cursor: "pointer", fontSize: 12 },
  modeButtonActive: { background: "rgba(93,175,184,.16)", color: "var(--primary)", borderColor: "rgba(93,175,184,.26)" },
  hero: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 14, padding: "14px 4px 12px", flexWrap: "wrap" },
  title: { margin: 0, fontSize: 18, fontWeight: 760, color: "var(--text)", fontFamily: "var(--font-display)" },
  subtitle: { margin: "5px 0 0", fontSize: 12, color: "rgba(232,230,225,.48)", maxWidth: 560, lineHeight: 1.5 },
  addForm: { display: "flex", gap: 8, minWidth: 300 },
  addInput: { flex: 1, minWidth: 0, padding: "8px 10px", borderRadius: 7, border: "1px solid var(--border)", background: "rgba(13,20,32,.72)", color: "var(--text)", outline: "none", fontSize: 12 },
  addButton: { display: "flex", alignItems: "center", gap: 5, padding: "8px 11px", borderRadius: 7, border: "none", background: "var(--primary)", color: "#08121f", fontWeight: 700, cursor: "pointer", fontSize: 12 },
  layout: { display: "grid", gridTemplateColumns: "minmax(0, 1fr) 300px", gap: 12, alignItems: "start" },
  mainColumn: { minWidth: 0, border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, overflow: "hidden", background: "rgba(13,20,32,.5)" },
  matrix: { position: "relative", minHeight: 420, overflow: "hidden", background: "linear-gradient(90deg, transparent calc(50% - .5px), rgba(255,255,255,.12) calc(50% - .5px), rgba(255,255,255,.12) calc(50% + .5px), transparent calc(50% + .5px)), linear-gradient(0deg, transparent calc(50% - .5px), rgba(255,255,255,.12) calc(50% - .5px), rgba(255,255,255,.12) calc(50% + .5px), transparent calc(50% + .5px)), rgba(9,15,24,.55)" },
  quadrantTopLeft: { position: "absolute", left: 42, top: 24, display: "flex", flexDirection: "column", gap: 2, color: "rgba(93,175,184,.78)", fontSize: 12 },
  quadrantTopRight: { position: "absolute", right: 42, top: 24, display: "flex", flexDirection: "column", gap: 2, color: "rgba(224,124,111,.82)", fontSize: 12, textAlign: "right" },
  quadrantBottomLeft: { position: "absolute", left: 42, bottom: 30, display: "flex", flexDirection: "column", gap: 2, color: "rgba(139,149,161,.72)", fontSize: 12 },
  quadrantBottomRight: { position: "absolute", right: 42, bottom: 30, display: "flex", flexDirection: "column", gap: 2, color: "rgba(232,169,62,.82)", fontSize: 12, textAlign: "right" },
  axisY: { position: "absolute", left: 10, top: "50%", transform: "translateY(-50%) rotate(-90deg)", color: "rgba(232,230,225,.35)", fontSize: 10, letterSpacing: ".5px" },
  axisX: { position: "absolute", left: "50%", bottom: 8, transform: "translateX(-50%)", color: "rgba(232,230,225,.35)", fontSize: 10, letterSpacing: ".5px" },
  detailPanel: { border: "1px solid rgba(255,255,255,.07)", borderRadius: 8, background: "rgba(13,20,32,.64)", padding: 14, minHeight: 420, position: "sticky", top: 8 },
  panelTitle: { margin: 0, fontSize: 14, color: "var(--text)", lineHeight: 1.35 },
  muted: { margin: 0, fontSize: 11, color: "rgba(232,230,225,.46)", lineHeight: 1.5 },
  metricGrid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 14, marginBottom: 12 },
  metric: { border: "1px solid rgba(255,255,255,.06)", borderRadius: 7, padding: "8px 9px", background: "rgba(255,255,255,.025)", display: "flex", flexDirection: "column", gap: 4 },
  label: { display: "block", color: "rgba(232,230,225,.44)", fontSize: 10, margin: "10px 0 4px" },
  input: { width: "100%", boxSizing: "border-box", padding: "7px 8px", borderRadius: 6, border: "1px solid rgba(255,255,255,.08)", background: "rgba(9,15,24,.8)", color: "var(--text)", fontSize: 12 },
  subTitle: { margin: "0 0 6px", color: "rgba(232,230,225,.7)", fontSize: 11, fontWeight: 700 },
  reason: { margin: "0 0 6px", color: "rgba(232,230,225,.5)", fontSize: 11.5, lineHeight: 1.5 },
  stakeholderRow: { display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 0", color: "rgba(232,230,225,.72)", fontSize: 11, borderBottom: "1px solid rgba(255,255,255,.035)" },
  archiveButton: { marginTop: 14, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, width: "100%", padding: "8px 10px", borderRadius: 7, border: "1px solid rgba(255,255,255,.08)", background: "rgba(255,255,255,.035)", color: "rgba(232,230,225,.62)", cursor: "pointer", fontSize: 12 },
};
