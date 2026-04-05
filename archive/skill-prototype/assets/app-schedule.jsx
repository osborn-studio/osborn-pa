// app-schedule.jsx — 日程安排：时间线、新增日程
import { useState } from "react";
import { I, S, todayStr, enrichTitle } from "./app-shell";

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
      <div style={{marginBottom:10}}><label style={S.lbl}>名称</label><input style={S.inp} placeholder="和谁做什么…" value={f.title} onChange={e=>setF({...f,title:e.target.value})} autoFocus/></div>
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

// 日程视图（今日时间线 + 来自目标看板的有时间目标）
export default function ScheduleView({schedules,setSchedules,goals,gcal}){
  const [showAdd,setShowAdd]=useState(false);
  const todayS=schedules.filter(s=>s.date===todayStr());
  const timed=todayS.filter(s=>s.time).sort((a,b)=>a.time.localeCompare(b.time));
  const timedGoals=goals.filter(g=>g.startTime&&(g.column==="today"||g.column==="tomorrow")&&!g.done);
  return(
    <div style={{padding:"0 4px"}}>
      <div style={S.secHead}>
        <h2 style={S.secTitle}>今日日程 · {todayS.length} 项</h2>
        <button style={S.addBtn2} onClick={()=>setShowAdd(true)}><I.Plus/> 新增</button>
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
      {timed.map((s,i)=>(
        <div key={s.id} style={{display:"flex",gap:10,padding:"0 12px",minHeight:60}}>
          <div style={{display:"flex",flexDirection:"column",alignItems:"center",width:48}}>
            <span style={{fontSize:12,fontWeight:600,color:"#5dafb8"}}>{s.time?.slice(0,5)}</span>
            <div style={{width:7,height:7,borderRadius:4,background:"#5dafb8",marginTop:5}}/>
            {i<timed.length-1&&<div style={{flex:1,width:1,background:"rgba(93,175,184,.18)",marginTop:3}}/>}
          </div>
          <div style={S.schCard}>
            <p style={S.cardText}>{s.title}</p>
            <div style={S.metaRow}>
              {s.endTime&&<span style={S.meta}><I.Clock/> {s.time?.slice(0,5)} – {s.endTime?.slice(0,5)}</span>}
              {s.location&&<span style={S.meta}><I.Pin/> {s.location}</span>}
            </div>
          </div>
        </div>
      ))}
      {todayS.length===0&&timedGoals.length===0&&(
        <div style={S.empty}><p style={{fontSize:32,margin:"0 0 8px"}}>📅</p><p style={S.emptyT}>今天没有安排</p></div>
      )}
      {showAdd&&<AddSchModal onSave={s=>{setSchedules(p=>[...p,{...s,id:"s"+Date.now(),date:todayStr(),synced:false,syncedTo:null}]);setShowAdd(false);}} onClose={()=>setShowAdd(false)}/>}
    </div>
  );
}
