'use client';
// app-schedule.jsx — 日程安排：时间线、新增日程 + Google Calendar 拉取 (P1)
import { useState, useEffect, useCallback } from "react";
import { I, S, todayStr, enrichTitle } from "./lib";
import MicButton from "./MicButton";

const GCAL_CACHE_KEY = "humaner_gcal_cache";
const GCAL_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// 底部弹出层容器
function Overlay({children,onClose}){
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,.55)",backdropFilter:"blur(3px)",display:"flex",alignItems:"flex-end",justifyContent:"center",zIndex:100}} onClick={onClose}>
      <div style={{width:"100%",maxWidth:480,background:"#1a2a3a",borderTop:"1px solid rgba(255,255,255,.08)",borderRadius:"14px 14px 0 0",padding:"20px 16px 28px"}} onClick={e=>e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

// 新增日程弹窗
function AddSchModal({onSave,onClose}){
  const [f,setF]=useState({title:"",time:"",endTime:"",location:""});
  return(
    <Overlay onClose={onClose}>
      <h3 style={{fontSize:15,fontWeight:600,margin:"0 0 14px",color:"#e8e6e1"}}>新增日程</h3>
      <div style={{marginBottom:10}}>
        <label style={S.lbl}>名称</label>
        <div style={{display:"flex",gap:6,alignItems:"center"}}>
          <input style={{...S.inp,flex:1}} placeholder="和谁做什么，或点麦克风说话…" value={f.title} onChange={e=>setF({...f,title:e.target.value})} autoFocus/>
          <MicButton onTranscript={t=>setF(p=>({...p,title:t}))} style={{height:32}} />
        </div>
      </div>
      <div style={{display:"flex",gap:8}}>
        <div style={{flex:1}}><label style={S.lbl}>开始</label><input style={S.inp} type="time" value={f.time} onChange={e=>setF({...f,time:e.target.value})}/></div>
        <div style={{flex:1}}><label style={S.lbl}>结束</label><input style={S.inp} type="time" value={f.endTime} onChange={e=>setF({...f,endTime:e.target.value})}/></div>
      </div>
      <div style={{marginTop:10}}><label style={S.lbl}>地点</label><input style={S.inp} placeholder="在哪里" value={f.location} onChange={e=>setF({...f,location:e.target.value})}/></div>
      <div style={{display:"flex",gap:8,marginTop:14}}>
        <button style={{flex:1,padding:"8px",background:"rgba(255,255,255,.05)",border:"1px solid rgba(255,255,255,.08)",borderRadius:7,color:"rgba(232,230,225,.55)",fontSize:12,cursor:"pointer"}} onClick={onClose}>取消</button>
        <button style={S.saveBtn} onClick={()=>{if(f.title.trim())onSave({title:enrichTitle(f.title.trim()),time:f.time||null,endTime:f.endTime||null,location:f.location?enrichTitle(f.location):null});}}>添加</button>
      </div>
    </Overlay>
  );
}

// 从 GCal event 提取本地 HH:MM 时间字符串
function gcalEventTime(ev, field) {
  const raw = ev[field]?.dateTime;
  if (!raw) return null;
  const d = new Date(raw);
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Shanghai" });
}

// 自动刷新 accessToken（调用服务端代理，credentials 在 Vercel env）
async function autoRefreshToken(gcal, onGcalUpdate) {
  try {
    const resp = await fetch("/api/gcal-refresh", { method: "POST" });
    if (!resp.ok) return null;
    const { access_token } = await resp.json();
    if (!access_token) return null;
    const updated = { ...gcal, accessToken: access_token };
    // 持久化到 localStorage
    localStorage.setItem("tidecal:gcal-config-v3", JSON.stringify(updated));
    // 通知父组件更新状态，避免下次渲染仍用旧 token
    onGcalUpdate?.(updated);
    return access_token;
  } catch {
    return null;
  }
}

// 日程视图（今日时间线 + 来自目标看板的有时间目标 + Google Calendar）
export default function ScheduleView({schedules,setSchedules,goals,gcal,onGcalUpdate}){
  const [showAdd,setShowAdd]=useState(false);
  const [gcalEvents,setGcalEvents]=useState([]);
  const [gcalLoading,setGcalLoading]=useState(false);
  const [toast,setToast]=useState(null); // { msg, type: "warn"|"err" }

  const showToast = useCallback((msg, type="warn") => {
    setToast({msg, type});
    setTimeout(()=>setToast(null), 4000);
  }, []);

  // 拉取 GCal 事件（带缓存，支持多日历）
  const fetchGcal = useCallback(async (force=false) => {
    const activeCals = (gcal?.calendars || []).filter(c => c.calendarId);
    if (activeCals.length === 0) {
      showToast("请在设置中填写 Calendar ID（Google 日历 ID）", "warn");
      return;
    }

    // 优先从服务端刷新 token（/api/gcal-refresh），回退到 Settings 里手动填的
    let token = gcal?.accessToken;
    const serverToken = await autoRefreshToken(gcal, onGcalUpdate);
    if (serverToken) {
      token = serverToken;
    } else if (!token) {
      showToast("请先在设置中连接 Google Calendar", "warn");
      return;
    }
    // 缓存 key 包含所有 calendarId，确保配置变化时缓存失效
    const cacheKey = activeCals.map(c => c.calendarId).join(",");

    // 检查缓存
    if (!force) {
      try {
        const cached = JSON.parse(localStorage.getItem(GCAL_CACHE_KEY) || "null");
        if (cached && Date.now() - cached.fetchedAt < GCAL_CACHE_TTL && cached.cacheKey === cacheKey) {
          setGcalEvents(cached.events);
          return;
        }
      } catch {}
    }

    setGcalLoading(true);
    try {
      const now = new Date();
      const in7days = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      const today = todayStr();
      const allEvents = [];

      for (const cal of activeCals) {
        const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.calendarId)}/events?timeMin=${now.toISOString()}&timeMax=${in7days.toISOString()}&singleEvents=true&orderBy=startTime`;

        const ctrl = new AbortController();
        const timeoutId = setTimeout(() => ctrl.abort(), 8000);

        let resp, activeToken = token;
        try {
          resp = await fetch(url, {
            headers: { Authorization: `Bearer ${activeToken}` },
            signal: ctrl.signal,
          });
        } catch (err) {
          clearTimeout(timeoutId);
          if (err.name === "AbortError") {
            showToast("网络超时，显示缓存数据（离线模式）", "warn");
          } else {
            showToast("GCal 加载失败", "err");
          }
          break;
        }
        clearTimeout(timeoutId);

        if (resp.status === 401) {
          // 尝试自动刷新 token
          const newToken = await autoRefreshToken(gcal, onGcalUpdate);
          if (newToken) {
            activeToken = newToken;
            // 用新 token 重试本次请求
            try {
              const retryResp = await fetch(url, { headers: { Authorization: `Bearer ${activeToken}` } });
              if (retryResp.ok) {
                resp = retryResp; // 继续用下面的解析逻辑
              } else {
                showToast("Google 授权已过期，请在设置中重新连接", "err");
                return;
              }
            } catch {
              showToast("Google 授权已过期，请在设置中重新连接", "err");
              return;
            }
          } else {
            showToast("Google 授权已过期，请在设置中重新连接", "err");
            try {
              const cached = JSON.parse(localStorage.getItem(GCAL_CACHE_KEY) || "null");
              if (cached?.events) setGcalEvents(cached.events);
            } catch {}
            return;
          }
        }
        if (resp.status === 403) {
          showToast("API 配额超限，显示缓存数据", "warn");
          try {
            const cached = JSON.parse(localStorage.getItem(GCAL_CACHE_KEY) || "null");
            if (cached?.events) setGcalEvents(cached.events);
          } catch {}
          return;
        }
        if (!resp.ok) {
          showToast(`GCal 请求失败 (${resp.status})`, "err");
          continue;
        }

        const data = await resp.json();
        const events = (data.items || [])
          .filter(ev => ev.start?.dateTime || ev.start?.date)
          .map(ev => {
            const startDt = ev.start?.dateTime || ev.start?.date;
            const evDate = startDt?.slice(0, 10); // YYYY-MM-DD
            return {
              id: `${cal.id}-${ev.id}`,
              title: ev.summary || "(无标题)",
              time: gcalEventTime(ev, "start"),
              endTime: gcalEventTime(ev, "end"),
              date: evDate,
              location: ev.location || null,
              source: "gcal",
              calColor: cal.color || "#4285f4",
            };
          });
        allEvents.push(...events);
      }

      setGcalEvents(allEvents);
      localStorage.setItem(GCAL_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), cacheKey, events: allEvents }));
    } catch (err) {
      showToast("GCal 加载失败", "err");
      try {
        const cached = JSON.parse(localStorage.getItem(GCAL_CACHE_KEY) || "null");
        if (cached?.events) setGcalEvents(cached.events);
      } catch {}
    } finally {
      setGcalLoading(false);
    }
  }, [gcal, showToast]);

  useEffect(() => {
    fetchGcal();
  }, [fetchGcal]);

  const today = todayStr();
  const todayS = schedules.filter(s => s.date === today).map(s => ({ ...s, source: "manual", date: today }));
  const timedGoals = goals.filter(g => g.startTime && (g.column==="today"||g.column==="tomorrow") && !g.done);

  // 合并所有事件，按日期+时间排序
  const allEvents = [
    ...todayS.filter(s => s.time),
    ...gcalEvents.filter(e => e.time),
  ].sort((a,b) => {
    const da = (a.date||today) + (a.time||"");
    const db = (b.date||today) + (b.time||"");
    return da.localeCompare(db);
  });

  // 按日期分组
  const byDate = {};
  allEvents.forEach(e => {
    const d = e.date || today;
    if (!byDate[d]) byDate[d] = [];
    byDate[d].push(e);
  });
  const sortedDates = Object.keys(byDate).sort();

  const dateLabel = (d) => {
    if (d === today) return "今天";
    const tomorrow = (() => { const dt = new Date(); dt.setDate(dt.getDate()+1); return dt.toLocaleDateString("sv",{timeZone:"Asia/Shanghai"}).slice(0,10); })();
    if (d === tomorrow) return "明天";
    const dt = new Date(d+"T00:00:00");
    return dt.toLocaleDateString("zh-CN",{month:"long",day:"numeric",weekday:"short"});
  };

  const totalCount = todayS.length + gcalEvents.length;

  return(
    <div style={{padding:"0 4px"}}>
      {/* Toast */}
      {toast && (
        <div style={{
          position:"fixed", top:16, left:"50%", transform:"translateX(-50%)",
          background: toast.type==="err" ? "#7f2020" : "#2a3a2a",
          color:"#e8e6e1", padding:"8px 16px", borderRadius:8, fontSize:13,
          zIndex:200, maxWidth:320, textAlign:"center",
          boxShadow:"0 4px 12px rgba(0,0,0,.4)"
        }}>
          {toast.msg}
        </div>
      )}

      <div style={S.secHead}>
        <h2 style={S.secTitle}>今日日程 · {totalCount} 项</h2>
        <div style={{display:"flex",gap:6,alignItems:"center"}}>
          {gcal?.accessToken && (
            <button
              onClick={()=>fetchGcal(true)}
              disabled={gcalLoading}
              style={{
                padding:"4px 8px", background:"rgba(255,255,255,.05)",
                border:"1px solid rgba(255,255,255,.08)", borderRadius:6,
                color:"rgba(232,230,225,.6)", fontSize:11, cursor:"pointer"
              }}
            >
              {gcalLoading ? "⏳" : "↻ 刷新"}
            </button>
          )}
          <button style={S.addBtn2} onClick={()=>setShowAdd(true)}><I.Plus/> 新增</button>
        </div>
      </div>

      {timedGoals.length>0&&(
        <><p style={S.subLbl}>📌 目标看板自动列入</p>
        {timedGoals.map(g=>(
          <div key={g.id} style={{...S.schCard,marginBottom:6,marginLeft:12,marginRight:12,borderLeft:"3px solid #5dafb8"}}>
            <p style={S.cardText}>{g.text}</p>
            <div style={S.metaRow}><span style={S.meta}><I.Clock/> {g.startTime}{g.endTime?` – ${g.endTime}`:""}</span></div>
          </div>
        ))}</>
      )}

      {sortedDates.map(date => {
        const items = byDate[date];
        return (
          <div key={date}>
            <p style={{...S.subLbl, marginTop: date===today?0:12}}>
              {dateLabel(date)} <span style={{fontSize:10,color:"rgba(232,230,225,.3)"}}>{date}</span>
            </p>
            {items.map((s,i)=>(
              <div key={s.id} style={{display:"flex",gap:10,padding:"0 12px",minHeight:60}}>
                <div style={{display:"flex",flexDirection:"column",alignItems:"center",width:48}}>
                  <span style={{fontSize:12,fontWeight:600,color:"#5dafb8"}}>{s.time?.slice(0,5)}</span>
                  <div style={{width:7,height:7,borderRadius:4,background:"#5dafb8",marginTop:5}}/>
                  {i<items.length-1&&<div style={{flex:1,width:1,background:"rgba(93,175,184,.18)",marginTop:3}}/>}
                </div>
                <div style={S.schCard}>
                  <div style={{display:"flex",alignItems:"center",gap:5}}>
                    {s.source==="gcal" && (
                      <span style={{fontSize:9,fontWeight:700,background:s.calColor||"#4285f4",color:"#fff",borderRadius:3,padding:"1px 4px",letterSpacing:"0.02em"}}>G</span>
                    )}
                    <p style={{...S.cardText,margin:0}}>{s.title}</p>
                  </div>
                  <div style={S.metaRow}>
                    {s.endTime&&<span style={S.meta}><I.Clock/> {s.time?.slice(0,5)} – {s.endTime?.slice(0,5)}</span>}
                    {s.location&&<span style={S.meta}><I.Pin/> {s.location}</span>}
                  </div>
                </div>
              </div>
            ))}
          </div>
        );
      })}

      {totalCount===0&&timedGoals.length===0&&(
        <div style={S.empty}><p style={{fontSize:32,margin:"0 0 8px"}}>📅</p><p style={S.emptyT}>今天没有安排</p></div>
      )}
      {showAdd&&<AddSchModal onSave={s=>{setSchedules(p=>[...p,{...s,id:"s"+Date.now(),date:todayStr(),synced:false,syncedTo:null}]);setShowAdd(false);}} onClose={()=>setShowAdd(false)}/>}
    </div>
  );
}
