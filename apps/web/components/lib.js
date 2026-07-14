// lib.js — 共享常量、工具函数、图标、样式（无循环依赖）

// --- 存储键 ---
export const SK={GOALS:"tidecal:goals-v4",ARCHIVED:"tidecal:archived-v4",SCHEDULES:"tidecal:schedules",GCAL:"tidecal:gcal-config-v3",SHIFT:"tidecal:last-auto-shift",TZ:"tidecal:timezone"};

// --- localStorage 存储 ---
export const ld=async(k,fb)=>{try{const v=localStorage.getItem(k);return v?JSON.parse(v):fb;}catch{return fb;}};
export const sv=async(k,d)=>{try{localStorage.setItem(k,JSON.stringify(d));}catch(e){console.error(e);}};

// --- 时区管理 ---
import { DEFAULT_TIMEZONE, localDateISO, localWeekday, addDaysToISODate } from "../lib/i18n/timezone.js";
export const TIMEZONES=[
  {value:"Asia/Shanghai",label:"北京 / 上海 (UTC+8)"},
  {value:"Asia/Hong_Kong",label:"香港 (UTC+8)"},
  {value:"Asia/Singapore",label:"新加坡 (UTC+8)"},
  {value:"Asia/Tokyo",label:"东京 (UTC+9)"},
  {value:"Asia/Dubai",label:"迪拜 (UTC+4)"},
  {value:"Europe/London",label:"伦敦 (UTC+0/+1)"},
  {value:"Europe/Paris",label:"巴黎 / 柏林 (UTC+1/+2)"},
  {value:"America/New_York",label:"纽约 (UTC-5/-4)"},
  {value:"America/Los_Angeles",label:"洛杉矶 (UTC-8/-7)"},
  {value:"America/Chicago",label:"芝加哥 (UTC-6/-5)"},
];
let _tz=DEFAULT_TIMEZONE;
export const setTZ=(tz)=>{_tz=tz;};
export const getTZ=()=>_tz;
// 用 sv-SE locale 获取 YYYY-MM-DD 格式的当前时区日期
const _inTZ=()=>{const s=new Date().toLocaleDateString("sv-SE",{timeZone:_tz});const[y,m,d]=s.split("-").map(Number);const wd=new Date(`${s}T12:00:00`).getDay();return{y,m,d,wd};};

// --- 日期工具 ---
const _p=n=>String(n).padStart(2,"0");
export const todayStr=()=>{const{y,m,d}=_inTZ();return`${y}-${_p(m)}-${_p(d)}`;};
export const todayLabel=()=>{const{y,m,d,wd}=_inTZ();const w=["日","一","二","三","四","五","六"];return`${y}年${m}月${d}日 星期${w[wd]}`;};
// DD.parse 锚在本地正午：parse→fmt 在任何机器时区都能无损往返（旧版锚 +08:00
// 只在上海时区的机器上自洽），DST 也移不动日期。
export const DD={parse:s=>new Date(s+"T12:00:00"),fmt:d=>`${d.getFullYear()}-${_p(d.getMonth()+1)}-${_p(d.getDate())}`,add:(d,n)=>{const r=new Date(d);r.setDate(r.getDate()+n);return r;},diff:(a,b)=>Math.round((b-a)/864e5),short:d=>`${d.getMonth()+1}/${d.getDate()}`};

// 2026-05-16 — Defensive date-string normaliser (design doc 31, bug-4).
// Re-exported from ../lib/date-utils.js so vitest can import the helper
// without choking on the JSX SVG icons that also live in this file.
export { toLocalDateString } from "../lib/date-utils.js";

// --- 看板列 ---
export const COLS=[{id:"inbox",label:"目标 Inbox",short:"Inbox",color:"#8b95a1"},{id:"today",label:"今日目标",short:"今日",color:"var(--primary)"},{id:"tomorrow",label:"明日目标",short:"明日",color:"var(--accent)"},{id:"this_week",label:"本周目标",short:"本周",color:"#e8a93e"},{id:"next_week",label:"下周目标",short:"下周",color:"#6bbb6b"},{id:"this_month",label:"本月目标",short:"本月",color:"#e07c6f"},{id:"next_month",label:"下月目标",short:"下月",color:"#b86fd0"},{id:"this_year",label:"今年目标",short:"今年",color:"#4a9fd6"},{id:"lifetime",label:"终身目标",short:"终身",color:"#d4a96a"}];
export const COL_IDS=COLS.map(c=>c.id);

