// app-gantt.jsx — 甘特图：可编辑负责人、今日线、过期灰化、导出PNG/PDF（CDN加载）
import { useState, useRef, useCallback, useMemo } from "react";
import { I, DD } from "./app-shell";
import PROJ_DATA from "./data/projects.json";

/* ── Canvas-based text measurement (no npm dependency) ── */
const _measureCanvas = document.createElement('canvas');
const _measureCtx = _measureCanvas.getContext('2d');
function textWidth(text, font) {
  _measureCtx.font = font;
  return Math.ceil(_measureCtx.measureText(text).width);
}

const ALL_T=PROJ_DATA.phases.flatMap(p=>p.tasks.map(t=>({...t,pc:p.color,pn:p.name})));
const T_MAP=Object.fromEntries(ALL_T.map(t=>[t.id,t]));
const MST=ALL_T.filter(t=>t.milestone);
const PS=DD.parse(PROJ_DATA.start);
const PE=DD.parse(PROJ_DATA.end);
const TD=DD.diff(PS,PE);
const isPast=t=>DD.parse(t.end)<new Date();

const loadScript=src=>new Promise((res,rej)=>{
  if(document.querySelector(`script[src="${src}"]`)){res();return;}
  const s=document.createElement("script");s.src=src;s.onload=res;s.onerror=rej;document.head.appendChild(s);
});

/* ── Font constants matching SVG text elements ── */
const FONT_MONTH  = '600 10px sans-serif';
const FONT_TODAY  = '700 8px sans-serif';
const FONT_MS     = '600 8px sans-serif';
const FONT_HOVER  = '8px sans-serif';

/* ── Pre-compute milestone label widths (static data, compute once) ── */
const MS_LABEL_WIDTHS = Object.fromEntries(
  MST.map(t => {
    const te = DD.parse(t.end);
    const label = `${t.ml} ${DD.short(te)}`;
    return [t.id, textWidth(label, FONT_MS)];
  })
);

