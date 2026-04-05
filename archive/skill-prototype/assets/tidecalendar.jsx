import { useState, useEffect, useRef, useCallback } from "react";

// ============================================================
// 潮汐日历 TideCalendar v5
// 目标看板 · 日程安排 · 甘特图项目跟踪
// ============================================================

const SK={GOALS:"tidecal:goals-v4",ARCHIVED:"tidecal:archived-v4",SCHEDULES:"tidecal:schedules",GCAL:"tidecal:gcal-config-v3",SHIFT:"tidecal:last-auto-shift"};
const now=()=>new Date();const pad=n=>String(n).padStart(2,"0");
const todayStr=()=>{const d=now();return`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;};
const todayLabel=()=>{const d=now();const w=["日","一","二","三","四","五","六"];return`${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日 星期${w[d.getDay()]}`;};
const timeNow=()=>{const d=now();return`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;};
const DD={parse:s=>new Date(s+"T00:00:00+08:00"),fmt:d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`,add:(d,n)=>{const r=new Date(d);r.setDate(r.getDate()+n);return r;},diff:(a,b)=>Math.round((b-a)/864e5),short:d=>`${d.getMonth()+1}/${d.getDate()}`};

const COLS=[{id:"today",label:"今日目标",short:"今日",color:"#5dafb8"},{id:"tomorrow",label:"明日目标",short:"明日",color:"#7c6fe0"},{id:"this_week",label:"本周目标",short:"本周",color:"#e8a93e"},{id:"next_week",label:"下周目标",short:"下周",color:"#6bbb6b"},{id:"this_month",label:"本月目标",short:"本月",color:"#e07c6f"},{id:"next_month",label:"下月目标",short:"下月",color:"#b86fd0"},{id:"this_year",label:"今年目标",short:"今年",color:"#4a9fd6"},{id:"lifetime",label:"终身目标",short:"终身",color:"#d4a96a"}];
const COL_IDS=COLS.map(c=>c.id);const CAL_COLORS=["#4285F4","#34A853","#EA4335","#FBBC05","#7c6fe0","#5dafb8"];

function autoShift(g){const t=now();const mon=t.getDay()===1;const first=t.getDate()===1;let s=g.map(x=>x.column==="tomorrow"?{...x,column:"today"}:x);if(mon)s=s.map(x=>x.column==="next_week"?{...x,column:"this_week"}:x);if(first)s=s.map(x=>x.column==="next_month"?{...x,column:"this_month"}:x);return s;}

const DEF_GCAL={apiKey:"",accessToken:"",calendars:[{id:"cal1",name:"陈斌 Work",calendarId:"",color:"#4285F4",isDefault:true},{id:"cal2",name:"陈斌 Event",calendarId:"",color:"#34A853",isDefault:false},{id:"cal3",name:"陈振阳",calendarId:"",color:"#EA4335",isDefault:false}]};

// --- 青绿间项目甘特图数据 ---
const PROJ_DATA={name:"青绿间度假村改造项目（一期）",start:"2026-03-20",end:"2026-07-31",budget:"300万",phases:[
{id:"A",name:"合同与准备",color:"#5dafb8",tasks:[
{id:"A1",name:"签署租赁合同",start:"2026-03-20",end:"2026-03-28",owner:"陈斌/陈总",deps:[],milestone:true,ml:"合同签署"},
{id:"A2",name:"设计方案定稿",start:"2026-03-20",end:"2026-04-08",owner:"小杨",deps:[]},
{id:"A3",name:"施工许可/合规证照",start:"2026-03-28",end:"2026-04-10",owner:"朱总",deps:["A1"]},
{id:"A4",name:"施工队伍确定",start:"2026-04-01",end:"2026-04-10",owner:"朱总/陈总",deps:["A2"]}]},
{id:"B",name:"主楼改造",color:"#e8a93e",tasks:[
{id:"B1.1",name:"管线改造（排污/水电）",start:"2026-04-10",end:"2026-04-30",owner:"朱总",deps:["A3","A4"]},
{id:"B1.2",name:"消防安防系统",start:"2026-04-20",end:"2026-05-10",owner:"朱总",deps:["B1.1"]},
{id:"B1.3",name:"机电系统（空调/热水）",start:"2026-04-25",end:"2026-05-15",owner:"朱总",deps:["B1.1"]},
{id:"B2.1",name:"架空层：厨房/宿舍/储藏",start:"2026-04-30",end:"2026-05-25",owner:"小杨/陈总",deps:["B1.1"]},
{id:"B2.2",name:"一层：接待区/多功能室",start:"2026-05-01",end:"2026-05-28",owner:"小杨/陈总",deps:["B1.1"]},
{id:"B2.3",name:"一层：餐厅包房/直播室",start:"2026-05-05",end:"2026-05-30",owner:"小杨",deps:["B1.1"]},
{id:"B2.4",name:"二层：4间客房装修",start:"2026-05-05",end:"2026-06-05",owner:"小杨",deps:["B1.3"],crit:true},
{id:"B2.5",name:"三层：天文台/穹顶",start:"2026-05-15",end:"2026-06-08",owner:"小杨",deps:["B1.3"]},
{id:"B2.6",name:"三层：透明咖啡厅",start:"2026-05-18",end:"2026-06-10",owner:"小杨",deps:["B1.3"]},
{id:"B3.1",name:"家具/布草/器皿采购",start:"2026-05-20",end:"2026-06-08",owner:"陈总",deps:["B2.4"]},
{id:"B3.2",name:"公区软装/灯光/标识",start:"2026-05-28",end:"2026-06-12",owner:"小杨/陈总",deps:["B2.2"]},
{id:"B3.3",name:"直播间设备",start:"2026-06-01",end:"2026-06-10",owner:"陈斌",deps:["B2.3"]},
{id:"B3.4",name:"主楼整体验收",start:"2026-06-12",end:"2026-06-15",owner:"全体",deps:["B2.4","B2.5","B2.6","B3.1","B3.2"],milestone:true,ml:"主楼完工",crit:true}]},
{id:"C",name:"户外区域建设",color:"#6bbb6b",tasks:[
{id:"C1.1",name:"草坪整理/基础水电",start:"2026-04-10",end:"2026-04-30",owner:"朱总",deps:["A4"]},
{id:"C1.2",name:"4顶帐篷+木平台",start:"2026-04-30",end:"2026-05-20",owner:"小杨/陈总",deps:["C1.1"]},
{id:"C1.3",name:"天幕/围炉煮茶区",start:"2026-05-08",end:"2026-05-25",owner:"陈总",deps:["C1.1"]},
{id:"C1.4",name:"小木屋建造",start:"2026-04-25",end:"2026-05-30",owner:"小杨/陈总",deps:["C1.1"]},
{id:"C1.5",name:"无动力儿童活动区",start:"2026-05-20",end:"2026-06-08",owner:"陈总",deps:["C1.1"]},
{id:"C1.6",name:"浅水戏水区/皮划艇",start:"2026-05-25",end:"2026-06-12",owner:"陈总",deps:["C1.1"]},
{id:"C1.7",name:"景观灯光/动线",start:"2026-05-28",end:"2026-06-15",owner:"朱总",deps:["C1.2","C1.4"]},
{id:"C2.1",name:"浮桥设计/制造",start:"2026-04-15",end:"2026-05-15",owner:"小杨/陈总",deps:["A2"]},
{id:"C2.2",name:"浮桥安装+浮筒",start:"2026-05-15",end:"2026-06-05",owner:"陈总",deps:["C2.1"]},
{id:"C2.3",name:"4个水上竹排",start:"2026-04-20",end:"2026-06-05",owner:"陈总",deps:["A2"]},
{id:"C2.4",name:"木栈道连接",start:"2026-05-25",end:"2026-06-12",owner:"朱总",deps:["C2.2"]},
{id:"C2.5",name:"水上安全/救生",start:"2026-06-05",end:"2026-06-18",owner:"朱总",deps:["C2.2","C2.3"]}]},
{id:"D",name:"Go-to-Market",color:"#b86fd0",tasks:[
{id:"D1",name:"品牌VI设计",start:"2026-03-25",end:"2026-04-20",owner:"陈斌/小杨",deps:["A2"]},
{id:"D2",name:"小红书运营",start:"2026-03-28",end:"2026-07-31",owner:"陈斌",deps:["A1"]},
{id:"D3",name:"OTA平台开通",start:"2026-05-20",end:"2026-06-12",owner:"陈斌",deps:["B2.4"]},
{id:"D4",name:"户外机构对接",start:"2026-04-05",end:"2026-05-20",owner:"陈斌",deps:["A1"]},
{id:"D5",name:"徒步产品开发",start:"2026-05-05",end:"2026-06-18",owner:"陈斌",deps:["D4"]},
{id:"D6",name:"天文台亲子产品",start:"2026-05-20",end:"2026-06-22",owner:"陈斌",deps:["B2.5"]},
{id:"D7",name:"私厨餐饮/试菜",start:"2026-05-25",end:"2026-06-22",owner:"陈总",deps:["B2.1"]},
{id:"D8",name:"会员体系设计",start:"2026-05-28",end:"2026-06-25",owner:"陈斌",deps:[]},
{id:"D9",name:"样板客户试住",start:"2026-06-16",end:"2026-06-25",owner:"陈斌",deps:["B3.4"],milestone:true,ml:"首批样板客户"},
{id:"D10",name:"IT平台开发",start:"2026-04-20",end:"2026-06-18",owner:"陈斌/运营",deps:["D1"]}]},
{id:"E",name:"运营筹备与开业",color:"#e07c6f",tasks:[
{id:"E1",name:"团队招聘",start:"2026-05-05",end:"2026-06-12",owner:"陈斌",deps:[]},
{id:"E2",name:"食材供应链/茶饮",start:"2026-05-25",end:"2026-06-15",owner:"陈总",deps:["B2.1"]},
{id:"E3",name:"物料采购",start:"2026-05-28",end:"2026-06-15",owner:"运营",deps:[]},
{id:"E4",name:"首轮放鱼",start:"2026-06-08",end:"2026-06-12",owner:"陈总",deps:["C2.3"]},
{id:"E5",name:"活动设备到位",start:"2026-06-08",end:"2026-06-22",owner:"陈总",deps:["C1.5"]},
{id:"E6",name:"试营业",start:"2026-06-25",end:"2026-07-10",owner:"全体",deps:["B3.4","C1.7","C2.5","E1","E2","E3","E4","E5"],milestone:true,ml:"试营业",crit:true},
{id:"E7",name:"反馈/调整",start:"2026-07-05",end:"2026-07-18",owner:"陈斌",deps:["E6"]},
{id:"E8",name:"正式营业",start:"2026-07-20",end:"2026-07-31",owner:"全体",deps:["E7"],milestone:true,ml:"正式开业",crit:true}]}
]};
const ALL_T=PROJ_DATA.phases.flatMap(p=>p.tasks.map(t=>({...t,pc:p.color,pn:p.name})));
const T_MAP=Object.fromEntries(ALL_T.map(t=>[t.id,t]));
const MST=ALL_T.filter(t=>t.milestone);
const PS=DD.parse(PROJ_DATA.start);const PE=DD.parse(PROJ_DATA.end);const TD=DD.diff(PS,PE);

// Demo data
const DEMO_G=[
{id:"g1",text:"要每天学一点CFA和财务报表的内容",column:"today",done:false,color:null,checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
{id:"g7",text:"完成潜水网站app和小程序的开发",column:"today",done:true,color:null,checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:todayStr()},
{id:"g9",text:"累积积分的技能，潜水，滑雪，炒股",column:"today",done:false,color:null,checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
{id:"g12",text:"从新学一遍期权的内容",column:"today",done:false,color:null,checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
{id:"g2",text:"看霍华德马克思周期",column:"tomorrow",done:false,color:null,checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
{id:"g3",text:"简单总结微软和英伟达合作经验，形成PPT",column:"this_week",done:false,color:"#5dafb8",checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
{id:"g5",text:"用马斯克做汽车的方法 5步法总结",column:"this_month",done:false,color:"#5dafb8",checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
{id:"g10",text:"融资：更新财务预测做5年计划",column:"next_month",done:false,color:"#e85d5d",checklist:null,startTime:null,endTime:null,createdAt:todayStr(),doneAt:null},
];
const DEMO_S=[{id:"s1",title:"与投资人 Coffee Chat",time:"15:00",endTime:"16:00",date:todayStr(),location:"星巴克",synced:false,syncedTo:null}];

async function ld(k,fb){try{const r=await window.storage.get(k);return r?JSON.parse(r.value):fb;}catch{return fb;}}
async function sv(k,d){try{await window.storage.set(k,JSON.stringify(d));}catch(e){console.error(e);}}

// Icons
const I={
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
User:()=><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>,
};

// ============================================================
// Main App
// ============================================================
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
  const addGoal=useCallback((text,col,st,et)=>setGoals(p=>[...p,{id:"g"+Date.now(),text,column:col,done:false,color:null,checklist:null,startTime:st||null,endTime:et||null,createdAt:todayStr(),doneAt:null}]),[]);

  if(!loaded) return <div style={S.loadWrap}><div style={{color:"#5dafb8"}}><I.Wave/></div><p style={S.loadText}>潮汐日历加载中…</p></div>;

  return(
    <div style={{...S.root,opacity:animIn?1:0,transform:animIn?"none":"translateY(10px)",transition:"all .4s cubic-bezier(.23,1,.32,1)"}}>
      <div style={S.bgTex}/>
      <header style={S.header}>
        <div style={S.hLeft}><div style={S.logo}><I.Wave/></div><div><h1 style={S.title}>潮汐日历</h1><p style={S.dateLabel}>{todayLabel()}</p></div></div>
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
        {view==="board"&&<GoalBoard goals={goals} onMove={moveGoal} onToggle={toggleGoal} onDelete={deleteGoal} onArchive={archiveGoal} onAdd={addGoal}/>}
        {view==="schedule"&&<ScheduleView schedules={schedules} setSchedules={setSchedules} goals={goals} gcal={gcal}/>}
        {view==="gantt"&&<GanttView/>}
      </main>
    </div>
  );
}

// ============================================================
// GoalBoard (compact — drag + archive)
// ============================================================
function GoalBoard({goals,onMove,onToggle,onDelete,onArchive,onAdd}){
  const [addCol,setAddCol]=useState(null);const [addTxt,setAddTxt]=useState("");
  const [menu,setMenu]=useState(null);const [dragId,setDragId]=useState(null);const [overCol,setOverCol]=useState(null);
  useEffect(()=>{if(!menu)return;const h=e=>{if(!e.target.closest('[data-cm]'))setMenu(null);};document.addEventListener("click",h);return()=>document.removeEventListener("click",h);},[menu]);
  const sub=()=>{if(addTxt.trim()&&addCol){onAdd(addTxt.trim(),addCol);setAddTxt("");setAddCol(null);}};
  return(
    <div style={S.boardScroll}><div style={S.boardTrack}>
      {COLS.map(col=>{const items=goals.filter(g=>g.column===col.id);const pend=items.filter(g=>!g.done);const done=items.filter(g=>g.done);
        return(<div key={col.id} style={{...S.column,...(overCol===col.id?{background:"rgba(93,175,184,.08)",borderColor:"rgba(93,175,184,.3)"}:{})}}
          onDragOver={e=>{e.preventDefault();setOverCol(col.id);}} onDrop={e=>{e.preventDefault();if(dragId)onMove(dragId,col.id);setDragId(null);setOverCol(null);}} onDragLeave={()=>setOverCol(null)}>
          <div style={S.colHdr}><div style={{display:"flex",alignItems:"center",gap:8}}><div style={{...S.colDot,background:col.color}}/><span style={S.colTitle}>{col.label}</span><span style={S.colCount}>{pend.length}</span></div></div>
          <div style={S.colBody}>
            {pend.map(g=><GCard key={g.id} g={g} col={col} onToggle={onToggle} onDelete={onDelete} onArchive={onArchive} onMove={onMove} menu={menu} setMenu={setMenu} setDragId={setDragId} dragId={dragId}/>)}
            {done.length>0&&<div style={{padding:"4px 0",fontSize:10,color:"rgba(232,230,225,.25)",fontWeight:600}}>已完成 ({done.length})</div>}
            {done.map(g=><GCard key={g.id} g={g} col={col} onToggle={onToggle} onDelete={onDelete} onArchive={onArchive} onMove={onMove} menu={menu} setMenu={setMenu} setDragId={setDragId} dragId={dragId}/>)}
            {addCol===col.id?(<div style={{display:"flex",flexDirection:"column",gap:6}}><textarea style={S.addInp} placeholder="输入目标…" value={addTxt} onChange={e=>setAddTxt(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();sub();}}} autoFocus rows={2}/><div style={{display:"flex",gap:6}}><button style={S.addSubmit} onClick={sub}>添加</button><button style={S.addCancel} onClick={()=>{setAddCol(null);setAddTxt("");}}><I.X/></button></div></div>
            ):<button style={S.addCardBtn} onClick={()=>{setAddCol(col.id);setAddTxt("");}}><I.Plus/> 添加卡片</button>}
          </div>
        </div>);
      })}
    </div></div>
  );
}

function GCard({g,col,onToggle,onDelete,onArchive,onMove,menu,setMenu,setDragId,dragId}){
  const open=menu===g.id;const ci=COL_IDS.indexOf(g.column);
  return(
    <div draggable onDragStart={()=>setDragId(g.id)} onDragEnd={()=>setDragId(null)}
      style={{...S.card,borderLeftColor:g.color||col.color,opacity:dragId===g.id?0.4:g.done?0.5:1,cursor:"grab"}}>
      <div style={S.cardTop}>
        <div style={{marginTop:2,flexShrink:0}}><I.Grip/></div>
        <button style={{...S.ckBox,background:g.done?"#5dafb8":"transparent",borderColor:g.done?"#5dafb8":"rgba(255,255,255,.2)"}} onClick={()=>onToggle(g.id)}>{g.done&&<I.Check/>}</button>
        <p style={{...S.cardText,textDecoration:g.done?"line-through":"none",flex:1}}>{g.text}</p>
        <div style={{position:"relative"}} data-cm>
          <button style={S.dotBtn} onClick={e=>{e.stopPropagation();setMenu(open?null:g.id);}}><I.Dots/></button>
          {open&&(<div style={S.cardMenu}>
            {ci>0&&<button style={S.mi} onClick={()=>{onMove(g.id,COL_IDS[ci-1]);setMenu(null);}}><I.ArrowL/> {COLS[ci-1].short}</button>}
            {ci<COL_IDS.length-1&&<button style={S.mi} onClick={()=>{onMove(g.id,COL_IDS[ci+1]);setMenu(null);}}><I.ArrowR/> {COLS[ci+1].short}</button>}
            <div style={S.mdiv}/>
            {COLS.filter(c=>c.id!==g.column).map(c=><button key={c.id} style={S.mis} onClick={()=>{onMove(g.id,c.id);setMenu(null);}}><div style={{width:5,height:5,borderRadius:3,background:c.color}}/>{c.short}</button>)}
            <div style={S.mdiv}/>
            {g.done&&<button style={{...S.mi,color:"#34A853"}} onClick={()=>{onArchive(g.id);setMenu(null);}}><I.Archive/> Archive</button>}
            <button style={{...S.mi,color:"#e85d5d"}} onClick={()=>{onDelete(g.id);setMenu(null);}}><I.Trash/> 删除</button>
          </div>)}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// ScheduleView (compact)
// ============================================================
function ScheduleView({schedules,setSchedules,goals,gcal}){
  const [showAdd,setShowAdd]=useState(false);
  const todayS=schedules.filter(s=>s.date===todayStr());
  const timed=todayS.filter(s=>s.time).sort((a,b)=>a.time.localeCompare(b.time));
  const timedGoals=goals.filter(g=>g.startTime&&(g.column==="today"||g.column==="tomorrow")&&!g.done);
  return(
    <div style={{padding:"0 4px"}}>
      <div style={S.secHead}><h2 style={S.secTitle}>今日日程 · {todayS.length} 项</h2><button style={S.addBtn2} onClick={()=>setShowAdd(true)}><I.Plus/> 新增</button></div>
      {timedGoals.length>0&&<><p style={S.subLbl}>📌 目标看板自动列入</p>{timedGoals.map(g=><div key={g.id} style={{...S.schCard,marginBottom:6,marginLeft:12,marginRight:12,borderLeft:"3px solid #5dafb8"}}><p style={S.cardText}>{g.text}</p><div style={S.metaRow}><span style={S.meta}><I.Clock/> {g.startTime}{g.endTime?` – ${g.endTime}`:""}</span></div></div>)}</>}
      {timed.map((s,i)=>(
        <div key={s.id} style={{display:"flex",gap:10,padding:"0 12px",minHeight:60}}>
          <div style={{display:"flex",flexDirection:"column",alignItems:"center",width:48}}><span style={{fontSize:12,fontWeight:600,color:"#5dafb8"}}>{s.time?.slice(0,5)}</span><div style={{width:7,height:7,borderRadius:4,background:"#5dafb8",marginTop:5}}/>{i<timed.length-1&&<div style={{flex:1,width:1,background:"rgba(93,175,184,.18)",marginTop:3}}/>}</div>
          <div style={S.schCard}><p style={S.cardText}>{s.title}</p><div style={S.metaRow}>{s.endTime&&<span style={S.meta}><I.Clock/> {s.time?.slice(0,5)} – {s.endTime?.slice(0,5)}</span>}{s.location&&<span style={S.meta}><I.Pin/> {s.location}</span>}</div></div>
        </div>
      ))}
      {todayS.length===0&&timedGoals.length===0&&<div style={S.empty}><p style={{fontSize:32,margin:"0 0 8px"}}>📅</p><p style={S.emptyT}>今天没有安排</p></div>}
      {showAdd&&<AddSchModal onSave={s=>{setSchedules(p=>[...p,{...s,id:"s"+Date.now(),date:todayStr(),synced:false,syncedTo:null}]);setShowAdd(false);}} onClose={()=>setShowAdd(false)}/>}
    </div>
  );
}

// ============================================================
// GanttView — 甘特图项目跟踪
// ============================================================
function GanttView(){
  const [collapsed,setCollapsed]=useState({});
  const [hovered,setHovered]=useState(null);
  const [selected,setSelected]=useState(null);
  const [zoom,setZoom]=useState(5);
  const [showCrit,setShowCrit]=useState(true);

  const vis=[];
  PROJ_DATA.phases.forEach(p=>{vis.push({type:"phase",phase:p});if(!collapsed[p.id])p.tasks.forEach(t=>vis.push({type:"task",task:{...t,pc:p.color}}));});

  const RH=30;const dw=zoom;const cW=TD*dw;const cH=vis.length*RH;
  const months=[];let cur=new Date(PS);cur.setDate(1);if(cur<PS)cur.setMonth(cur.getMonth()+1);
  while(cur<=PE){months.push({d:new Date(cur),x:DD.diff(PS,cur)*dw});cur.setMonth(cur.getMonth()+1);}
  const todayX=DD.diff(PS,new Date())*dw;const showToday=new Date()>=PS&&new Date()<=PE;

  return(
    <div style={{padding:0}}>
      {/* Project header */}
      <div style={{padding:"12px 16px 6px"}}>
        <h2 style={{fontSize:14,fontWeight:700,margin:0,color:"#e8e6e1"}}>{PROJ_DATA.name}</h2>
        <p style={{margin:"3px 0 0",fontSize:11,color:"rgba(232,230,225,.4)"}}>{PROJ_DATA.start} → {PROJ_DATA.end} · {PROJ_DATA.budget}</p>
      </div>
      {/* Toolbar */}
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"6px 16px",borderBottom:"1px solid rgba(255,255,255,.04)",flexWrap:"wrap",gap:6}}>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <span style={{fontSize:11,color:"rgba(232,230,225,.4)"}}>缩放</span>
          <input type="range" min={2} max={12} value={zoom} onChange={e=>setZoom(+e.target.value)} style={{width:70,accentColor:"#5dafb8"}}/>
        </div>
        <label style={{fontSize:11,color:"rgba(232,230,225,.4)",display:"flex",alignItems:"center",gap:4,cursor:"pointer"}}><input type="checkbox" checked={showCrit} onChange={()=>setShowCrit(!showCrit)}/> 关键路径</label>
      </div>
      {/* Milestones */}
      <div style={{display:"flex",gap:8,padding:"8px 16px",overflowX:"auto",borderBottom:"1px solid rgba(255,255,255,.04)"}}>
        {MST.map(m=><div key={m.id} style={{display:"flex",alignItems:"center",gap:4,fontSize:10,color:"rgba(232,230,225,.6)",padding:"3px 8px",background:"rgba(255,255,255,.03)",borderRadius:5,border:"1px solid rgba(255,255,255,.05)",whiteSpace:"nowrap",cursor:"pointer",flexShrink:0}} onClick={()=>setSelected(m.id)}>
          <span style={{color:m.crit?"#e85d5d":"#e8a93e"}}><I.Diamond/></span>{m.ml}<span style={{color:"rgba(232,230,225,.3)"}}>{DD.short(DD.parse(m.end))}</span>
        </div>)}
      </div>
      {/* Chart area */}
      <div style={{display:"flex",height:"calc(100vh - 260px)",overflow:"hidden"}}>
        {/* Left list */}
        <div style={{width:240,minWidth:240,flexShrink:0,borderRight:"1px solid rgba(255,255,255,.06)",overflowY:"auto"}}>
          <div style={{display:"flex",padding:"0 10px",height:22,alignItems:"center",fontSize:9,color:"rgba(232,230,225,.3)",fontWeight:600,borderBottom:"1px solid rgba(255,255,255,.03)"}}><span style={{flex:1}}>任务</span><span style={{width:45,textAlign:"center"}}>负责人</span><span style={{width:35,textAlign:"center"}}>天</span></div>
          {vis.map((item,i)=>{
            if(item.type==="phase"){const p=item.phase;return(<div key={p.id} style={{display:"flex",alignItems:"center",gap:5,padding:"0 10px",height:RH,cursor:"pointer",background:"rgba(255,255,255,.015)",borderBottom:"1px solid rgba(255,255,255,.02)"}} onClick={()=>setCollapsed(pr=>({...pr,[p.id]:!pr[p.id]}))}>
              <I.ChevD open={!collapsed[p.id]}/><div style={{width:7,height:7,borderRadius:2,background:p.color}}/><span style={{fontSize:11,fontWeight:600,color:"rgba(232,230,225,.7)"}}>{p.name}</span><span style={{fontSize:9,color:"rgba(232,230,225,.3)",background:"rgba(255,255,255,.05)",borderRadius:6,padding:"0 4px"}}>{p.tasks.length}</span>
            </div>);}
            const t=item.task;const days=DD.diff(DD.parse(t.start),DD.parse(t.end));const isSel=selected===t.id;
            return(<div key={t.id} style={{display:"flex",alignItems:"center",padding:"0 10px 0 24px",height:RH,cursor:"pointer",background:isSel?"rgba(93,175,184,.08)":"transparent",borderBottom:"1px solid rgba(255,255,255,.01)"}} onClick={()=>setSelected(t.id===selected?null:t.id)} onMouseEnter={()=>setHovered(t.id)} onMouseLeave={()=>setHovered(null)}>
              <div style={{flex:1,display:"flex",alignItems:"center",gap:4,overflow:"hidden"}}>{t.milestone&&<span style={{color:"#e8a93e",flexShrink:0}}><I.Diamond/></span>}<span style={{fontSize:11,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",color:t.crit&&showCrit?"#e85d5d":"#e8e6e1"}}>{t.name}</span></div>
              <span style={{width:45,fontSize:9,color:"rgba(232,230,225,.35)",textAlign:"center",flexShrink:0}}>{t.owner.split("/")[0]}</span>
              <span style={{width:35,fontSize:9,color:"rgba(232,230,225,.3)",textAlign:"center",flexShrink:0}}>{days}</span>
            </div>);
          })}
        </div>
        {/* Right SVG gantt */}
        <div style={{flex:1,overflowX:"auto",overflowY:"auto"}}>
          <svg width={cW+60} height={cH+40} style={{display:"block"}}>
            {months.map((m,i)=><g key={i}><line x1={m.x} y1={0} x2={m.x} y2={cH+40} stroke="rgba(255,255,255,.07)" strokeWidth={1}/><text x={m.x+6} y={14} fill="rgba(232,230,225,.45)" fontSize={10} fontWeight={600}>{m.d.getMonth()+1}月</text></g>)}
            {showToday&&<><line x1={todayX} y1={0} x2={todayX} y2={cH+40} stroke="#5dafb8" strokeWidth={1.5} strokeDasharray="4 3" opacity={.5}/><text x={todayX+3} y={12} fill="#5dafb8" fontSize={8} fontWeight={600}>今天</text></>}
            {/* Dependency arrows */}
            {vis.map((item,i)=>{if(item.type!=="task")return null;const t=item.task;return(t.deps||[]).map(dId=>{const di=vis.findIndex(v=>v.type==="task"&&v.task.id===dId);if(di<0)return null;const dt=T_MAP[dId];if(!dt)return null;const fx=DD.diff(PS,DD.parse(dt.end))*dw;const fy=(di+.5)*RH+20;const tx=DD.diff(PS,DD.parse(t.start))*dw;const ty=(i+.5)*RH+20;const mx=Math.max(fx+6,tx-6);return<path key={dId+"-"+t.id} d={`M${fx},${fy}L${mx},${fy}L${mx},${ty}L${tx},${ty}`} fill="none" stroke={t.crit&&showCrit?"rgba(232,93,93,.25)":"rgba(255,255,255,.08)"} strokeWidth={1}/>;});})}
            {/* Bars */}
            {vis.map((item,i)=>{const y=i*RH+20;
              if(item.type==="phase"){const p=item.phase;const ps=DD.parse(p.tasks[0].start);const pe=DD.parse(p.tasks[p.tasks.length-1].end);const x=DD.diff(PS,ps)*dw;const w=DD.diff(ps,pe)*dw;return<g key={p.id}><rect x={x} y={y+9} width={Math.max(w,4)} height={7} rx={2} fill={p.color} opacity={.25}/><rect x={x} y={y+7} width={3} height={11} rx={1} fill={p.color} opacity={.4}/><rect x={x+Math.max(w,4)-3} y={y+7} width={3} height={11} rx={1} fill={p.color} opacity={.4}/></g>;}
              const t=item.task;const ts=DD.parse(t.start);const te=DD.parse(t.end);const x=DD.diff(PS,ts)*dw;const w=Math.max(DD.diff(ts,te)*dw,4);const isC=t.crit&&showCrit;const isSel=selected===t.id;const isH=hovered===t.id;
              if(t.milestone)return<g key={t.id}><rect x={x} y={y+8} width={w} height={13} rx={3} fill={isC?"rgba(232,93,93,.18)":`${t.pc}22`} stroke={isSel?"#fff":isC?"#e85d5d":"transparent"} strokeWidth={isSel?1.5:0}/><polygon points={`${x+w},${y+7} ${x+w+6},${y+14.5} ${x+w},${y+22} ${x+w-6},${y+14.5}`} fill={isC?"#e85d5d":"#e8a93e"} opacity={.85}/><text x={x+w+10} y={y+18} fill={isC?"#e85d5d":"#e8a93e"} fontSize={8} fontWeight={600}>{t.ml} {DD.short(te)}</text></g>;
              return<g key={t.id} onMouseEnter={()=>setHovered(t.id)} onMouseLeave={()=>setHovered(null)} onClick={()=>setSelected(t.id===selected?null:t.id)} style={{cursor:"pointer"}}><rect x={x} y={y+8} width={w} height={13} rx={3} fill={isC?"rgba(232,93,93,.22)":`${t.pc}35`} stroke={isSel?"#fff":"transparent"} strokeWidth={isSel?1.5:0}/>{isH&&<text x={x+w+4} y={y+18} fill="rgba(232,230,225,.4)" fontSize={8}>{DD.short(ts)}–{DD.short(te)}</text>}</g>;
            })}
          </svg>
        </div>
      </div>
      {/* Detail panel */}
      {selected&&T_MAP[selected]&&(()=>{const t=T_MAP[selected];const days=DD.diff(DD.parse(t.start),DD.parse(t.end));const ph=PROJ_DATA.phases.find(p=>p.tasks.some(x=>x.id===t.id));
        return<div style={{position:"fixed",bottom:0,left:0,right:0,background:"#1a2a3a",borderTop:"1px solid rgba(255,255,255,.1)",padding:"12px 16px 16px",zIndex:50,boxShadow:"0 -8px 24px rgba(0,0,0,.4)"}}>
          <div style={{display:"flex",justifyContent:"space-between"}}><div><div style={{display:"flex",alignItems:"center",gap:5,marginBottom:3}}><div style={{width:7,height:7,borderRadius:3,background:ph?.color}}/><span style={{fontSize:10,color:"rgba(232,230,225,.35)"}}>{ph?.name} · {t.id}</span></div><h3 style={{fontSize:14,fontWeight:600,margin:0,color:"#e8e6e1"}}>{t.name}</h3></div><button style={{background:"none",border:"none",color:"rgba(232,230,225,.35)",fontSize:16,cursor:"pointer"}} onClick={()=>setSelected(null)}>✕</button></div>
          <div style={{display:"flex",flexWrap:"wrap",gap:12,marginTop:8,fontSize:12,color:"rgba(232,230,225,.6)"}}>
            <div><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>开始</span><br/>{t.start}</div>
            <div><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>结束</span><br/>{t.end}</div>
            <div><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>工期</span><br/>{days}天</div>
            <div><span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>负责人</span><br/>{t.owner}</div>
          </div>
          {t.deps?.length>0&&<div style={{marginTop:6,fontSize:11,color:"rgba(232,230,225,.45)"}}>前置：{t.deps.map(d=>`${d}`).join(", ")}</div>}
          {t.milestone&&<div style={{marginTop:4,fontSize:11,color:"#e8a93e"}}>🚩 里程碑：{t.ml}</div>}
          {t.crit&&<div style={{marginTop:2,fontSize:10,color:"#e85d5d"}}>⚠ 关键路径 — 延误影响全局</div>}
        </div>;
      })()}
    </div>
  );
}

// ============================================================
// Panels (Search, Summary, Settings, Modals)
// ============================================================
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
function Overlay({children,onClose}){return<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,.55)",backdropFilter:"blur(3px)",display:"flex",alignItems:"flex-end",justifyContent:"center",zIndex:100}} onClick={onClose}><div style={{width:"100%",maxWidth:480,background:"#1a2a3a",borderTop:"1px solid rgba(255,255,255,.08)",borderRadius:"14px 14px 0 0",padding:"20px 16px 28px"}} onClick={e=>e.stopPropagation()}>{children}</div></div>;}
function AddSchModal({onSave,onClose}){const[f,setF]=useState({title:"",time:"",endTime:"",location:""});return<Overlay onClose={onClose}><h3 style={{fontSize:15,fontWeight:600,margin:"0 0 14px",color:"#e8e6e1"}}>新增日程</h3><div style={{marginBottom:10}}><label style={S.lbl}>名称</label><input style={S.inp} placeholder="和谁做什么…" value={f.title} onChange={e=>setF({...f,title:e.target.value})} autoFocus/></div><div style={{display:"flex",gap:8}}><div style={{flex:1}}><label style={S.lbl}>开始</label><input style={S.inp} type="time" value={f.time} onChange={e=>setF({...f,time:e.target.value})}/></div><div style={{flex:1}}><label style={S.lbl}>结束</label><input style={S.inp} type="time" value={f.endTime} onChange={e=>setF({...f,endTime:e.target.value})}/></div></div><div style={{marginTop:10}}><label style={S.lbl}>地点</label><input style={S.inp} placeholder="在哪里" value={f.location} onChange={e=>setF({...f,location:e.target.value})}/></div><div style={{display:"flex",gap:8,marginTop:14}}><button style={{flex:1,padding:"8px",background:"rgba(255,255,255,.05)",border:"1px solid rgba(255,255,255,.08)",borderRadius:7,color:"rgba(232,230,225,.55)",fontSize:12,cursor:"pointer"}} onClick={onClose}>取消</button><button style={S.saveBtn} onClick={()=>{if(f.title.trim())onSave({title:f.title,time:f.time||null,endTime:f.endTime||null,location:f.location||null});}}>添加</button></div></Overlay>;}

// ============================================================
// Styles
// ============================================================
const S={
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
secHead:{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"12px 12px 8px",flexWrap:"wrap",gap:6},
secTitle:{fontSize:13,fontWeight:600,margin:0,color:"rgba(232,230,225,.6)"},
addBtn2:{display:"flex",alignItems:"center",gap:3,padding:"4px 9px",background:"rgba(93,175,184,.1)",border:"1px solid rgba(93,175,184,.18)",borderRadius:6,color:"#5dafb8",fontSize:11,fontWeight:500,cursor:"pointer"},
subLbl:{fontSize:10,color:"rgba(232,230,225,.3)",fontWeight:500,padding:"0 12px",marginBottom:5,marginTop:8},
schCard:{flex:1,padding:"8px 11px",background:"rgba(255,255,255,.025)",borderRadius:7,border:"1px solid rgba(255,255,255,.04)",marginBottom:5},
metaRow:{display:"flex",flexWrap:"wrap",gap:7,marginTop:4},
meta:{fontSize:10,color:"rgba(232,230,225,.35)",display:"flex",alignItems:"center",gap:3},
empty:{textAlign:"center",padding:"36px 16px"},
emptyT:{fontSize:12,color:"rgba(232,230,225,.25)",margin:0},
panel:{padding:"12px 16px",background:"rgba(0,0,0,.12)",borderBottom:"1px solid rgba(255,255,255,.04)",maxHeight:"45vh",overflowY:"auto"},
panelHead:{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8},
panelTitle:{fontSize:13,fontWeight:600,margin:0,display:"flex",alignItems:"center",gap:5,color:"#e8e6e1"},
lbl:{display:"block",fontSize:10,color:"rgba(232,230,225,.4)",marginBottom:2,fontWeight:500},
inp:{width:"100%",padding:"6px 9px",background:"rgba(255,255,255,.05)",border:"1px solid rgba(255,255,255,.07)",borderRadius:6,color:"#e8e6e1",fontSize:12,outline:"none",boxSizing:"border-box"},
xBtn:{background:"none",border:"none",color:"rgba(232,230,225,.3)",cursor:"pointer",padding:2,display:"flex"},
saveBtn:{flex:1,padding:"8px 12px",background:"linear-gradient(135deg,#5dafb8,#7c6fe0)",border:"none",borderRadius:6,color:"#fff",fontSize:12,fontWeight:600,cursor:"pointer",width:"100%"},
loadWrap:{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",minHeight:"100vh",background:"#0f1923",gap:12},
loadText:{color:"rgba(232,230,225,.3)",fontSize:11,margin:0},
};