// --- @地点 &人名 自动标记 ---
const _LOC='广场|购物中心|商场|中心|酒店|咖啡厅|咖啡|餐厅|饭店|大厦|大楼|楼|路口|路|街道|街|公司|机场|车站|火车站|地铁站|学校|医院|公园|会议室|门店|店|馆|里|苑|坊|台';
export function enrichTitle(text){
  if(!text)return text;
  // &人名：和/跟/与/约/见/陪/请 + 名字 + 见面动词
  let r=text.replace(/([和跟与约见陪请])([^\s@&，。！？,.!?0-9]{1,4}?)(碰面|开会|见面|吃饭|喝茶|喝咖啡|聊聊|聊|一起|会面|碰头|谈谈|谈)/g,(_,pre,name,post)=>`${pre}&${name}${post}`);
  // @地点：前一字符非@时标记
  r=r.replace(new RegExp(`(^|[^@])([^\\s@&，。！？,.!?0-9]{1,8}?(?:${_LOC}))`,'gm'),(_,before,loc)=>`${before}@${loc}`);
  return r;
}

// --- 自动迁移（客户端即时渲染，与 /api/auto-shift 服务端逻辑对齐）---
// 流向永远向前：tomorrow→today, this_week→today(周一), next_week→this_week(周一),
// this_month→this_week(1日), next_month→this_month(1日)。每周第一天=周一。
export const autoShift=g=>{const{wd,d}=_inTZ();const mon=wd===1;const first=d===1;let s=g.map(x=>x.column==="tomorrow"?{...x,column:"today"}:x);if(mon){s=s.map(x=>x.column==="this_week"?{...x,column:"today"}:x);s=s.map(x=>x.column==="next_week"?{...x,column:"this_week"}:x);}if(first){s=s.map(x=>x.column==="this_month"?{...x,column:"this_week"}:x);s=s.map(x=>x.column==="next_month"?{...x,column:"this_month"}:x);}return s;};

// --- 默认配置 ---
export const DEF_GCAL={apiKey:"",accessToken:"",calendars:[{id:"cal1",name:"工作日历",calendarId:"",color:"#4285F4",isDefault:true},{id:"cal2",name:"个人日历",calendarId:"",color:"#34A853",isDefault:false},{id:"cal3",name:"家庭日历",calendarId:"",color:"#EA4335",isDefault:false}]};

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
  Sun:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="6.34" y2="17.66"/><line x1="17.66" y1="6.34" x2="19.07" y2="4.93"/></svg>,
  Book:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>,
  Dots:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>,
  Search:()=><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>,
  Archive:()=><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5" rx="1"/><line x1="10" y1="12" x2="14" y2="12"/></svg>,
  Grip:()=><svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" opacity=".3"><circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/><circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/></svg>,
  // 2026-05-16 — House icon for consistent top-left "return to home" affordance
  // across pages (design doc 27). Same SVG path as the local definition Knowledge
  // page has used since launch; Knowledge keeps its local copy to avoid churn,
  // every other surface imports from here.
  Home:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>,
  Summary:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>,
  Diamond:()=><svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L22 12L12 22L2 12Z"/></svg>,
  ChevD:({open})=><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={{transform:open?"rotate(0)":"rotate(-90deg)",transition:"transform .15s"}}><polyline points="6 9 12 15 18 9"/></svg>,
  Mic:()=><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>,
  MicOff:()=><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>,
  // 2026-07-12 — Radar sweep icon for the persistent /strategic-radar header
  // entry (Today / Life Horizon / Strategic Radar plan, Task 2). Concentric
  // rings + sweep line + center dot; same 16×16 / strokeWidth 2 rhythm as
  // sibling module icons (Sun / Cal / Board / Gantt).
  Radar:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><line x1="12" y1="12" x2="18.36" y2="5.64"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg>,
  // 2026-07-12 — Pulse (heartbeat) icon for the promoted /today/health header
  // entry (design doc §14 owner amendment). Single horizontal baseline with
  // an ECG-style QRS spike; matches the 16×16 / strokeWidth 2 rhythm of
  // sibling module icons (Radar / Board / Cal).
  Pulse:()=><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 12 7 12 10 5 14 19 17 12 21 12"/></svg>,
};


