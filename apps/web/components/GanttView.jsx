'use client';
// GanttView.jsx — 甘特图：可编辑负责人、今日线自动移动、过期灰化、导出PNG/PDF
// Text measurement powered by @chenglou/pretext for precise SVG label positioning
import { useState, useRef, useCallback, useMemo } from "react";
import { prepare, layout } from '@chenglou/pretext';
import { I, DD } from "./lib";
import PROJ_DATA from "../data/projects.json";

const ALL_T = PROJ_DATA.phases.flatMap(p => p.tasks.map(t => ({ ...t, pc: p.color, pn: p.name })));
const T_MAP = Object.fromEntries(ALL_T.map(t => [t.id, t]));
const MST   = ALL_T.filter(t => t.milestone);
const PS    = DD.parse(PROJ_DATA.start);
const PE    = DD.parse(PROJ_DATA.end);
const TD    = DD.diff(PS, PE);
const isPast = t => DD.parse(t.end) < new Date();

// Measure the minimum width for text to render on a single line using Pretext.
// Uses binary search to find the tightest bounding width where lineCount === 1.
// Lazy-initialized to avoid SSR crash (no OffscreenCanvas on server).
function textWidth(text, font) {
  if (typeof window === "undefined") return text.length * 8; // SSR fallback
  const prepared = prepare(text, font);
  let lo = 0, hi = text.length * 20;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (layout(prepared, mid, 20).lineCount <= 1) hi = mid;
    else lo = mid;
  }
  return Math.ceil(hi);
}

// Lazy: measured on first client render
const TODAY_LABEL = "今天";
let _todayLabelWidth = null;
function getTodayLabelWidth() {
  if (_todayLabelWidth === null) _todayLabelWidth = textWidth(TODAY_LABEL, '700 8px system-ui, sans-serif');
  return _todayLabelWidth;
}

