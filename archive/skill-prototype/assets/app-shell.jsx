// app-shell.jsx — 很萌日记 Humaner Calendar — 导航、header、面板容器 + 共享常量/工具/图标/样式
import { useState, useEffect, useCallback } from "react";
import GoalBoard from "./app-board";
import ScheduleView from "./app-schedule";
import GanttView from "./app-gantt";

// --- 存储键 ---
export const SK={GOALS:"tidecal:goals-v4",ARCHIVED:"tidecal:archived-v4",SCHEDULES:"tidecal:schedules",GCAL:"tidecal:gcal-config-v3",SHIFT:"tidecal:last-auto-shift"};

// --- 日期工具 ---
const _p=n=>String(n).padStart(2,"0");
export const todayStr=()=>{const d=new Date();return`${d.getFullYear()}-${_p(d.getMonth()+1)}-${_p(d.getDate())}`;};
export const todayLabel=()=>{const d=new Date();const w=["日","一","二","三","四","五","六"];return`${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日 星期${w[d.getDay()]}`;};
export const DD={parse:s=>new Date(s+"T00:00:00+08:00"),fmt:d=>`${d.getFullYear()}-${_p(d.getMonth()+1)}-${_p(d.getDate())}`,add:(d,n)=>{const r=new Date(d);r.setDate(r.getDate()+n);return r;},diff:(a,b)=>Math.round((b-a)/864e5),short:d=>`${d.getMonth()+1}/${d.getDate()}`};

// --- 看板列定义 ---
export const COLS=[{id:"today",label:"今日目标",short:"今日",color:"#5dafb8"},{id:"tomorrow",label:"明日目标",short:"明日",color:"#7c6fe0"},{id:"this_week",label:"本周目标",short:"本周",color:"#e8a93e"},{id:"next_week",label:"下周目标",short:"下周",color:"#6bbb6b"},{id:"this_month",label:"本月目标",short:"本月",color:"#e07c6f"},{id:"next_month",label:"下月目标",short:"下月",color:"#b86fd0"},{id:"this_year",label:"今年目标",short:"今年",color:"#4a9fd6"},{id:"lifetime",label:"终身目标",short:"终身",color:"#d4a96a"}];
export const COL_IDS=COLS.map(c=>c.id);

// --- @地点 &人名 自动标记 ---
const _LOC='广场|购物中心|商场|中心|酒店|咖啡厅|咖啡|餐厅|饭店|大厦|大楼|楼|路口|路|街道|街|公司|机场|车站|火车站|地铁站|学校|医院|公园|会议室|门店|店|馆|里|苑|坊|台';
export function enrichTitle(text){
  if(!text)return text;
  let r=text.replace(/([和跟与约见陪请])([^\s@&，。！？,.!?0-9]{1,4}?)(碰面|开会|见面|吃饭|喝茶|喝咖啡|聊聊|聊|一起|会面|碰头|谈谈|谈)/g,(_,pre,name,post)=>`${pre}&${name}${post}`);
  r=r.replace(new RegExp(`(^|[^@])([^\\s@&，。！？,.!?0-9]{1,8}?(?:${_LOC}))`,'gm'),(_,before,loc)=>`${before}@${loc}`);
  return r;
}

// --- 自动迁移 + 存储 ---
const autoShift=g=>{const t=new Date();const mon=t.getDay()===1;const first=t.getDate()===1;let s=g.map(x=>x.column==="tomorrow"?{...x,column:"today"}:x);if(mon)s=s.map(x=>x.column==="next_week"?{...x,column:"this_week"}:x);if(first)s=s.map(x=>x.column==="next_month"?{...x,column:"this_month"}:x);return s;};
export const ld=async(k,fb)=>{try{const r=await window.storage.get(k);return r?JSON.parse(r.value):fb;}catch{return fb;}};
export const sv=async(k,d)=>{try{await window.storage.set(k,JSON.stringify(d));}catch(e){console.error(e);}};