// --- 样式 ---
export const S={
  root:{position:"relative",width:"100%",minHeight:"100vh",fontFamily:"var(--font-body)",color:"var(--text)",background:"var(--bg-0)"},
  bgTex:{position:"absolute",inset:0,opacity:.015,backgroundImage:"repeating-linear-gradient(0deg,transparent,transparent 48px,rgba(100,210,255,.04) 48px,rgba(100,210,255,.04) 49px)",pointerEvents:"none"},
  header:{position:"relative",display:"flex",justifyContent:"space-between",alignItems:"center",padding:"18px 16px 10px"},
  hLeft:{display:"flex",alignItems:"center",gap:10},
  logo:{width:32,height:32,display:"flex",alignItems:"center",justifyContent:"center",borderRadius:8,background:"var(--primary-glow)",border:"1px solid rgba(78,205,196,0.3)",color:"var(--primary)"},
  title:{fontSize:15,fontWeight:700,margin:0,fontFamily:"var(--font-display)",color:"var(--text)"},
  dateLabel:{margin:0,fontSize:11,color:"var(--text-dim)",marginTop:1,fontFamily:"var(--font-mono)"},
  hBtn:{background:"var(--glass)",backdropFilter:"blur(8px)",WebkitBackdropFilter:"blur(8px)",border:"1px solid var(--border)",borderRadius:8,padding:6,color:"var(--text-dim)",cursor:"pointer",display:"flex",transition:"all .15s"},
  nav:{display:"flex",padding:"0 12px",gap:2,borderBottom:"1px solid var(--border)"},
  navBtn:{flex:1,padding:"9px 6px",background:"none",border:"none",borderBottomWidth:2,borderBottomStyle:"solid",borderBottomColor:"transparent",color:"var(--text-dim)",fontSize:12,fontWeight:500,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",gap:5,transition:"all .2s",fontFamily:"var(--font-body)"},
  navAct:{color:"var(--primary)",borderBottomColor:"var(--primary)"},
  main:{position:"relative"},
  panel:{padding:"12px 16px",background:"rgba(13,20,32,.6)",backdropFilter:"blur(8px)",WebkitBackdropFilter:"blur(8px)",borderBottom:"1px solid var(--border)",maxHeight:"45vh",overflowY:"auto"},
  panelHead:{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8},
  panelTitle:{fontSize:13,fontWeight:600,margin:0,display:"flex",alignItems:"center",gap:5,color:"var(--text)",fontFamily:"var(--font-display)"},
  lbl:{display:"block",fontSize:10,color:"var(--text-dim)",marginBottom:2,fontWeight:500,fontFamily:"var(--font-mono)",textTransform:"uppercase",letterSpacing:"0.5px"},
  inp:{width:"100%",padding:"6px 9px",background:"rgba(13,20,32,.6)",border:"1px solid var(--border)",borderRadius:"var(--radius-md)",color:"var(--text)",fontSize:12,outline:"none",boxSizing:"border-box",fontFamily:"var(--font-body)",transition:"border-color .15s"},
  xBtn:{background:"none",border:"none",color:"var(--text-dim)",cursor:"pointer",padding:2,display:"flex"},
  saveBtn:{flex:1,padding:"8px 12px",background:"var(--primary)",border:"none",borderRadius:"var(--radius-md)",color:"#0a1628",fontSize:12,fontWeight:600,cursor:"pointer",width:"100%",fontFamily:"var(--font-body)",transition:"all .15s",boxShadow:"0 0 12px rgba(78,205,196,0.2)"},
  loadWrap:{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",minHeight:"100vh",background:"var(--bg-0)",gap:12},
  loadText:{color:"var(--text-dim)",fontSize:11,margin:0,fontFamily:"var(--font-mono)"},
  boardScroll:{overflowX:"auto",overflowY:"hidden",WebkitOverflowScrolling:"touch",padding:"12px 0 16px"},
  boardTrack:{display:"flex",gap:8,padding:"0 10px",minWidth:"min-content"},
  column:{width:210,minWidth:210,flexShrink:0,display:"flex",flexDirection:"column",background:"var(--glass)",backdropFilter:"blur(8px)",WebkitBackdropFilter:"blur(8px)",borderRadius:"var(--radius-lg)",border:"1px solid var(--border)",maxHeight:"calc(100vh - 150px)",transition:"all .15s"},
  colHdr:{padding:"8px 10px 6px",display:"flex",justifyContent:"space-between",alignItems:"center",borderBottom:"1px solid var(--border)",flexShrink:0},
  colDot:{width:7,height:7,borderRadius:3},
  colTitle:{fontSize:11,fontWeight:600,color:"var(--text-muted)",fontFamily:"var(--font-mono)",textTransform:"uppercase",letterSpacing:"0.3px"},
  colCount:{fontSize:9,color:"var(--text-dim)",background:"var(--primary-glow)",borderRadius:7,padding:"0 5px",fontWeight:600},
  colBody:{flex:1,padding:"6px 6px 8px",display:"flex",flexDirection:"column",gap:5,overflowY:"auto",minHeight:50},
  card:{background:"var(--bg-2)",borderRadius:"var(--radius-md)",border:"1px solid var(--border)",borderLeft:"3px solid var(--primary)",padding:"6px 7px",transition:"all .15s",flexShrink:0},
  cardTop:{display:"flex",gap:5,alignItems:"flex-start"},
  ckBox:{width:16,height:16,minWidth:16,borderRadius:3,border:"1.5px solid rgba(255,255,255,.2)",background:"transparent",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",color:"#fff",marginTop:1,padding:0},
  cardText:{margin:0,fontSize:11.5,lineHeight:1.4,color:"var(--text)",wordBreak:"break-word"},
  dotBtn:{background:"none",border:"none",color:"var(--text-dim)",cursor:"pointer",padding:1,display:"flex",borderRadius:3},
  cardMenu:{position:"absolute",right:0,top:20,width:155,background:"var(--bg-3)",border:"1px solid var(--border-glow)",borderRadius:"var(--radius-md)",padding:"3px 0",zIndex:50,boxShadow:"0 6px 20px rgba(0,0,0,.5), 0 0 1px rgba(78,205,196,0.15)",maxHeight:280,overflowY:"auto"},
  mi:{display:"flex",alignItems:"center",gap:5,width:"100%",padding:"6px 10px",background:"none",border:"none",color:"var(--text-muted)",fontSize:11,cursor:"pointer",textAlign:"left",fontFamily:"var(--font-body)",transition:"all .1s"},
  mis:{display:"flex",alignItems:"center",gap:5,width:"100%",padding:"4px 10px",background:"none",border:"none",color:"var(--text-dim)",fontSize:10,cursor:"pointer",textAlign:"left"},
  mdiv:{height:1,background:"var(--border)",margin:"2px 0"},
  addCardBtn:{display:"flex",alignItems:"center",gap:4,width:"100%",padding:"6px 6px",background:"none",border:"none",color:"rgba(232,230,225,.25)",fontSize:11,cursor:"pointer",borderRadius:5,flexShrink:0},
  addInp:{width:"100%",padding:"7px 9px",background:"rgba(255,255,255,.05)",border:"1px solid rgba(255,255,255,.1)",borderRadius:6,color:"var(--text)",fontSize:12,resize:"none",outline:"none",fontFamily:"inherit",boxSizing:"border-box"},
  addSubmit:{padding:"5px 12px",background:"var(--primary)",border:"none",borderRadius:5,color:"#fff",fontSize:11,fontWeight:600,cursor:"pointer"},
  addCancel:{background:"none",border:"none",color:"rgba(232,230,225,.35)",cursor:"pointer",display:"flex",alignItems:"center",padding:3},
  secHead:{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"12px 12px 8px",flexWrap:"wrap",gap:6},
  secTitle:{fontSize:13,fontWeight:600,margin:0,color:"rgba(232,230,225,.6)"},
  addBtn2:{display:"flex",alignItems:"center",gap:3,padding:"4px 9px",background:"rgba(93,175,184,.1)",border:"1px solid rgba(93,175,184,.18)",borderRadius:6,color:"var(--primary)",fontSize:11,fontWeight:500,cursor:"pointer"},
  subLbl:{fontSize:10,color:"rgba(232,230,225,.3)",fontWeight:500,padding:"0 12px",marginBottom:5,marginTop:8},
  schCard:{flex:1,padding:"8px 11px",background:"rgba(255,255,255,.025)",borderRadius:7,border:"1px solid rgba(255,255,255,.04)",marginBottom:5},
  metaRow:{display:"flex",flexWrap:"wrap",gap:7,marginTop:4},
  meta:{fontSize:10,color:"rgba(232,230,225,.35)",display:"flex",alignItems:"center",gap:3},
  empty:{textAlign:"center",padding:"36px 16px"},
  emptyT:{fontSize:12,color:"rgba(232,230,225,.25)",margin:0},
};

// --- 周日期工具（WeekGridView / WeekScheduleView 共享）---
export function getWeekDays(weekOffset = 0) {
  const today = localDateISO(_tz);
  const dow = localWeekday(_tz); // 0=Sun
  const monday = addDaysToISODate(today, -((dow + 6) % 7) + weekOffset * 7); // 该周周一
  return Array.from({ length: 7 }, (_, i) => addDaysToISODate(monday, i));
}

export function formatWeekRange(days) {
  if (!days?.length) return "";
  const fmt = iso => iso?.slice(5).replace("-", "/") ?? "";
  return `${fmt(days[0])} – ${fmt(days[6])}`;
}