export default function GanttView() {
  const [collapsed,    setCollapsed]    = useState({});
  const [hovered,      setHovered]      = useState(null);
  const [selected,     setSelected]     = useState(null);
  const [zoom,         setZoom]         = useState(5);
  const [showCrit,     setShowCrit]     = useState(true);
  const [ownerEdits,   setOwnerEdits]   = useState({});
  const [editingOwner, setEditingOwner] = useState(null);
  const ganttRef = useRef(null);

  const vis = [];
  PROJ_DATA.phases.forEach(p => {
    vis.push({ type: "phase", phase: p });
    if (!collapsed[p.id]) p.tasks.forEach(t => vis.push({ type: "task", task: { ...t, pc: p.color } }));
  });

  const RH = 30; const dw = zoom; const cW = TD * dw; const cH = vis.length * RH;
  const months = [];
  let cur = new Date(PS); cur.setDate(1);
  if (cur < PS) cur.setMonth(cur.getMonth() + 1);
  while (cur <= PE) { months.push({ d: new Date(cur), x: DD.diff(PS, cur) * dw }); cur.setMonth(cur.getMonth() + 1); }
  const todayX    = DD.diff(PS, new Date()) * dw;
  const showToday = new Date() >= PS && new Date() <= PE;

  // Pre-compute month label widths for proper spacing
  const monthLabelWidths = useMemo(() => {
    return months.map(m => {
      const label = `${m.d.getMonth() + 1}月`;
      return textWidth(label, '600 10px system-ui, sans-serif');
    });
  }, [months]);

  // Pre-compute all milestone label widths for overlap avoidance
  const milestoneLabelWidths = useMemo(() => {
    const widths = {};
    vis.forEach(item => {
      if (item.type === 'task' && item.task.milestone) {
        const t = item.task;
        const label = `${t.ml} ${DD.short(DD.parse(t.end))}`;
        widths[t.id] = textWidth(label, '600 8px system-ui, sans-serif');
      }
    });
    return widths;
  }, [vis]);

  // 2026-05-16 (design doc 31, bug-3) — defensive: tasks missing `owner`
  // used to throw "Cannot read properties of undefined (reading 'split')".
  // The ErrorBoundary around <GanttView /><MilestoneView /> would catch it
  // but the cleaner fix is to never throw in the first place.
  const ownerOf = t => ownerEdits[t.id] || (t.owner || "").split("/")[0] || "";
  const saveOwner = useCallback((id, val) => {
    setOwnerEdits(p => ({ ...p, [id]: val.trim() || (T_MAP[id]?.owner || "").split("/")[0] || "" }));
    setEditingOwner(null);
  }, []);

  const expandForCapture = () => {
    const el = ganttRef.current;
    // Collect all overflow/height-clipped descendants and save their styles
    const nodes = [el, ...el.querySelectorAll("*")];
    const saved = nodes.map(n => {
      const s = n.style;
      return { overflow: s.overflow, overflowX: s.overflowX, overflowY: s.overflowY, height: s.height, maxHeight: s.maxHeight };
    });
    nodes.forEach(n => {
      n.style.overflow = "visible";
      n.style.overflowX = "visible";
      n.style.overflowY = "visible";
      n.style.maxHeight = "none";
      if (n === el) n.style.height = "auto";
    });
    return () => nodes.forEach((n, i) => {
      n.style.overflow  = saved[i].overflow;
      n.style.overflowX = saved[i].overflowX;
      n.style.overflowY = saved[i].overflowY;
      n.style.height    = saved[i].height;
      n.style.maxHeight = saved[i].maxHeight;
    });
  };

  // 精确内容尺寸：左列240 + SVG实际宽，不依赖容器scrollWidth
  const contentW = 240 + cW + 64;
  const contentH = cH + 62; // SVG高 + 顶部header行22px

  const exportPNG = async () => {
    const { default: html2canvas } = await import("html2canvas");
    const restore = expandForCapture();
    try {
      const canvas = await html2canvas(ganttRef.current, {
        backgroundColor: "var(--bg-0)", scale: 2, useCORS: true,
        scrollX: 0, scrollY: 0, width: contentW, height: contentH,
        windowWidth: contentW, windowHeight: contentH,
      });
      const a = document.createElement("a");
      a.download = "OSBORN-甘特图.png";
      a.href = canvas.toDataURL("image/png");
      a.click();
    } finally { restore(); }
  };

  const exportPDF = async () => {
    const { default: html2canvas } = await import("html2canvas");
    const { jsPDF } = await import("jspdf");
    const restore = expandForCapture();
    try {
      const canvas = await html2canvas(ganttRef.current, {
        backgroundColor: "var(--bg-0)", scale: 1.5, useCORS: true,
        scrollX: 0, scrollY: 0, width: contentW, height: contentH,
        windowWidth: contentW, windowHeight: contentH,
      });
      const w = canvas.width; const h = canvas.height;
      const pdf = new jsPDF({ orientation: w > h ? "landscape" : "portrait", unit: "px", format: [w, h] });
      pdf.setFillColor(15, 25, 35);
      pdf.rect(0, 0, w, h, "F");
      pdf.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, w, h);
      pdf.save("OSBORN-甘特图.pdf");
    } finally { restore(); }
  };

  const btnStyle = { display:"flex",alignItems:"center",gap:4,padding:"4px 10px",background:"rgba(78,205,196,.1)",border:"1px solid rgba(78,205,196,.2)",borderRadius:6,color:"var(--primary)",fontSize:11,cursor:"pointer",fontWeight:500 };

  return (
    <div style={{ padding: 0 }}>
      <div style={{ padding: "12px 16px 6px" }}>
        <h2 style={{ fontSize:14,fontWeight:700,margin:0,color:"var(--text)" }}>{PROJ_DATA.name}</h2>
        <p style={{ margin:"3px 0 0",fontSize:11,color:"rgba(232,230,225,.4)" }}>{PROJ_DATA.start} → {PROJ_DATA.end} · {PROJ_DATA.budget}</p>
      </div>

      {/* 工具栏 */}
      <div style={{ display:"flex",justifyContent:"space-between",alignItems:"center",padding:"6px 16px",borderBottom:"1px solid rgba(255,255,255,.04)",flexWrap:"wrap",gap:6 }}>
        <div style={{ display:"flex",alignItems:"center",gap:12 }}>
          <div style={{ display:"flex",alignItems:"center",gap:6 }}>
            <span style={{ fontSize:11,color:"rgba(232,230,225,.4)" }}>缩放</span>
            <input type="range" min={2} max={12} value={zoom} onChange={e => setZoom(+e.target.value)} style={{ width:70,accentColor:"var(--primary)" }}/>
          </div>
          <label style={{ fontSize:11,color:"rgba(232,230,225,.4)",display:"flex",alignItems:"center",gap:4,cursor:"pointer" }}>
            <input type="checkbox" checked={showCrit} onChange={() => setShowCrit(!showCrit)}/> 关键路径
          </label>
        </div>
        <div style={{ display:"flex",gap:6 }}>
          <button style={btnStyle} onClick={exportPNG}>📷 导出图片</button>
          <button style={btnStyle} onClick={exportPDF}>📄 导出PDF</button>
        </div>
      </div>

      {/* 里程碑快捷栏 */}
      <div style={{ display:"flex",gap:8,padding:"8px 16px",overflowX:"auto",borderBottom:"1px solid rgba(255,255,255,.04)" }}>
        {MST.map(m => (
          <div key={m.id} style={{ display:"flex",alignItems:"center",gap:4,fontSize:10,color:"rgba(232,230,225,.6)",padding:"3px 8px",background:"rgba(255,255,255,.03)",borderRadius:5,border:"1px solid rgba(255,255,255,.05)",whiteSpace:"nowrap",cursor:"pointer",flexShrink:0 }} onClick={() => setSelected(m.id)}>
            <span style={{ color:m.crit?"#e85d5d":"#e8a93e" }}><I.Diamond/></span>{m.ml}<span style={{ color:"rgba(232,230,225,.3)" }}>{DD.short(DD.parse(m.end))}</span>
          </div>
        ))}
      </div>

      {/* 图表区（截图范围）*/}
      <div ref={ganttRef} style={{ display:"flex",height:"calc(100vh - 290px)",overflow:"hidden",background:"var(--bg-0)" }}>
        {/* 左列：任务列表 */}
        <div style={{ width:240,minWidth:240,flexShrink:0,borderRight:"1px solid rgba(255,255,255,.06)",overflowY:"auto" }}>
          <div style={{ display:"flex",padding:"0 10px",height:22,alignItems:"center",fontSize:9,color:"rgba(232,230,225,.3)",fontWeight:600,borderBottom:"1px solid rgba(255,255,255,.03)" }}>
            <span style={{ flex:1 }}>任务</span>
            <span style={{ width:45,textAlign:"center" }}>负责人</span>
            <span style={{ width:35,textAlign:"center" }}>天</span>
          </div>
          {vis.map((item, i) => {
            if (item.type === "phase") {
              const p = item.phase;
              return (
                <div key={p.id} style={{ display:"flex",alignItems:"center",gap:5,padding:"0 10px",height:RH,cursor:"pointer",background:"rgba(255,255,255,.015)",borderBottom:"1px solid rgba(255,255,255,.02)" }}
                  onClick={() => setCollapsed(pr => ({ ...pr, [p.id]: !pr[p.id] }))}>
                  <I.ChevD open={!collapsed[p.id]}/>
                  <div style={{ width:7,height:7,borderRadius:2,background:p.color }}/>
                  <span style={{ fontSize:11,fontWeight:600,color:"rgba(232,230,225,.7)" }}>{p.name}</span>
                  <span style={{ fontSize:9,color:"rgba(232,230,225,.3)",background:"rgba(255,255,255,.05)",borderRadius:6,padding:"0 4px" }}>{p.tasks.length}</span>
                </div>
              );
            }
            const t = item.task;
            const days = DD.diff(DD.parse(t.start), DD.parse(t.end));
            const past = isPast(t);
            return (
              <div key={t.id} style={{ display:"flex",alignItems:"center",padding:"0 10px 0 24px",height:RH,cursor:"pointer",background:selected===t.id?"rgba(78,205,196,.08)":"transparent",borderBottom:"1px solid rgba(255,255,255,.01)",opacity:past?0.45:1 }}
                onClick={() => setSelected(t.id === selected ? null : t.id)}
                onMouseEnter={() => setHovered(t.id)} onMouseLeave={() => setHovered(null)}>
                <div style={{ flex:1,display:"flex",alignItems:"center",gap:4,overflow:"hidden" }}>
                  {t.milestone && <span style={{ color:"#e8a93e",flexShrink:0 }}><I.Diamond/></span>}
                  <span style={{ fontSize:11,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",color:t.crit&&showCrit?"#e85d5d":"var(--text)" }}>{t.name}</span>
                </div>
                {/* 负责人（可点击编辑）*/}
                <div style={{ width:45,textAlign:"center",flexShrink:0 }} onClick={e => { e.stopPropagation(); setEditingOwner(t.id); }}>
                  {editingOwner === t.id
                    ? <input autoFocus style={{ width:43,fontSize:9,background:"rgba(255,255,255,.08)",border:"1px solid var(--primary)",borderRadius:3,color:"var(--text)",padding:"1px 3px",textAlign:"center" }}
                        defaultValue={ownerOf(t)}
                        onBlur={e => saveOwner(t.id, e.target.value)}
                        onKeyDown={e => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") setEditingOwner(null); }}/>
                    : <span style={{ fontSize:9,color:"rgba(78,205,196,.7)",cursor:"text",borderBottom:"1px dashed rgba(78,205,196,.3)" }} title="点击编辑">{ownerOf(t)}</span>
                  }
                </div>
                <span style={{ width:35,fontSize:9,color:"rgba(232,230,225,.3)",textAlign:"center",flexShrink:0 }}>{days}</span>
              </div>
            );
          })}
        </div>

        {/* 右侧 SVG */}
        <div style={{ flex:1,overflowX:"auto",overflowY:"auto" }}>
          <svg width={cW + 60} height={cH + 40} style={{ display:"block" }}>
            {/* 过期区域底色 */}
            {showToday && todayX > 0 && <rect x={0} y={0} width={Math.min(todayX, cW + 60)} height={cH + 40} fill="rgba(0,0,0,.2)"/>}
            {/* 月份网格 — use measured label widths for positioning awareness */}
            {months.map((m, i) => {
              const label = `${m.d.getMonth() + 1}月`;
              const labelW = monthLabelWidths[i] || 30;
              // Check if the "今天" label would overlap with this month label
              const todayOverlap = showToday && todayX > m.x + 6 && todayX < m.x + 6 + labelW + getTodayLabelWidth() + 8;
              return (
                <g key={i}>
                  <line x1={m.x} y1={0} x2={m.x} y2={cH+40} stroke="rgba(255,255,255,.07)" strokeWidth={1}/>
                  <text x={m.x+6} y={14} fill="rgba(232,230,225,.45)" fontSize={10} fontWeight={600} opacity={todayOverlap ? 0.2 : 1}>{label}</text>
                </g>
              );
            })}
            {/* 今日线（随日期自动移动）*/}
            {showToday && <>
              <line x1={todayX} y1={0} x2={todayX} y2={cH+40} stroke="var(--primary)" strokeWidth={1.5} strokeDasharray="4 3" opacity={.9}/>
              <text x={todayX+3} y={12} fill="var(--primary)" fontSize={8} fontWeight={700}>{TODAY_LABEL}</text>
            </>}
            {/* 依赖箭头 */}
            {vis.map((item, i) => {
              if (item.type !== "task") return null;
              const t = item.task;
              return (t.deps || []).map(dId => {
                const di = vis.findIndex(v => v.type === "task" && v.task.id === dId);
                if (di < 0) return null;
                const dt = T_MAP[dId]; if (!dt) return null;
                const fx = DD.diff(PS, DD.parse(dt.end)) * dw; const fy = (di+.5)*RH+20;
                const tx = DD.diff(PS, DD.parse(t.start)) * dw; const ty = (i+.5)*RH+20;
                const mx = Math.max(fx+6, tx-6);
                return <path key={dId+"-"+t.id} d={`M${fx},${fy}L${mx},${fy}L${mx},${ty}L${tx},${ty}`} fill="none" stroke={t.crit&&showCrit?"rgba(232,93,93,.25)":"rgba(255,255,255,.08)"} strokeWidth={1}/>;
              });
            })}
            {/* 任务条 */}
            {vis.map((item, i) => {
              const y = i * RH + 20;
              if (item.type === "phase") {
                const p = item.phase;
                const ps = DD.parse(p.tasks[0].start); const pe = DD.parse(p.tasks[p.tasks.length-1].end);
                const x = DD.diff(PS, ps)*dw; const w = DD.diff(ps,pe)*dw;
                return <g key={p.id}><rect x={x} y={y+9} width={Math.max(w,4)} height={7} rx={2} fill={p.color} opacity={.25}/><rect x={x} y={y+7} width={3} height={11} rx={1} fill={p.color} opacity={.4}/><rect x={x+Math.max(w,4)-3} y={y+7} width={3} height={11} rx={1} fill={p.color} opacity={.4}/></g>;
              }
              const t = item.task;
              const ts = DD.parse(t.start); const te = DD.parse(t.end);
              const x = DD.diff(PS,ts)*dw; const w = Math.max(DD.diff(ts,te)*dw, 4);
              const isC = t.crit&&showCrit; const isSel = selected===t.id; const isH = hovered===t.id;
              const past = isPast(t);
              if (t.milestone) {
                const mlLabelW = milestoneLabelWidths[t.id] || 60;
                // Find the next task bar's start x to check for overlap
                const nextTaskItem = vis.slice(i + 1).find(v => v.type === 'task');
                const nextX = nextTaskItem ? DD.diff(PS, DD.parse(nextTaskItem.task.start)) * dw : Infinity;
                const labelX = x + w + 10;
                const labelFits = (labelX + mlLabelW + 4) < nextX;
                return (
                  <g key={t.id}>
                    <rect x={x} y={y+8} width={w} height={13} rx={3} fill={past?"rgba(80,80,80,.15)":isC?"rgba(232,93,93,.18)":`${t.pc}22`} stroke={isSel?"#fff":"transparent"} strokeWidth={isSel?1.5:0}/>
                    <polygon points={`${x+w},${y+7} ${x+w+6},${y+14.5} ${x+w},${y+22} ${x+w-6},${y+14.5}`} fill={past?"#555":isC?"#e85d5d":"#e8a93e"} opacity={past?.4:.85}/>
                    <text x={labelX} y={y+18} fill={past?"#666":isC?"#e85d5d":"#e8a93e"} fontSize={8} fontWeight={600} opacity={labelFits ? 1 : 0.35}>{t.ml} {DD.short(te)}</text>
                  </g>
                );
              }
              // Measure hover date label width to prevent clipping at SVG edge
              const hoverLabel = `${DD.short(ts)}–${DD.short(te)}`;
              const hoverLabelW = isH && !past ? textWidth(hoverLabel, '400 8px system-ui, sans-serif') : 0;
              const hoverLabelX = x + w + 4;
              const svgRight = cW + 60;
              // If label would clip past SVG right edge, position it to the left of the bar instead
              const hoverClips = (hoverLabelX + hoverLabelW) > svgRight;
              return (
                <g key={t.id} onMouseEnter={()=>setHovered(t.id)} onMouseLeave={()=>setHovered(null)} onClick={()=>setSelected(t.id===selected?null:t.id)} style={{ cursor:"pointer" }}>
                  <rect x={x} y={y+8} width={w} height={13} rx={3}
                    fill={past?"rgba(120,120,120,.18)":isC?"rgba(232,93,93,.22)":`${t.pc}35`}
                    stroke={isSel?"#fff":"transparent"} strokeWidth={isSel?1.5:0}/>
                  {/* 过期任务：灰色斜线纹理 */}
                  {past && <line x1={x} y1={y+8} x2={x+w} y2={y+21} stroke="rgba(255,255,255,.06)" strokeWidth={1}/>}
                  {isH && !past && <text x={hoverClips ? x - hoverLabelW - 4 : hoverLabelX} y={y+18} fill="rgba(232,230,225,.4)" fontSize={8} textAnchor={hoverClips ? "start" : "start"}>{hoverLabel}</text>}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* 任务详情面板 */}
      {selected && T_MAP[selected] && (() => {
        const t = T_MAP[selected];
        const days = DD.diff(DD.parse(t.start), DD.parse(t.end));
        const ph = PROJ_DATA.phases.find(p => p.tasks.some(x => x.id === t.id));
        const past = isPast(t);
        return (
          <div style={{ position:"fixed",bottom:0,left:0,right:0,background:"#1a2a3a",borderTop:"1px solid rgba(255,255,255,.1)",padding:"12px 16px 16px",zIndex:50,boxShadow:"0 -8px 24px rgba(0,0,0,.4)" }}>
            <div style={{ display:"flex",justifyContent:"space-between" }}>
              <div>
                <div style={{ display:"flex",alignItems:"center",gap:5,marginBottom:3 }}>
                  <div style={{ width:7,height:7,borderRadius:3,background:ph?.color }}/>
                  <span style={{ fontSize:10,color:"rgba(232,230,225,.35)" }}>{ph?.name} · {t.id}</span>
                  {past && <span style={{ fontSize:9,color:"#888",background:"rgba(255,255,255,.05)",borderRadius:4,padding:"1px 5px" }}>已过期</span>}
                </div>
                <h3 style={{ fontSize:14,fontWeight:600,margin:0,color:"var(--text)" }}>{t.name}</h3>
              </div>
              <button style={{ background:"none",border:"none",color:"rgba(232,230,225,.35)",fontSize:16,cursor:"pointer" }} onClick={() => setSelected(null)}>✕</button>
            </div>
            <div style={{ display:"flex",flexWrap:"wrap",gap:12,marginTop:8,fontSize:12,color:"rgba(232,230,225,.6)" }}>
              <div><span style={{ fontSize:10,color:"rgba(232,230,225,.3)" }}>开始</span><br/>{t.start}</div>
              <div><span style={{ fontSize:10,color:"rgba(232,230,225,.3)" }}>结束</span><br/>{t.end}</div>
              <div><span style={{ fontSize:10,color:"rgba(232,230,225,.3)" }}>工期</span><br/>{days}天</div>
              <div>
                <span style={{ fontSize:10,color:"rgba(232,230,225,.3)" }}>负责人</span><br/>
                {editingOwner === ("detail-"+t.id)
                  ? <input autoFocus style={{ fontSize:12,background:"rgba(255,255,255,.08)",border:"1px solid var(--primary)",borderRadius:4,color:"var(--text)",padding:"2px 6px" }}
                      defaultValue={ownerOf(t)}
                      onBlur={e => saveOwner(t.id, e.target.value)}
                      onKeyDown={e => { if (e.key === "Enter") e.target.blur(); }}/>
                  : <span style={{ cursor:"text",borderBottom:"1px dashed rgba(78,205,196,.4)",paddingBottom:1 }} onClick={() => setEditingOwner("detail-"+t.id)}>{ownerOf(t)}</span>
                }
              </div>
            </div>
            {t.deps?.length > 0 && <div style={{ marginTop:6,fontSize:11,color:"rgba(232,230,225,.45)" }}>前置：{t.deps.join(", ")}</div>}
            {t.milestone && <div style={{ marginTop:4,fontSize:11,color:"#e8a93e" }}>🚩 里程碑：{t.ml}</div>}
            {t.crit && <div style={{ marginTop:2,fontSize:10,color:"#e85d5d" }}>⚠ 关键路径 — 延误影响全局</div>}
          </div>
        );
      })()}
    </div>
  );
}