// --- 默认配置 + 演示数据 ---
export const DEF_GCAL={apiKey:"",accessToken:"",calendars:[{id:"cal1",name:"陈斌 Work",calendarId:"",color:"#4285F4",isDefault:true},{id:"cal2",name:"陈斌 Event",calendarId:"",color:"#34A853",isDefault:false},{id:"cal3",name:"陈振阳",calendarId:"",color:"#EA4335",isDefault:false}]};
const DEMO_G=[
  {id:"g1",text:"要每天学一点CFA和财务报表的内容",column:"today",done:false,color:null,checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
  {id:"g7",text:"完成潜水网站app和小程序的开发",column:"today",done:true,color:null,checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:todayStr()},
  {id:"g2",text:"看霍华德马克思周期",column:"tomorrow",done:false,color:null,checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
  {id:"g3",text:"简单总结微软和英伟达合作经验，形成PPT",column:"this_week",done:false,color:"#5dafb8",checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
  {id:"g10",text:"融资：更新财务预测做5年计划",column:"next_month",done:false,color:"#e85d5d",checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
];
const DEMO_S=[{id:"s1",title:"与投资人 Coffee Chat",time:"15:00",endTime:"16:00",date:todayStr(),location:"星巴克",synced:false,syncedTo:null}];

// --- 图标 ---
export const I={
  Wave:()=><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M2 12c1.5-3 4-5 6-3s3 6 6 4 4-5 6-3"/><path d="M2 18c1.5-3 4-5 6-3s3 6 6 4 4-5 6-3" opacity=".5"/></svg>,
  Check:()=><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>,
  Plus:()=><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>,
  Gear:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>,
  Trash:()=><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>,
  X:()=><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>,
  ArrowR:()=><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>,
  ArrowL:()=><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>,
  Clock:()=><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>,
  Pin:()=><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/><circle cx="12" cy="9" r="2.5"/></svg>,
  Google:()=><svg width="13" height="13" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>,
  Board:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="9" rx="1"/></svg>,
  Cal:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>,
  Gantt:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="3" y="4" width="12" height="3" rx="1"/><rect x="6" y="10" width="14" height="3" rx="1"/><rect x="4" y="16" width="10" height="3" rx="1"/></svg>,
  Dots:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>,
  Search:()=><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>,
  Archive:()=><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5" rx="1"/><line x1="10" y1="12" x2="14" y2="12"/></svg>,
  Grip:()=><svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" opacity=".3"><circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/><circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/></svg>,
  Summary:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>,
  Diamond:()=><svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L22 12L12 22L2 12Z"/></svg>,
  ChevD:({open})=><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={{transform:open?"rotate(0)":"rotate(-90deg)",transition:"transform .15s"}}><polyline points="6 9 12 15 18 9"/></svg>,
};

// --- 样式 ---
export const S={
  root:{position:"relative",width:"100%",minHeight:"100vh",fontFamily:"'Noto Sans SC','SF Pro Text',-apple-system,sans-serif",color:"#e8e6e1",background:"linear-gradient(170deg,#0f1923,#162230 40%,#1a2a3a)"},
  bgTex:{position:"absolute",inset:0,opacity:.02,backgroundImage:"repeating-linear-gradient(0deg,transparent,transparent 48px,rgba(255,255,255,.06) 48px,rgba(255,255,255,.06) 49px)",pointerEvents:"none"},
  header:{position:"relative",display:"flex",justifyContent:"space-between",alignItems:"center",padding:"18px 16px 10px"},
  hLeft:{display:"flex",alignItems:"center",gap:10},
  logo:{width:32,height:32,display:"flex",alignItems:"center",justifyContent:"center",borderRadius:8,background:"linear-gradient(135deg,#5dafb8,#7c6fe0)",color:"#fff"},
  title:{fontSize:16,fontWeight:700,margin:0,background:"linear-gradient(90deg,#e8e6e1,#5dafb8)",WebkitBackgroundClip:"text",WebkitTextFillColor:"transparent"},
  dateLabel:{margin:0,fontSize:11,color:"rgba(232,230,225,.4)",marginTop:1},
  hBtn:{background:"rgba(255,255,255,.05)",border:"1px solid rgba(255,255,255,.07)",borderRadius:7,padding:6,color:"rgba(232,230,225,.45)",cursor:"pointer",display:"flex"},
  nav:{display:"flex",padding:"0 12px",gap:2,borderBottom:"1px solid rgba(255,255,255,.05)"},
  navBtn:{flex:1,padding:"9px 6px",background:"none",border:"none",borderBottom:"2px solid transparent",color:"rgba(232,230,225,.4)",fontSize:12,fontWeight:500,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",gap:5,transition:"all .2s"},
  navAct:{color:"#5dafb8",borderBottomColor:"#5dafb8"},
  main:{position:"relative",paddingBottom:40},
  panel:{padding:"12px 16px",background:"rgba(0,0,0,.12)",borderBottom:"1px solid rgba(255,255,255,.04)",maxHeight:"45vh",overflowY:"auto"},
  panelHead:{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8},
  panelTitle:{fontSize:13,fontWeight:600,margin:0,display:"flex",alignItems:"center",gap:5,color:"#e8e6e1"},
  lbl:{display:"block",fontSize:10,color:"rgba(232,230,225,.4)",marginBottom:2,fontWeight:500},
  inp:{width:"100%",padding:"6px 9px",background:"rgba(255,255,255,.05)",border:"1px solid rgba(255,255,255,.07)",borderRadius:6,color:"#e8e6e1",fontSize:12,outline:"none",boxSizing:"border-box"},
  xBtn:{background:"none",border:"none",color:"rgba(232,230,225,.3)",cursor:"pointer",padding:2,display:"flex"},
  saveBtn:{flex:1,padding:"8px 12px",background:"linear-gradient(135deg,#5dafb8,#7c6fe0)",border:"none",borderRadius:6,color:"#fff",fontSize:12,fontWeight:600,cursor:"pointer",width:"100%"},
  loadWrap:{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",minHeight:"100vh",background:"#0f1923",gap:12},
  loadText:{color:"rgba(232,230,225,.3)",fontSize:11,margin:0},
  // Board styles (used by app-board)
  boardScroll:{overflowX:"auto",overflowY:"hidden",WebkitOverflowScrolling:"touch",padding:"12px 0 16px"},
  boardTrack:{display:"flex",gap:8,padding:"0 10px",minWidth:"min-content"},
  column:{width:210,minWidth:210,flexShrink:0,display:"flex",flexDirection:"column",background:"rgba(255,255,255,.02)",borderRadius:9,border:"1px solid rgba(255,255,255,.05)",maxHeight:"calc(100vh - 150px)",transition:"all .15s"},
  colHdr:{padding:"8px 10px 6px",display:"flex",justifyContent:"space-between",alignItems:"center",borderBottom:"1px solid rgba(255,255,255,.03)",flexShrink:0},
  colDot:{width:7,height:7,borderRadius:3},
  colTitle:{fontSize:11,fontWeight:600,color:"rgba(232,230,225,.75)"},
  colCount:{fontSize:9,color:"rgba(232,230,225,.3)",background:"rgba(255,255,255,.05)",borderRadius:7,padding:"0 5px",fontWeight:600},
  colBody:{flex:1,padding:"6px 6px 8px",display:"flex",flexDirection:"column",gap:5,overflowY:"auto",minHeight:50},
  card:{background:"rgba(255,255,255,.035)",borderRadius:7,border:"1px solid rgba(255,255,255,.05)",borderLeft:"3px solid #5dafb8",padding:"6px 7px",transition:"all .15s",flexShrink:0},
  cardTop:{display:"flex",gap:5,alignItems:"flex-start"},
  ckBox:{width:16,height:16,minWidth:16,borderRadius:3,border:"1.5px solid rgba(255,255,255,.2)",background:"transparent",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:"#fff",marginTop:1,padding:0},
  cardText:{margin:0,fontSize:11.5,lineHeight:1.4,color:"#e8e6e1",wordBreak:"break-word"},
  dotBtn:{background:"none",border:"none",color:"rgba(232,230,225,.2)",cursor:"pointer",padding:1,display:"flex",borderRadius:3},
  cardMenu:{position:"absolute",right:0,top:20,width:155,background:"#1e2d3d",border:"1px solid rgba(255,255,255,.1)",borderRadius:7,padding:"3px 0",zIndex:50,boxShadow:"0 6px 20px rgba(0,0,0,.4)",maxHeight:280,overflowY:"auto"},
  mi:{display:"flex",alignItems:"center",gap:5,width:"100%",padding:"6px 10px",background:"none",border:"none",color:"rgba(232,230,225,.65)",fontSize:11,cursor:"pointer",textAlign:"left"},
  mis:{display:"flex",alignItems:"center",gap:5,width:"100%",padding:"4px 10px",background:"none",border:"none",color:"rgba(232,230,225,.45)",fontSize:10,cursor:"pointer",textAlign:"left"},
  mdiv:{height:1,background:"rgba(255,255,255,.05)",margin:"2px 0"},
  addCardBtn:{display:"flex",alignItems:"center",gap:4,width:"100%",padding:"6px 6px",background:"none",border:"none",color:"rgba(232,230,225,.25)",fontSize:11,cursor:"pointer",borderRadius:5,flexShrink:0},
  addInp:{width:"100%",padding:"7px 9px",background:"rgba(255,255,255,.05)",border:"1px solid rgba(255,255,255,.1)",borderRadius:6,color:"#e8e6e1",fontSize:12,resize:"none",outline:"none",fontFamily:"inherit",boxSizing:"border-box"},
  addSubmit:{padding:"5px 12px",background:"linear-gradient(135deg,#5dafb8,#7c6fe0)",border:"none",borderRadius:5,color:"#fff",fontSize:11,fontWeight:600,cursor:"pointer"},
  addCancel:{background:"none",border:"none",color:"rgba(232,230,225,.35)",cursor:"pointer",display:"flex",alignItems:"center",padding:3},
  // Schedule styles (used by app-schedule)
  secHead:{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"12px 12px 8px",flexWrap:"wrap",gap:6},
  secTitle:{fontSize:13,fontWeight:600,margin:0,color:"rgba(232,230,225,.6)"},
  addBtn2:{display:"flex",alignItems:"center",gap:3,padding:"4px 9px",background:"rgba(93,175,184,.1)",border:"1px solid rgba(93,175,184,.18)",borderRadius:6,color:"#5dafb8",fontSize:11,fontWeight:500,cursor:"pointer"},
  subLbl:{fontSize:10,color:"rgba(232,230,225,.3)",fontWeight:500,padding:"0 12px",marginBottom:5,marginTop:8},
  schCard:{flex:1,padding:"8px 11px",background:"rgba(255,255,255,.025)",borderRadius:7,border:"1px solid rgba(255,255,255,.04)",marginBottom:5},
  metaRow:{display:"flex",flexWrap:"wrap",gap:7,marginTop:4},
  meta:{fontSize:10,color:"rgba(232,230,225,.35)",display:"flex",alignItems:"center",gap:3},
  empty:{textAlign:"center",padding:"36px 16px"},
  emptyT:{fontSize:12,color:"rgba(232,230,225,.25)",margin:0},
};

// --- 面板组件（属于 shell） ---
function SearchPanel({goals,archived,onRestore,onClose}){
  const [q,setQ]=useState("");const kw=q.toLowerCase().trim();
  const all=[...goals.map(g=>({...g,src:"active"})),...archived.map(g=>({...g,src:"archived"}))];
  const res=kw?all.filter(g=>g.text.toLowerCase().includes(kw)):[];
  return(<div style={S.panel}><div style={S.panelHead}><h3 style={S.panelTitle}><I.Search/> 搜索</h3><button style={S.xBtn} onClick={onClose}><I.X/></button></div>
    <input style={S.inp} placeholder="搜索所有目标（含已归档）…" value={q} onChange={e=>setQ(e.target.value)} autoFocus/>
    <div style={{marginTop:8,maxHeight:200,overflowY:"auto"}}>{kw&&res.length===0&&<p style={{fontSize:11,color:"rgba(232,230,225,.3)",margin:"12px 0"}}>无结果</p>}
      {res.map(g=><div key={g.id} style={{display:"flex",gap:8,padding:"6px 0",borderBottom:"1px solid rgba(255,255,255,.03)",alignItems:"center",opacity:g.src==="archived"?.6:1}}><div style={{flex:1}}><p style={{margin:0,fontSize:12,color:"#e8e6e1"}}>{g.text}</p><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>{g.src==="archived"?"📦 已归档":COLS.find(c=>c.id===g.column)?.label}</span></div>{g.src==="archived"&&<button style={{padding:"3px 8px",background:"rgba(93,175,184,.12)",border:"1px solid rgba(93,175,184,.2)",borderRadius:5,color:"#5dafb8",fontSize:10,cursor:"pointer"}} onClick={()=>onRestore(g.id)}>恢复</button>}</div>)}
    </div></div>);
}
function SummaryPanel({goals,onClose}){
  const tp=goals.filter(g=>g.column==="today"&&!g.done);const td=goals.filter(g=>g.column==="today"&&g.done);const tm=goals.filter(g=>g.column==="tomorrow"&&!g.done);const wk=goals.filter(g=>g.column==="this_week"&&!g.done);
  return(<div style={S.panel}><div style={S.panelHead}><h3 style={S.panelTitle}><I.Summary/> 每日摘要</h3><button style={S.xBtn} onClick={onClose}><I.X/></button></div>
    <div style={{fontSize:12,color:"rgba(232,230,225,.6)",lineHeight:1.7}}>
      <p style={{margin:"0 0 6px",fontWeight:600,color:"#5dafb8"}}>今日 — {tp.length} 未完成 / {td.length} 已完成</p>
      {tp.map(g=><div key={g.id} style={{paddingLeft:10}}>• {g.text}</div>)}
      <p style={{margin:"10px 0 6px",fontWeight:600,color:"#7c6fe0"}}>明日 — {tm.length} 项</p>
      {tm.map(g=><div key={g.id} style={{paddingLeft:10}}>• {g.text}</div>)}
      <p style={{margin:"10px 0 6px",fontWeight:600,color:"#e8a93e"}}>本周 — {wk.length} 项</p>
      {wk.slice(0,5).map(g=><div key={g.id} style={{paddingLeft:10}}>• {g.text}</div>)}
      {wk.length>5&&<div style={{paddingLeft:10,color:"rgba(232,230,225,.3)"}}>...还有 {wk.length-5} 项</div>}
    </div></div>);
}
function SettingsPanel({config,onChange,onClose}){
  const [l,setL]=useState(JSON.parse(JSON.stringify(config)));
  const uC=(cid,f,v)=>setL(p=>({...p,calendars:p.calendars.map(c=>c.id===cid?{...c,[f]:v}:c)}));
  return(<div style={S.panel}><div style={S.panelHead}><h3 style={S.panelTitle}><I.Google/> Google Calendar</h3><button style={S.xBtn} onClick={onClose}><I.X/></button></div>
    <div style={{marginBottom:8}}><label style={S.lbl}>API Key</label><input style={S.inp} type="password" placeholder="AIzaSy..." value={l.apiKey} onChange={e=>setL({...l,apiKey:e.target.value})}/></div>
    <div style={{marginBottom:10}}><label style={S.lbl}>Access Token</label><input style={S.inp} type="password" placeholder="ya29..." value={l.accessToken} onChange={e=>setL({...l,accessToken:e.target.value})}/></div>
    {l.calendars.map(cal=><div key={cal.id} style={{padding:"8px 10px",background:"rgba(255,255,255,.02)",border:"1px solid rgba(255,255,255,.04)",borderRadius:7,marginBottom:6}}>
      <div style={{display:"flex",gap:6,alignItems:"center",marginBottom:4}}><div style={{width:8,height:8,borderRadius:4,background:cal.color}}/><input style={{...S.inp,flex:1,fontWeight:600}} placeholder="名称" value={cal.name} onChange={e=>uC(cal.id,"name",e.target.value)}/></div>
      <input style={S.inp} placeholder="Calendar ID" value={cal.calendarId} onChange={e=>uC(cal.id,"calendarId",e.target.value)}/>
    </div>)}
    <button style={S.saveBtn} onClick={()=>{onChange(l);onClose();}}>保存</button>
  </div>);
}

// --- 主应用 ---
export default function TideCalendar(){
  const [view,setView]=useState("board");
  const [goals,setGoals]=useState([]);const [archived,setArchived]=useState([]);
  const [schedules,setSchedules]=useState([]);const [gcal,setGcal]=useState(DEF_GCAL);
  const [showSettings,setShowSettings]=useState(false);const [showSearch,setShowSearch]=useState(false);
  const [showSummary,setShowSummary]=useState(false);
  const [loaded,setLoaded]=useState(false);const [animIn,setAnimIn]=useState(false);

  useEffect(()=>{(async()=>{
    const [g,a,s,gc,ls]=await Promise.all([ld(SK.GOALS,DEMO_G),ld(SK.ARCHIVED,[]),ld(SK.SCHEDULES,DEMO_S),ld(SK.GCAL,DEF_GCAL),ld(SK.SHIFT,null)]);
    let cfg=gc;if(gc&&gc.calendarId&&!gc.calendars){cfg={apiKey:gc.apiKey||"",accessToken:gc.accessToken||"",calendars:[{id:"cal1",name:"默认",calendarId:gc.calendarId,color:"#4285F4",isDefault:true}]};}
    let fg=g;if(ls!==todayStr()){fg=autoShift(g);await sv(SK.SHIFT,todayStr());}
    setGoals(fg);setArchived(a);setSchedules(s);setGcal(cfg);setLoaded(true);setTimeout(()=>setAnimIn(true),30);
  })();},[]);
  useEffect(()=>{if(loaded)sv(SK.GOALS,goals);},[goals,loaded]);
  useEffect(()=>{if(loaded)sv(SK.ARCHIVED,archived);},[archived,loaded]);
  useEffect(()=>{if(loaded)sv(SK.SCHEDULES,schedules);},[schedules,loaded]);
  useEffect(()=>{if(loaded)sv(SK.GCAL,gcal);},[gcal,loaded]);

  const moveGoal=useCallback((id,to)=>setGoals(p=>p.map(g=>g.id===id?{...g,column:to}:g)),[]);
  const toggleGoal=useCallback((id)=>setGoals(p=>p.map(g=>g.id===id?{...g,done:!g.done,doneAt:!g.done?todayStr():null}:g)),[]);
  const deleteGoal=useCallback((id)=>setGoals(p=>p.filter(g=>g.id!==id)),[]);
  const archiveGoal=useCallback((id)=>{setGoals(p=>{const g=p.find(x=>x.id===id);if(g){setArchived(a=>[{...g,archivedAt:todayStr()},...a]);return p.filter(x=>x.id!==id);}return p;});},[]);
  const restoreGoal=useCallback((id)=>{setArchived(p=>{const g=p.find(x=>x.id===id);if(g){const{archivedAt,...rest}=g;setGoals(prev=>[...prev,rest]);return p.filter(x=>x.id!==id);}return p;});},[]);
  const addGoal=useCallback((text,col,st,et)=>setGoals(p=>[...p,{id:"g"+Date.now(),text,column:col,done:false,status:"todo",color:null,checklist:null,startTime:st||null,endTime:et||null,createdAt:todayStr(),doneAt:null}]),[]);
  const setGoalStatus=useCallback((id,status)=>setGoals(p=>p.map(g=>g.id===id?{...g,status}:g)),[]);

  if(!loaded)return<div style={S.loadWrap}><div style={{color:"#5dafb8"}}><I.Wave/></div><p style={S.loadText}>很萌日记加载中…</p></div>;

  return(
    <div style={{...S.root,opacity:animIn?1:0,transform:animIn?"none":"translateY(10px)",transition:"all .4s cubic-bezier(.23,1,.32,1)"}}>
      <div style={S.bgTex}/>
      <header style={S.header}>
        <div style={S.hLeft}><div style={S.logo}><I.Wave/></div><div><h1 style={S.title}>很萌日记 <span style={{fontSize:11,fontWeight:400,opacity:.6}}>Humaner Calendar</span></h1><p style={S.dateLabel}>{todayLabel()}</p></div></div>
        <div style={{display:"flex",gap:5}}>
          <button style={S.hBtn} onClick={()=>setShowSummary(!showSummary)} title="每日摘要"><I.Summary/></button>
          <button style={S.hBtn} onClick={()=>setShowSearch(!showSearch)} title="搜索"><I.Search/></button>
          <button style={S.hBtn} onClick={()=>setShowSettings(!showSettings)}><I.Gear/></button>
        </div>
      </header>
      {showSearch&&<SearchPanel goals={goals} archived={archived} onRestore={restoreGoal} onClose={()=>setShowSearch(false)}/>}
      {showSummary&&<SummaryPanel goals={goals} onClose={()=>setShowSummary(false)}/>}
      {showSettings&&<SettingsPanel config={gcal} onChange={setGcal} onClose={()=>setShowSettings(false)}/>}
      <nav style={S.nav}>
        {[{k:"board",icon:<I.Board/>,label:"目标看板"},{k:"schedule",icon:<I.Cal/>,label:"日程安排"},{k:"gantt",icon:<I.Gantt/>,label:"项目跟踪"}].map(t=>
          <button key={t.k} style={{...S.navBtn,...(view===t.k?S.navAct:{})}} onClick={()=>setView(t.k)}>{t.icon}<span>{t.label}</span></button>
        )}
      </nav>
      <main style={S.main}>
        {view==="board"&&<GoalBoard goals={goals} onMove={moveGoal} onToggle={toggleGoal} onDelete={deleteGoal} onArchive={archiveGoal} onAdd={addGoal} onStatus={setGoalStatus}/>}
        {view==="schedule"&&<ScheduleView schedules={schedules} setSchedules={setSchedules} goals={goals} gcal={gcal}/>}
        {view==="gantt"&&<GanttView/>}
      </main>
    </div>
  );
}
