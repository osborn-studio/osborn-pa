// app-board.jsx — 目标看板：8列、拖拽、卡片、完成/归档/状态扩展
import { useState, useEffect } from "react";
import { I, S, COLS, COL_IDS, todayStr, enrichTitle } from "./app-shell";

// 状态扩展：未完成目标可标记为 in_progress / blocked / deferred / cancelled
const STATUS_CFG = {
  todo:        { label: "待办",    color: "rgba(232,230,225,.25)", emoji: "" },
  in_progress: { label: "进行中",  color: "#5dafb8",               emoji: "🔄" },
  blocked:     { label: "卡住了",  color: "#e85d5d",               emoji: "🚫" },
  deferred:    { label: "推迟",    color: "#e8a93e",               emoji: "⏸" },
  cancelled:   { label: "取消",    color: "rgba(232,230,225,.2)",  emoji: "✖" },
};
const STATUS_CYCLE = ["todo","in_progress","blocked","deferred","cancelled"];

// 目标看板（8列横向滚动）
export default function GoalBoard({goals,onMove,onToggle,onDelete,onArchive,onAdd,onStatus}){
  const [addCol,setAddCol]=useState(null);const [addTxt,setAddTxt]=useState("");
  const [menu,setMenu]=useState(null);const [dragId,setDragId]=useState(null);const [overCol,setOverCol]=useState(null);
  useEffect(()=>{if(!menu)return;const h=e=>{if(!e.target.closest('[data-cm]'))setMenu(null);};document.addEventListener("click",h);return()=>document.removeEventListener("click",h);},[menu]);
  const sub=()=>{if(addTxt.trim()&&addCol){onAdd(enrichTitle(addTxt.trim()),addCol);setAddTxt("");setAddCol(null);}};
  return(
    <div style={S.boardScroll}><div style={S.boardTrack}>
      {COLS.map(col=>{const items=goals.filter(g=>g.column===col.id);const pend=items.filter(g=>!g.done);const done=items.filter(g=>g.done);
        return(<div key={col.id} style={{...S.column,...(overCol===col.id?{background:"rgba(93,175,184,.08)",borderColor:"rgba(93,175,184,.3)"}:{})}}
          onDragOver={e=>{e.preventDefault();setOverCol(col.id);}} onDrop={e=>{e.preventDefault();if(dragId)onMove(dragId,col.id);setDragId(null);setOverCol(null);}} onDragLeave={()=>setOverCol(null)}>
          <div style={S.colHdr}><div style={{display:"flex",alignItems:"center",gap:8}}><div style={{...S.colDot,background:col.color}}/><span style={S.colTitle}>{col.label}</span><span style={S.colCount}>{pend.length}</span></div></div>
          <div style={S.colBody}>
            {pend.map(g=><GCard key={g.id} g={g} col={col} onToggle={onToggle} onDelete={onDelete} onArchive={onArchive} onMove={onMove} onStatus={onStatus} menu={menu} setMenu={setMenu} setDragId={setDragId} dragId={dragId}/>)}
            {done.length>0&&<div style={{padding:"4px 0",fontSize:10,color:"rgba(232,230,225,.25)",fontWeight:600}}>已完成 ({done.length})</div>}
            {done.map(g=><GCard key={g.id} g={g} col={col} onToggle={onToggle} onDelete={onDelete} onArchive={onArchive} onMove={onMove} onStatus={onStatus} menu={menu} setMenu={setMenu} setDragId={setDragId} dragId={dragId}/>)}
            {addCol===col.id
              ?(<div style={{display:"flex",flexDirection:"column",gap:6}}><textarea style={S.addInp} placeholder="输入目标…" value={addTxt} onChange={e=>setAddTxt(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();sub();}}} autoFocus rows={2}/><div style={{display:"flex",gap:6}}><button style={S.addSubmit} onClick={sub}>添加</button><button style={S.addCancel} onClick={()=>{setAddCol(null);setAddTxt("");}}><I.X/></button></div></div>)
              :<button style={S.addCardBtn} onClick={()=>{setAddCol(col.id);setAddTxt("");}}><I.Plus/> 添加卡片</button>
            }
          </div>
        </div>);
      })}
    </div></div>
  );
}

// 单张目标卡片（含拖拽、菜单、完成/归档/删除/状态标记）
function GCard({g,col,onToggle,onDelete,onArchive,onMove,onStatus,menu,setMenu,setDragId,dragId}){
  const open=menu===g.id;const ci=COL_IDS.indexOf(g.column);
  const st=g.status||"todo";const sc=STATUS_CFG[st]||STATUS_CFG.todo;
  return(
    <div draggable onDragStart={()=>setDragId(g.id)} onDragEnd={()=>setDragId(null)}
      style={{...S.card,borderLeftColor:g.color||col.color,opacity:dragId===g.id?0.4:g.done||st==="cancelled"?0.5:1,cursor:"grab"}}>
      <div style={S.cardTop}>
        <div style={{marginTop:2,flexShrink:0}}><I.Grip/></div>
        <button style={{...S.ckBox,background:g.done?"#5dafb8":"transparent",borderColor:g.done?"#5dafb8":"rgba(255,255,255,.2)"}} onClick={()=>onToggle(g.id)}>{g.done&&<I.Check/>}</button>
        <div style={{flex:1}}>
          <p style={{...S.cardText,textDecoration:g.done||st==="cancelled"?"line-through":"none"}}>{g.text}</p>
          {!g.done&&st!=="todo"&&<span style={{fontSize:9,color:sc.color,fontWeight:600}}>{sc.emoji} {sc.label}</span>}
        </div>
        <div style={{position:"relative"}} data-cm>
          <button style={S.dotBtn} onClick={e=>{e.stopPropagation();setMenu(open?null:g.id);}}><I.Dots/></button>
          {open&&(<div style={S.cardMenu}>
            {ci>0&&<button style={S.mi} onClick={()=>{onMove(g.id,COL_IDS[ci-1]);setMenu(null);}}><I.ArrowL/> {COLS[ci-1].short}</button>}
            {ci<COL_IDS.length-1&&<button style={S.mi} onClick={()=>{onMove(g.id,COL_IDS[ci+1]);setMenu(null);}}><I.ArrowR/> {COLS[ci+1].short}</button>}
            <div style={S.mdiv}/>
            {COLS.filter(c=>c.id!==g.column).map(c=><button key={c.id} style={S.mis} onClick={()=>{onMove(g.id,c.id);setMenu(null);}}><div style={{width:5,height:5,borderRadius:3,background:c.color}}/>{c.short}</button>)}
            {!g.done&&<><div style={S.mdiv}/>
              {STATUS_CYCLE.filter(s=>s!==st).map(s=><button key={s} style={{...S.mis,color:STATUS_CFG[s].color}} onClick={()=>{onStatus(g.id,s);setMenu(null);}}>{STATUS_CFG[s].emoji||"·"} {STATUS_CFG[s].label}</button>)}
            </>}
            <div style={S.mdiv}/>
            {g.done&&<button style={{...S.mi,color:"#34A853"}} onClick={()=>{onArchive(g.id);setMenu(null);}}><I.Archive/> 归档</button>}
            <button style={{...S.mi,color:"#e85d5d"}} onClick={()=>{onDelete(g.id);setMenu(null);}}><I.Trash/> 删除</button>
          </div>)}
        </div>
      </div>
    </div>
  );
}