export default function GanttView(){
  const [collapsed,setCollapsed]=useState({});
  const [hovered,setHovered]=useState(null);
  const [selected,setSelected]=useState(null);
  const [zoom,setZoom]=useState(5);
  const [showCrit,setShowCrit]=useState(true);
  const [ownerEdits,setOwnerEdits]=useState({});
  const [editingOwner,setEditingOwner]=useState(null);
  const ganttRef=useRef(null);

  const vis=[];
  PROJ_DATA.phases.forEach(p=>{vis.push({type:"phase",phase:p});if(!collapsed[p.id])p.tasks.forEach(t=>vis.push({type:"task",task:{...t,pc:p.color}}));});

  const RH=30;const dw=zoom;const cW=TD*dw;const cH=vis.length*RH;
  const months=[];let cur=new Date(PS);cur.setDate(1);if(cur<PS)cur.setMonth(cur.getMonth()+1);
  while(cur<=PE){months.push({d:new Date(cur),x:DD.diff(PS,cur)*dw});cur.setMonth(cur.getMonth()+1);}
  const todayX=DD.diff(PS,new Date())*dw;
  const showToday=new Date()>=PS&&new Date()<=PE;

  const ownerOf=t=>ownerEdits[t.id]||t.owner.split("/")[0];
  const saveOwner=useCallback((id,val)=>{setOwnerEdits(p=>({...p,[id]:val.trim()||T_MAP[id]?.owner.split("/")[0]}));setEditingOwner(null);},[]);

  /* ── Pre-compute month label widths for overlap avoidance ── */
  const monthLabels = useMemo(() =>
    months.map(m => {
      const label = `${m.d.getMonth()+1}月`;
      const w = textWidth(label, FONT_MONTH);
      return { ...m, label, tw: w };
    }),
  [months.length, dw]);

  /* ── "今天" label width ── */
  const todayLabelW = useMemo(() => textWidth('今天', FONT_TODAY), []);

  const contentW=240+cW+64;
  const contentH=cH+62;

  const expandForCapture=()=>{
    const el=ganttRef.current;
    const nodes=[el,...el.querySelectorAll("*")];
    const saved=nodes.map(n=>({overflow:n.style.overflow,overflowX:n.style.overflowX,overflowY:n.style.overflowY,height:n.style.height,maxHeight:n.style.maxHeight}));
    nodes.forEach((n,i)=>{n.style.overflow="visible";n.style.overflowX="visible";n.style.overflowY="visible";n.style.maxHeight="none";if(n===el)n.style.height="auto";});
    return()=>nodes.forEach((n,i)=>{n.style.overflow=saved[i].overflow;n.style.overflowX=saved[i].overflowX;n.style.overflowY=saved[i].overflowY;n.style.height=saved[i].height;n.style.maxHeight=saved[i].maxHeight;});
  };

  const exportPNG=async()=>{
    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js");
    const restore=expandForCapture();
    try{
      const canvas=await window.html2canvas(ganttRef.current,{backgroundColor:"#0f1923",scale:2,useCORS:true,scrollX:0,scrollY:0,width:contentW,height:contentH,windowWidth:contentW,windowHeight:contentH});
      const a=document.createElement("a");a.download="很萌日记-甘特图.png";a.href=canvas.toDataURL("image/png");a.click();
    }finally{restore();}
  };
  const exportPDF=async()=>{
    await Promise.all([
      loadScript("https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"),
      loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"),
    ]);
    const restore=expandForCapture();
    try{
      const canvas=await window.html2canvas(ganttRef.current,{backgroundColor:"#0f1923",scale:1.5,useCORS:true,scrollX:0,scrollY:0,width:contentW,height:contentH,windowWidth:contentW,windowHeight:contentH});
      const w=canvas.width;const h=canvas.height;
      const {jsPDF}=window.jspdf;
      const pdf=new jsPDF({orientation:w>h?"landscape":"portrait",unit:"px",format:[w,h]});
      pdf.setFillColor(15,25,35);pdf.rect(0,0,w,h,"F");
      pdf.addImage(canvas.toDataURL("image/jpeg",.92),"JPEG",0,0,w,h);
      pdf.save("很萌日记-甘特图.pdf");
    }finally{restore();}
  };

  const btnS={display:"flex",alignItems:"center",gap:4,padding:"4px 10px",background:"rgba(93,175,184,.1)",border:"1px solid rgba(93,175,184,.2)",borderRadius:6,color:"#5dafb8",fontSize:11,cursor:"pointer",fontWeight:500};

  return(
    <div style={{padding:0}}>
      <div style={{padding:"12px 16px 6px"}}>
        <h2 style={{fontSize:14,fontWeight:700,margin:0,color:"#e8e6e1"}}>{PROJ_DATA.name}</h2>
        <p style={{margin:"3px 0 0",fontSize:11,color:"rgba(232,230,225,.4)"}}>{PROJ_DATA.start} → {PROJ_DATA.end} · {PROJ_DATA.budget}</p>
      </div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"6px 16px",borderBottom:"1px solid rgba(255,255,255,.04)",flexWrap:"wrap",gap:6}}>
        <div style={{display:"flex",alignItems:"center",gap:12}}>
          <div style={{display:"flex",alignItems:"center",gap:6}}>
            <span style={{fontSize:11,color:"rgba(232,230,225,.4)"}}>缩放</span>
            <input type="range" min={2} max={12} value={zoom} onChange={e=>setZoom(+e.target.value)} style={{width:70,accentColor:"#5dafb8"}}/>
          </div>
          <label style={{fontSize:11,color:"rgba(232,230,225,.4)",display:"flex",alignItems:"center",gap:4,cursor:"pointer"}}>
            <input type="checkbox" checked={showCrit} onChange={()=>setShowCrit(!showCrit)}/> 关键路径
          </label>
        </div>
        <div style={{display:"flex",gap:6}}>
          <button style={btnS} onClick={exportPNG}>📷 导出图片</button>
          <button style={btnS} onClick={exportPDF}>📄 导出PDF</button>
        </div>
      </div>
      <div style={{display:"flex",gap:8,padding:"8px 16px",overflowX:"auto",borderBottom:"1px solid rgba(255,255,255,.04)"}}>
        {MST.map(m=>(
          <div key={m.id} style={{display:"flex",alignItems:"center",gap:4,fontSize:10,color:"rgba(232,230,225,.6)",padding:"3px 8px",background:"rgba(255,255,255,.03)",borderRadius:5,border:"1px solid rgba(255,255,255,.05)",whiteSpace:"nowrap",cursor:"pointer",flexShrink:0}} onClick={()=>setSelected(m.id)}>
            <span style={{color:m.crit?"#e85d5d":"#e8a93e"}}><I.Diamond/></span>{m.ml}<span style={{color:"rgba(232,230,225,.3)"}}>{DD.short(DD.parse(m.end))}</span>
          </div>
        ))}
      </div>
      <div ref={ganttRef} style={{display:"flex",height:"calc(100vh - 290px)",overflow:"hidden",background:"#0f1923"}}>
        {/* 左列：任务列表 */}
        <div style={{width:240,minWidth:240,flexShrink:0,borderRight:"1px solid rgba(255,255,255,.06)",overflowY:"auto"}}>
          <div style={{display:"flex",padding:"0 10px",height:22,alignItems:"center",fontSize:9,color:"rgba(232,230,225,.3)",fontWeight:600,borderBottom:"1px solid rgba(255,255,255,.03)"}}>
            <span style={{flex:1}}>任务</span><span style={{width:45,textAlign:"center"}}>负责人</span><span style={{width:35,textAlign:"center"}}>天</span>
          </div>
          {vis.map((item,i)=>{
            if(item.type==="phase"){const p=item.phase;return(
              <div key={p.id} style={{display:"flex",alignItems:"center",gap:5,padding:"0 10px",height:RH,cursor:"pointer",background:"rgba(255,255,255,.015)",borderBottom:"1px solid rgba(255,255,255,.02)"}} onClick={()=>setCollapsed(pr=>({...pr,[p.id]:!pr[p.id]}))}>
                <I.ChevD open={!collapsed[p.id]}/><div style={{width:7,height:7,borderRadius:2,background:p.color}}/><span style={{fontSize:11,fontWeight:600,color:"rgba(232,230,225,.7)"}}>{p.name}</span><span style={{fontSize:9,color:"rgba(232,230,225,.3)",background:"rgba(255,255,255,.05)",borderRadius:6,padding:"0 4px"}}>{p.tasks.length}</span>
              </div>
            );}
            const t=item.task;const days=DD.diff(DD.parse(t.start),DD.parse(t.end));const past=isPast(t);
            return(
              <div key={t.id} style={{display:"flex",alignItems:"center",padding:"0 10px 0 24px",height:RH,cursor:"pointer",background:selected===t.id?"rgba(93,175,184,.08)":"transparent",borderBottom:"1px solid rgba(255,255,255,.01)",opacity:past?0.45:1}}
                onClick={()=>setSelected(t.id===selected?null:t.id)} onMouseEnter={()=>setHovered(t.id)} onMouseLeave={()=>setHovered(null)}>
                <div style={{flex:1,display:"flex",alignItems:"center",gap:4,overflow:"hidden"}}>
                  {t.milestone&&<span style={{color:"#e8a93e",flexShrink:0}}><I.Diamond/></span>}
                  <span style={{fontSize:11,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",color:t.crit&&showCrit?"#e85d5d":"#e8e6e1"}}>{t.name}</span>
                </div>
                <div style={{width:45,textAlign:"center",flexShrink:0}} onClick={e=>{e.stopPropagation();setEditingOwner(t.id);}}>
                  {editingOwner===t.id
                    ?<input autoFocus style={{width:43,fontSize:9,background:"rgba(255,255,255,.08)",border:"1px solid #5dafb8",borderRadius:3,color:"#e8e6e1",padding:"1px 3px",textAlign:"center"}}
                        defaultValue={ownerOf(t)} onBlur={e=>saveOwner(t.id,e.target.value)}
                        onKeyDown={e=>{if(e.key==="Enter")e.target.blur();if(e.key==="Escape")setEditingOwner(null);}}/>
                    :<span style={{fontSize:9,color:"rgba(93,175,184,.7)",cursor:"text",borderBottom:"1px dashed rgba(93,175,184,.3)"}} title="点击编辑">{ownerOf(t)}</span>
                  }
                </div>
                <span style={{width:35,fontSize:9,color:"rgba(232,230,225,.3)",textAlign:"center",flexShrink:0}}>{days}</span>
              </div>
            );
          })}
        </div>
        {/* 右侧 SVG */}
        <div style={{flex:1,overflowX:"auto",overflowY:"auto"}}>
          <svg width={cW+60} height={cH+40} style={{display:"block"}}>
            {/* 过期区域底色 */}
            {showToday&&todayX>0&&<rect x={0} y={0} width={Math.min(todayX,cW+60)} height={cH+40} fill="rgba(0,0,0,.2)"/>}
            {/* 月份网格 — 使用 textWidth 避免标签溢出 */}
            {monthLabels.map((m,i)=>{
              const nextX = i < monthLabels.length - 1 ? monthLabels[i+1].x : cW + 60;
              const available = nextX - m.x - 4;
              if (m.tw > available && available < 20) return <g key={i}><line x1={m.x} y1={0} x2={m.x} y2={cH+40} stroke="rgba(255,255,255,.07)" strokeWidth={1}/></g>;
              return <g key={i}><line x1={m.x} y1={0} x2={m.x} y2={cH+40} stroke="rgba(255,255,255,.07)" strokeWidth={1}/><text x={m.x+6} y={14} fill="rgba(232,230,225,.45)" fontSize={10} fontWeight={600}>{m.label}</text></g>;
            })}
            {/* 今日线 — 使用 textWidth 确定标签边界 */}
            {showToday&&<><line x1={todayX} y1={0} x2={todayX} y2={cH+40} stroke="#5dafb8" strokeWidth={1.5} strokeDasharray="4 3" opacity={.9}/><text x={todayX+3} y={12} fill="#5dafb8" fontSize={8} fontWeight={700}>今天</text>{/* todayLabelW={todayLabelW} available for hit-testing */}</>}
            {/* 依赖箭头 */}
            {vis.map((item,i)=>{if(item.type!=="task")return null;const t=item.task;return(t.deps||[]).map(dId=>{const di=vis.findIndex(v=>v.type==="task"&&v.task.id===dId);if(di<0)return null;const dt=T_MAP[dId];if(!dt)return null;const fx=DD.diff(PS,DD.parse(dt.end))*dw;const fy=(di+.5)*RH+20;const tx=DD.diff(PS,DD.parse(t.start))*dw;const ty=(i+.5)*RH+20;const mx=Math.max(fx+6,tx-6);return<path key={dId+"-"+t.id} d={`M${fx},${fy}L${mx},${fy}L${mx},${ty}L${tx},${ty}`} fill="none" stroke={t.crit&&showCrit?"rgba(232,93,93,.25)":"rgba(255,255,255,.08)"} strokeWidth={1}/>;});})}
            {/* 任务条 — milestone labels use pre-computed widths, hover labels use textWidth */}
            {vis.map((item,i)=>{const y=i*RH+20;
              if(item.type==="phase"){const p=item.phase;const ps=DD.parse(p.tasks[0].start);const pe=DD.parse(p.tasks[p.tasks.length-1].end);const x=DD.diff(PS,ps)*dw;const w=DD.diff(ps,pe)*dw;return<g key={p.id}><rect x={x} y={y+9} width={Math.max(w,4)} height={7} rx={2} fill={p.color} opacity={.25}/><rect x={x} y={y+7} width={3} height={11} rx={1} fill={p.color} opacity={.4}/><rect x={x+Math.max(w,4)-3} y={y+7} width={3} height={11} rx={1} fill={p.color} opacity={.4}/></g>;}
              const t=item.task;const ts=DD.parse(t.start);const te=DD.parse(t.end);const x=DD.diff(PS,ts)*dw;const w=Math.max(DD.diff(ts,te)*dw,4);const isC=t.crit&&showCrit;const isSel=selected===t.id;const isH=hovered===t.id;const past=isPast(t);
              if(t.milestone){
                const msLabelW=MS_LABEL_WIDTHS[t.id]||0;
                const labelX=x+w+10;
                const clipped=labelX+msLabelW>cW+56;
                const finalX=clipped?x-msLabelW-4:labelX;
                const anchor=clipped?"end":"start";
                return<g key={t.id}><rect x={x} y={y+8} width={w} height={13} rx={3} fill={past?"rgba(80,80,80,.15)":isC?"rgba(232,93,93,.18)":`${t.pc}22`} stroke={isSel?"#fff":"transparent"} strokeWidth={isSel?1.5:0}/><polygon points={`${x+w},${y+7} ${x+w+6},${y+14.5} ${x+w},${y+22} ${x+w-6},${y+14.5}`} fill={past?"#555":isC?"#e85d5d":"#e8a93e"} opacity={past?.4:.85}/><text x={clipped?x-4:labelX} y={y+18} fill={past?"#666":isC?"#e85d5d":"#e8a93e"} fontSize={8} fontWeight={600} textAnchor={anchor}>{t.ml} {DD.short(te)}</text></g>;
              }
              if(isH&&!past){
                const hoverLabel=`${DD.short(ts)}–${DD.short(te)}`;
                const hoverW=textWidth(hoverLabel,FONT_HOVER);
                const hLabelX=x+w+4;
                const hClipped=hLabelX+hoverW>cW+56;
                const hFinalX=hClipped?x-4:hLabelX;
                const hAnchor=hClipped?"end":"start";
                return<g key={t.id} onMouseEnter={()=>setHovered(t.id)} onMouseLeave={()=>setHovered(null)} onClick={()=>setSelected(t.id===selected?null:t.id)} style={{cursor:"pointer"}}><rect x={x} y={y+8} width={w} height={13} rx={3} fill={past?"rgba(120,120,120,.18)":isC?"rgba(232,93,93,.22)":`${t.pc}35`} stroke={isSel?"#fff":"transparent"} strokeWidth={isSel?1.5:0}/>{past&&<line x1={x} y1={y+8} x2={x+w} y2={y+21} stroke="rgba(255,255,255,.06)" strokeWidth={1}/>}<text x={hFinalX} y={y+18} fill="rgba(232,230,225,.4)" fontSize={8} textAnchor={hAnchor}>{hoverLabel}</text></g>;
              }
              return<g key={t.id} onMouseEnter={()=>setHovered(t.id)} onMouseLeave={()=>setHovered(null)} onClick={()=>setSelected(t.id===selected?null:t.id)} style={{cursor:"pointer"}}><rect x={x} y={y+8} width={w} height={13} rx={3} fill={past?"rgba(120,120,120,.18)":isC?"rgba(232,93,93,.22)":`${t.pc}35`} stroke={isSel?"#fff":"transparent"} strokeWidth={isSel?1.5:0}/>{past&&<line x1={x} y1={y+8} x2={x+w} y2={y+21} stroke="rgba(255,255,255,.06)" strokeWidth={1}/>}</g>;
            })}
          </svg>
        </div>
      </div>
      {selected&&T_MAP[selected]&&(()=>{const t=T_MAP[selected];const days=DD.diff(DD.parse(t.start),DD.parse(t.end));const ph=PROJ_DATA.phases.find(p=>p.tasks.some(x=>x.id===t.id));const past=isPast(t);
        return(
          <div style={{position:"fixed",bottom:0,left:0,right:0,background:"#1a2a3a",borderTop:"1px solid rgba(255,255,255,.1)",padding:"12px 16px 16px",zIndex:50,boxShadow:"0 -8px 24px rgba(0,0,0,.4)"}}>
            <div style={{display:"flex",justifyContent:"space-between"}}><div><div style={{display:"flex",alignItems:"center",gap:5,marginBottom:3}}><div style={{width:7,height:7,borderRadius:3,background:ph?.color}}/><span style={{fontSize:10,color:"rgba(232,230,225,.35)"}}>{ph?.name} · {t.id}</span>{past&&<span style={{fontSize:9,color:"#888",background:"rgba(255,255,255,.05)",borderRadius:4,padding:"1px 5px"}}>已过期</span>}</div><h3 style={{fontSize:14,fontWeight:600,margin:0,color:"#e8e6e1"}}>{t.name}</h3></div><button style={{background:"none",border:"none",color:"rgba(232,230,225,.35)",fontSize:16,cursor:"pointer"}} onClick={()=>setSelected(null)}>✕</button></div>
            <div style={{display:"flex",flexWrap:"wrap",gap:12,marginTop:8,fontSize:12,color:"rgba(232,230,225,.6)"}}>
              <div><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>开始</span><br/>{t.start}</div>
              <div><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>结束</span><br/>{t.end}</div>
              <div><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>工期</span><br/>{days}天</div>
              <div><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>负责人</span><br/>
                {editingOwner===("d-"+t.id)?<input autoFocus style={{fontSize:12,background:"rgba(255,255,255,.08)",border:"1px solid #5dafb8",borderRadius:4,color:"#e8e6e1",padding:"2px 6px"}} defaultValue={ownerOf(t)} onBlur={e=>saveOwner(t.id,e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.target.blur();}}/>
                :<span style={{cursor:"text",borderBottom:"1px dashed rgba(93,175,184,.4)",paddingBottom:1}} onClick={()=>setEditingOwner("d-"+t.id)}>{ownerOf(t)}</span>}
              </div>
            </div>
            {t.deps?.length>0&&<div style={{marginTop:6,fontSize:11,color:"rgba(232,230,225,.45)"}}>前置：{t.deps.join(", ")}</div>}
            {t.milestone&&<div style={{marginTop:4,fontSize:11,color:"#e8a93e"}}>🚩 里程碑：{t.ml}</div>}
            {t.crit&&<div style={{marginTop:2,fontSize:10,color:"#e85d5d"}}>⚠ 关键路径 — 延误影响全局</div>}
          </div>
        );
      })()}
    </div>
  );
}
