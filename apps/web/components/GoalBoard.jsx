'use client';
// app-board.jsx — 目标看板：8列、拖拽、卡片、完成/归档/状态扩展
// L1 缓存路径：本组件不直接 fetch；goals 由父组件 TideCalendar 透传，TideCalendar
// 内部接入了 lib/local/repos/goal.js（先读 IDB 缓存 → 后台拉 /api/life/goals →
// 网络成功后 goalRepo.replaceGoals 回写缓存）。本文件保持 props-driven 渲染。
import { useState, useEffect, useRef, useLayoutEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { I, S, COLS, COL_IDS, todayStr, enrichTitle } from "./lib";
import { extractGoalDueDate, formatGoalDueDate } from "./goal-metadata";
import { sortGoalsForBoard } from "./goal-priority";
import MicButton from "./MicButton";

// 状态扩展：未完成目标可标记为 in_progress / blocked / deferred / cancelled
const STATUS_CFG = {
  todo:        { label: "待办",    color: "rgba(232,230,225,.25)", emoji: "" },
  in_progress: { label: "进行中",  color: "#5dafb8",               emoji: "🔄" },
  blocked:     { label: "卡住了",  color: "#e85d5d",               emoji: "🚫" },
  deferred:    { label: "推迟",    color: "#e8a93e",               emoji: "⏸" },
  cancelled:   { label: "取消",    color: "rgba(232,230,225,.2)",  emoji: "✖" },
};
const STATUS_CYCLE = ["todo","in_progress","blocked","deferred","cancelled"];
const HIDDEN_COLUMNS_STORAGE_KEY = "tidecal:goal-board-hidden-columns-v1";
const REQUIRED_COLUMN_IDS = new Set(["inbox"]);
const LABEL_COLOR_SWATCHES = ["#5dafb8", "#e8a93e", "#e07c6f", "#6bbb6b", "#4a9fd6", "#b86fd0", "#d4a96a", "#8b95a1"];

function loadHiddenColumnIds() {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(HIDDEN_COLUMNS_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter(id => COL_IDS.includes(id) && !REQUIRED_COLUMN_IDS.has(id)) : [];
  } catch {
    return [];
  }
}

function saveHiddenColumnIds(ids) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Local view preference only; failing to save should not block the board.
  }
}

// ── 时间提取：从目标文字中解析 HH:MM 或 HH:MM-HH:MM ──────────────────────
function extractTime(text) {
  // "14:30 恒隆广场见老胡" → { start: "14:30", end: "15:30" }
  // "10:00-12:00 万体馆打羽毛球" → { start: "10:00", end: "12:00" }
  const range = text.match(/(\d{1,2})[：:](\d{2})\s*[-–~到]\s*(\d{1,2})[：:](\d{2})/);
  if (range) return { start: `${range[1].padStart(2,"0")}:${range[2]}`, end: `${range[3].padStart(2,"0")}:${range[4]}` };
  const single = text.match(/(\d{1,2})[：:](\d{2})/);
  if (single) {
    const h = parseInt(single[1],10), m = single[2];
    return { start: `${String(h).padStart(2,"0")}:${m}`, end: `${String(Math.min(h+1,23)).padStart(2,"0")}:${m}` };
  }
  return { start: "", end: "" };
}

// ── 目标→日程 两步弹窗：① 确认时间 → ② 追问目的 ─────────────────────────
function ToScheduleModal({ goal, onConfirm, onCancel }) {
  const parsed = extractTime(goal.text);
  const [step, setStep] = useState(1); // 1=时间确认, 2=追问目的
  const [date, setDate] = useState(todayStr());
  const [start, setStart] = useState(parsed.start);
  const [end, setEnd] = useState(parsed.end);
  const [cat, setCat] = useState("Work");
  const [purpose, setPurpose] = useState("");
  const [schedOpts, setSchedOpts] = useState(null);
  const cats = [["Work","💼"],["Event","📌"],["Family","🏠"]];

  const goStep2 = () => {
    setSchedOpts({ date, timeStart:start||null, timeEnd:end||null, category:cat });
    setStep(2);
  };

  const finish = () => {
    onConfirm({ ...schedOpts, purpose: purpose.trim() || null });
  };

  const skipPurpose = () => {
    onConfirm({ ...schedOpts, purpose: null });
  };

  const overlay = { position:"fixed",inset:0,background:"rgba(0,0,0,.6)",zIndex:9999,display:"flex",alignItems:"center",justifyContent:"center" };
  const card = { background:"#1a1a1a",border:"1px solid rgba(255,255,255,.08)",borderRadius:12,padding:16,width:280,maxWidth:"90vw" };

  if (step === 2) return (
    <div style={overlay} onClick={skipPurpose}>
      <div style={card} onClick={e=>e.stopPropagation()}>
        <p style={{ margin:"0 0 6px",fontSize:13,fontWeight:600,color:"#5dafb8" }}>🎯 这件事想达到什么目的？</p>
        <p style={{ margin:"0 0 10px",fontSize:11,color:"rgba(232,230,225,.4)",lineHeight:1.4 }}>
          已移到日程：{goal.text.slice(0,30)}{goal.text.length>30?"…":""}
        </p>
        <textarea
          style={{ ...S.addInp,padding:"8px",fontSize:12,minHeight:60 }}
          placeholder="例如：确认合作意向并敲定下一步时间表…"
          value={purpose} onChange={e=>setPurpose(e.target.value)}
          onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();finish();}}}
          autoFocus
        />
        <div style={{ display:"flex",gap:6,marginTop:10 }}>
          <button onClick={finish} disabled={!purpose.trim()}
            style={{ flex:1,padding:"7px 0",borderRadius:7,border:"none",background:purpose.trim()?"#5dafb8":"rgba(93,175,184,.3)",color:"#111",fontSize:12,fontWeight:600,cursor:purpose.trim()?"pointer":"default" }}>
            添加为今日目标
          </button>
          <button onClick={skipPurpose}
            style={{ padding:"7px 12px",borderRadius:7,border:"1px solid rgba(255,255,255,.08)",background:"transparent",color:"rgba(232,230,225,.4)",fontSize:12,cursor:"pointer" }}>
            跳过
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div style={overlay} onClick={onCancel}>
      <div style={card} onClick={e=>e.stopPropagation()}>
        <p style={{ margin:"0 0 10px",fontSize:13,fontWeight:600,color:"#e8e6e1" }}>📅 移到日程</p>
        <p style={{ margin:"0 0 12px",fontSize:11,color:"rgba(232,230,225,.5)",lineHeight:1.4 }}>{goal.text}</p>
        <div style={{ display:"flex",gap:6,marginBottom:8 }}>
          <div style={{ flex:1 }}>
            <label style={{ fontSize:10,color:"rgba(232,230,225,.4)" }}>日期</label>
            <input type="date" value={date} onChange={e=>setDate(e.target.value)} style={{ ...S.addInp,padding:"4px 6px",fontSize:12 }} />
          </div>
        </div>
        <div style={{ display:"flex",gap:6,marginBottom:8 }}>
          <div style={{ flex:1 }}>
            <label style={{ fontSize:10,color:"rgba(232,230,225,.4)" }}>开始</label>
            <input type="time" value={start} onChange={e=>setStart(e.target.value)} style={{ ...S.addInp,padding:"4px 6px",fontSize:12 }} />
          </div>
          <div style={{ flex:1 }}>
            <label style={{ fontSize:10,color:"rgba(232,230,225,.4)" }}>结束</label>
            <input type="time" value={end} onChange={e=>setEnd(e.target.value)} style={{ ...S.addInp,padding:"4px 6px",fontSize:12 }} />
          </div>
        </div>
        <div style={{ display:"flex",gap:4,marginBottom:12 }}>
          {cats.map(([c,icon])=>(
            <button key={c} onClick={()=>setCat(c)}
              style={{ flex:1,padding:"5px 0",borderRadius:6,fontSize:11,cursor:"pointer",border:cat===c?"1px solid rgba(93,175,184,.4)":"1px solid rgba(255,255,255,.06)",background:cat===c?"rgba(93,175,184,.15)":"rgba(255,255,255,.03)",color:cat===c?"#5dafb8":"rgba(232,230,225,.4)" }}>
              {icon} {c}
            </button>
          ))}
        </div>
        <div style={{ display:"flex",gap:6 }}>
          <button onClick={goStep2}
            style={{ flex:1,padding:"7px 0",borderRadius:7,border:"none",background:"#5dafb8",color:"#111",fontSize:12,fontWeight:600,cursor:"pointer" }}>
            确认移到日程
          </button>
          <button onClick={onCancel}
            style={{ padding:"7px 12px",borderRadius:7,border:"1px solid rgba(255,255,255,.08)",background:"transparent",color:"rgba(232,230,225,.4)",fontSize:12,cursor:"pointer" }}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}

function goalLabel(goal) {
  const name = (goal?.labelName || "").trim();
  const color = goal?.labelColor || (name ? goal?.color : null);
  return name || color ? { name, color: color || "#5dafb8" } : null;
}

function GoalLabelChip({ goal }) {
  const label = goalLabel(goal);
  if (!label?.name) return null;
  return (
    <span
      className="goal-card-label-chip"
      style={{
        display:"inline-flex",
        alignItems:"center",
        gap:4,
        maxWidth:"100%",
        padding:"2px 6px",
        borderRadius:999,
        border:`1px solid ${label.color}55`,
        background:`${label.color}18`,
        color:label.color,
        fontSize:9,
        fontWeight:700,
        lineHeight:1.2,
      }}
      title={label.name}
    >
      <span style={{width:5,height:5,borderRadius:5,background:label.color,flexShrink:0}} />
      <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{label.name}</span>
    </span>
  );
}

function collectLabelOptions(goals) {
  const seen = new Map();
  for (const goal of goals || []) {
    const name = (goal?.labelName || "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) seen.set(key, { name, color: goal?.labelColor || "#5dafb8" });
  }
  return Array.from(seen.values()).slice(0, 16);
}

function CardEditorModal({ goal, mode = "edit", labelOptions = [], onSave, onClose, onArchive, onDelete, onSchedule }) {
  const [draft,setDraft]=useState({
    text: goal?.text || "",
    note: goal?.note || "",
    labelName: goal?.labelName || "",
    labelColor: goal?.labelColor || goal?.color || LABEL_COLOR_SWATCHES[0],
    labelActive: Boolean(goal?.labelName || goal?.labelColor),
  });
  if(!goal) return null;
  const update=(patch)=>setDraft(prev=>({...prev,...patch}));
  const save=()=>{
    const text=draft.text.trim();
    if(!text) return;
    onSave(goal.id,{
      text,
      note:draft.note.trim(),
      labelName:draft.labelName.trim(),
      labelColor:(draft.labelActive||draft.labelName.trim())?draft.labelColor:null,
    });
  };
  const focusLabel = mode === "label";
  return createPortal(
    <div style={editorStyles.overlay} onMouseDown={onClose}>
      <div className="goal-card-editor-modal" style={editorStyles.modal} onMouseDown={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="编辑目标卡片">
        <div className="goal-card-editor-main" style={editorStyles.main}>
          <div style={editorStyles.header}>
            <div>
              <p style={editorStyles.kicker}>目标卡片</p>
              <h2 style={editorStyles.title}>编辑卡片</h2>
            </div>
            <button type="button" aria-label="关闭" onClick={onClose} style={editorStyles.closeBtn}><I.X/></button>
          </div>
          <label style={editorStyles.label}>标题</label>
          <textarea
            value={draft.text}
            onChange={e=>update({text:e.target.value})}
            rows={7}
            style={editorStyles.titleInput}
            autoFocus={!focusLabel}
          />
          <label style={editorStyles.label}>备注</label>
          <textarea
            value={draft.note}
            onChange={e=>update({note:e.target.value})}
            rows={6}
            placeholder="补充上下文、验收标准、关键阻塞…"
            style={editorStyles.noteInput}
          />
        </div>
        <aside className="goal-card-editor-side" style={editorStyles.side}>
          <p style={editorStyles.sideTitle}>标签</p>
          <input
            value={draft.labelName}
            onChange={e=>update({labelName:e.target.value,labelActive:Boolean(e.target.value.trim())||draft.labelActive})}
            placeholder="例如：提升生产力"
            style={editorStyles.input}
            autoFocus={focusLabel}
          />
          <div style={editorStyles.swatches}>
            {LABEL_COLOR_SWATCHES.map(color=>(
              <button
                key={color}
                type="button"
                aria-label={`选择标签颜色 ${color}`}
                onClick={()=>update({labelColor:color,labelActive:true})}
                style={{
                  ...editorStyles.swatch,
                  background:color,
                  outline:draft.labelColor===color?"2px solid rgba(232,230,225,.9)":"none",
                }}
              />
            ))}
          </div>
          {(draft.labelActive||draft.labelName.trim())&&(
            <button
              type="button"
              style={editorStyles.clearLabelBtn}
              onClick={()=>update({labelName:"",labelColor:null,labelActive:false})}
            >
              清除标签
            </button>
          )}
          {labelOptions.length>0&&(
            <div style={editorStyles.labelPicker} aria-label="已有标签">
              <p style={editorStyles.labelPickerTitle}>已有标签</p>
              <div style={editorStyles.labelPickerList}>
                {labelOptions.map(label=>(
                  <button
                    key={`${label.name}-${label.color}`}
                    type="button"
                    title={label.name}
                    aria-label={`选择标签 ${label.name}`}
                    onClick={()=>update({labelName:label.name,labelColor:label.color,labelActive:true})}
                    style={{
                      ...editorStyles.labelOption,
                      borderColor:draft.labelName.trim()===label.name&&draft.labelColor===label.color?`${label.color}aa`:"rgba(255,255,255,.08)",
                      background:draft.labelName.trim()===label.name&&draft.labelColor===label.color?`${label.color}22`:"rgba(255,255,255,.035)",
                    }}
                  >
                    <span style={{...editorStyles.labelOptionDot,background:label.color}} />
                    <span style={editorStyles.labelOptionText}>{label.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div style={editorStyles.preview}>
            <GoalLabelChip goal={{labelName:draft.labelName,labelColor:draft.labelColor}} />
          </div>
          <div style={S.mdiv}/>
          {!goal.done&&<button type="button" style={editorStyles.actionBtn} onClick={()=>{onSchedule(goal);onClose();}}><I.Cal/> 移到日程</button>}
          {typeof onArchive==="function"&&<button type="button" style={editorStyles.actionBtn} onClick={()=>{onArchive(goal.id);onClose();}}><I.Archive/> 归档</button>}
          <button type="button" style={{...editorStyles.actionBtn,color:"#e85d5d"}} onClick={()=>{onDelete(goal.id);onClose();}}><I.Trash/> 删除</button>
          <div style={{flex:1}} />
          <button type="button" style={editorStyles.saveBtn} onClick={save}>保存修改</button>
          <button type="button" style={editorStyles.cancelBtn} onClick={onClose}>取消</button>
        </aside>
      </div>
    </div>,
    document.body,
  );
}

// 目标看板（8列横向滚动）
// onRename(id, text) — 重命名目标卡片标题（Bug #1 fix 2026-05-13）。如果父组件
// 未提供该 prop，编辑功能优雅退化为只读（按 Esc/Blur 还原原文）。
export default function GoalBoard({goals,onMove,onToggle,onDelete,onArchive,onAdd,onStatus,onToSchedule,onRename,onPatchGoal,onCopyColumn,onDeleteColumn,onMoveColumn}){
  const [addCol,setAddCol]=useState(null);const [addTxt,setAddTxt]=useState("");
  const [menu,setMenu]=useState(null);const [dragId,setDragId]=useState(null);const [overCol,setOverCol]=useState(null);
  const [hiddenColumnIds,setHiddenColumnIds]=useState(loadHiddenColumnIds);
  const [schGoal,setSchGoal]=useState(null); // goal being converted to schedule
  const [editor,setEditor]=useState(null); // { goal, mode }
  useEffect(()=>{if(!menu)return;const h=e=>{if(!e.target.closest('[data-cm]'))setMenu(null);};document.addEventListener("click",h);return()=>document.removeEventListener("click",h);},[menu]);
  useEffect(()=>saveHiddenColumnIds(hiddenColumnIds),[hiddenColumnIds]);
  const sub=()=>{if(addTxt.trim()&&addCol){onAdd(enrichTitle(addTxt.trim()),addCol);setAddTxt("");setAddCol(null);}};
  const visibleColumns=COLS.filter(col=>!hiddenColumnIds.includes(col.id));
  const hiddenColumns=COLS.filter(col=>hiddenColumnIds.includes(col.id));
  const labelOptions=useMemo(()=>collectLabelOptions(goals),[goals]);
  const hideColumn=(col,items)=>{
    if(REQUIRED_COLUMN_IDS.has(col.id)) return;
    const cardCount=items.length;
    const impact = cardCount > 0
      ? `删除「${col.label}」会隐藏该看板，并将 ${cardCount} 张卡片迁移到目标 Inbox。`
      : `删除「${col.label}」会隐藏该空看板。`;
    const firstCheck = window.confirm(`${impact}\n\n这是看板级操作，需要再次确认。继续？`);
    if(!firstCheck) return;
    const secondCheck = window.prompt(`请再次确认：输入「${col.short}」以删除该看板。`);
    if(secondCheck !== col.short) return;
    if(cardCount>0&&typeof onDeleteColumn==="function") onDeleteColumn(col.id);
    setHiddenColumnIds(prev=>prev.includes(col.id)?prev:[...prev,col.id]);
    if(addCol===col.id){setAddCol(null);setAddTxt("");}
    if(cardCount===0&&typeof onDeleteColumn==="function") onDeleteColumn(col.id);
  };
  const restoreColumn=id=>setHiddenColumnIds(prev=>prev.filter(item=>item!==id));
  return(<>
    <GoalBoardMicroStyles />
    {schGoal && <ToScheduleModal goal={schGoal} onCancel={()=>setSchGoal(null)} onConfirm={opts=>{if(onToSchedule)onToSchedule(schGoal,opts);setSchGoal(null);}} />}
    {editor&&(
      <CardEditorModal
        goal={editor.goal}
        mode={editor.mode}
        labelOptions={labelOptions}
        onClose={()=>setEditor(null)}
        onSave={(id,patch)=>{if(typeof onPatchGoal==="function")onPatchGoal(id,patch);setEditor(null);}}
        onArchive={onArchive}
        onDelete={onDelete}
        onSchedule={setSchGoal}
      />
    )}
    {hiddenColumns.length>0&&(
      <div style={localStyles.hiddenBar}>
        <span>已隐藏看板</span>
        {hiddenColumns.map(col=>(
          <button key={col.id} type="button" onClick={()=>restoreColumn(col.id)} style={localStyles.restoreChip}>
            恢复 {col.short}
          </button>
        ))}
      </div>
    )}
    <div style={S.boardScroll}><div style={S.boardTrack}>
      {visibleColumns.map(col=>{const items=sortGoalsForBoard(goals.filter(g=>(g.column||"inbox")===col.id));const pend=items.filter(g=>!g.done);
        return(<div key={col.id} style={{...S.column,...(overCol===col.id?{background:"rgba(93,175,184,.08)",borderColor:"rgba(93,175,184,.3)"}:{})}}
          onDragOver={e=>{e.preventDefault();setOverCol(col.id);}} onDrop={e=>{e.preventDefault();if(dragId)onMove(dragId,col.id);setDragId(null);setOverCol(null);}} onDragLeave={()=>setOverCol(null)}>
          <div style={S.colHdr}>
            <div style={{display:"flex",alignItems:"center",gap:8,minWidth:0}}>
              <div style={{...S.colDot,background:col.color,flexShrink:0}}/>
              <span style={{...S.colTitle,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{col.label}</span>
              <span style={S.colCount}>{pend.length}</span>
            </div>
            <ColumnHeaderMenu
              col={col}
              itemCount={items.length}
              canDelete={!REQUIRED_COLUMN_IDS.has(col.id)}
              targetColumns={visibleColumns.filter(target=>target.id!==col.id)}
              onCopy={()=>typeof onCopyColumn==="function"&&onCopyColumn(col.id)}
              onMoveColumn={targetId=>typeof onMoveColumn==="function"&&onMoveColumn(col.id,targetId)}
              onDelete={()=>hideColumn(col,items)}
            />
          </div>
          <div style={S.colBody}>
            {items.map(g=><GCard key={g.id} g={g} col={col} onToggle={onToggle} onDelete={onDelete} onArchive={onArchive} onMove={onMove} onStatus={onStatus} onSchedule={setSchGoal} onRename={onRename} onEdit={(goal,mode="edit")=>setEditor({goal,mode})} menu={menu} setMenu={setMenu} setDragId={setDragId} dragId={dragId}/>)}
            {addCol===col.id
              ?(<div style={{display:"flex",flexDirection:"column",gap:6}}>
                  <textarea style={S.addInp} placeholder="输入目标，或点麦克风说话…" value={addTxt} onChange={e=>setAddTxt(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();sub();}}} autoFocus rows={2}/>
                  <div style={{display:"flex",gap:6,alignItems:"stretch"}}>
                    <button style={S.addSubmit} onClick={sub}>添加</button>
                    <MicButton onTranscript={t=>setAddTxt(t)} />
                    <button style={S.addCancel} onClick={()=>{setAddCol(null);setAddTxt("");}}><I.X/></button>
                  </div>
                </div>)
              :<button style={S.addCardBtn} onClick={()=>{setAddCol(col.id);setAddTxt("");}}><I.Plus/> 添加卡片</button>
            }
          </div>
        </div>);
      })}
    </div></div>
  </>);
}

function ColumnHeaderMenu({ col, itemCount, canDelete, targetColumns, onCopy, onMoveColumn, onDelete }) {
  const [open,setOpen]=useState(false);
  const triggerRef=useRef(null);
  useEffect(()=>{
    if(!open)return;
    const h=e=>{if(!e.target.closest('[data-cm]'))setOpen(false);};
    document.addEventListener("click",h);
    return()=>document.removeEventListener("click",h);
  },[open]);
  return (
    <div data-cm style={{position:"relative",flexShrink:0}}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`${col.label} 更多看板操作`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="更多看板操作"
        onMouseDown={e=>e.stopPropagation()}
        onClick={e=>{e.stopPropagation();setOpen(value=>!value);}}
        style={{...S.dotBtn,width:22,height:20,alignItems:"center",justifyContent:"center",background:open?"rgba(255,255,255,.08)":"transparent"}}
      >
        <I.Dots/>
      </button>
      <CardMenuPortal open={open} anchorRef={triggerRef} onRequestClose={()=>setOpen(false)}>
        <button style={S.mi} onClick={()=>{onCopy();setOpen(false);}}>
          <I.Board/> 复制本看板
        </button>
        <div style={S.mdiv}/>
        <div style={localStyles.menuSectionTitle}>移动到</div>
        {targetColumns.map(target=>(
          <button
            key={target.id}
            style={{...S.mi,opacity:itemCount>0?1:.42,cursor:itemCount>0?"pointer":"not-allowed"}}
            disabled={itemCount===0}
            title={itemCount>0?`将 ${itemCount} 张卡片移动到${target.label}`:"当前看板没有可移动的卡片"}
            onClick={()=>{if(itemCount>0){onMoveColumn(target.id);setOpen(false);}}}
          >
            <span style={{...localStyles.menuDot,background:target.color}} />
            {target.label}
          </button>
        ))}
        <div style={S.mdiv}/>
        <button
          style={{...S.mi,color:canDelete?"#e85d5d":"rgba(232,230,225,.28)",cursor:canDelete?"pointer":"not-allowed"}}
          disabled={!canDelete}
          title={canDelete?`隐藏此看板；${itemCount} 张卡片会迁移到 Inbox`:"目标 Inbox 是兜底列，不能删除"}
          onClick={()=>{if(canDelete){onDelete();setOpen(false);}}}
        >
          <I.Trash/> 删除看板
        </button>
      </CardMenuPortal>
    </div>
  );
}

const localStyles = {
  hiddenBar: { display:"flex",alignItems:"center",gap:6,margin:"8px 10px 0",padding:"6px 8px",border:"1px solid rgba(255,255,255,.06)",borderRadius:8,background:"rgba(13,20,32,.45)",color:"rgba(232,230,225,.45)",fontSize:11,overflowX:"auto" },
  restoreChip: { padding:"4px 7px",border:"1px solid rgba(93,175,184,.2)",borderRadius:999,background:"rgba(93,175,184,.08)",color:"var(--primary)",fontSize:11,cursor:"pointer",whiteSpace:"nowrap" },
  menuSectionTitle: { padding:"5px 9px 3px",color:"rgba(232,230,225,.38)",fontSize:10,fontWeight:800,letterSpacing:0 },
  menuDot: { width:7,height:7,borderRadius:2,flexShrink:0 },
};

const editorStyles = {
  overlay: { position:"fixed",inset:0,zIndex:10000,display:"flex",alignItems:"center",justifyContent:"center",background:"rgba(0,0,0,.62)",padding:16,boxSizing:"border-box" },
  modal: { width:"min(920px, calc(100vw - 32px))",maxHeight:"calc(100vh - 32px)",display:"grid",gridTemplateColumns:"minmax(0,1fr) 260px",background:"var(--bg-2)",border:"1px solid var(--border-glow)",borderRadius:8,overflow:"hidden",boxShadow:"0 18px 50px rgba(0,0,0,.5)" },
  main: { padding:18,minWidth:0,overflowY:"auto" },
  side: { padding:14,borderLeft:"1px solid rgba(255,255,255,.07)",background:"rgba(13,20,32,.42)",display:"flex",flexDirection:"column",gap:8,minHeight:420 },
  header: { display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:12,marginBottom:14 },
  kicker: { margin:0,fontSize:10,color:"rgba(232,230,225,.38)",fontWeight:800,fontFamily:"var(--font-mono)",letterSpacing:0,textTransform:"uppercase" },
  title: { margin:"2px 0 0",fontSize:18,lineHeight:1.2,color:"var(--text)",fontWeight:700 },
  closeBtn: { ...S.xBtn,width:26,height:26,alignItems:"center",justifyContent:"center",borderRadius:6,background:"rgba(255,255,255,.04)" },
  label: { ...S.lbl,marginTop:10,marginBottom:5 },
  titleInput: { ...S.addInp,minHeight:136,fontSize:15,lineHeight:1.45,background:"rgba(13,20,32,.62)",borderColor:"rgba(93,175,184,.24)",borderRadius:6 },
  noteInput: { ...S.addInp,minHeight:116,lineHeight:1.45,background:"rgba(13,20,32,.45)",borderRadius:6 },
  sideTitle: { margin:"0 0 2px",fontSize:12,fontWeight:700,color:"var(--text)" },
  input: { ...S.inp,height:32 },
  swatches: { display:"grid",gridTemplateColumns:"repeat(4, 1fr)",gap:6 },
  swatch: { width:"100%",height:24,border:"1px solid rgba(255,255,255,.12)",borderRadius:5,cursor:"pointer" },
  clearLabelBtn: { alignSelf:"flex-start",padding:0,border:"none",background:"transparent",color:"rgba(232,230,225,.42)",fontSize:10,cursor:"pointer" },
  labelPicker: { display:"flex",flexDirection:"column",gap:6,minWidth:0 },
  labelPickerTitle: { margin:"2px 0 0",fontSize:10,color:"rgba(232,230,225,.38)",fontWeight:800,letterSpacing:0 },
  labelPickerList: { display:"flex",flexWrap:"wrap",gap:6,maxHeight:96,overflowY:"auto",paddingRight:2 },
  labelOption: { minWidth:0,maxWidth:"100%",display:"inline-flex",alignItems:"center",gap:5,padding:"4px 7px",border:"1px solid rgba(255,255,255,.08)",borderRadius:999,color:"rgba(232,230,225,.78)",fontSize:10,fontWeight:700,cursor:"pointer" },
  labelOptionDot: { width:6,height:6,borderRadius:6,flexShrink:0 },
  labelOptionText: { minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap" },
  preview: { minHeight:24,display:"flex",alignItems:"center" },
  actionBtn: { ...S.mi,padding:"7px 0",fontSize:11 },
  saveBtn: { ...S.saveBtn,flex:"0 0 auto" },
  cancelBtn: { padding:"7px 10px",border:"1px solid rgba(255,255,255,.08)",borderRadius:6,background:"transparent",color:"rgba(232,230,225,.58)",fontSize:12,cursor:"pointer" },
};

function GoalBoardMicroStyles(){
  return (
    <style>{`
      .goal-card-shell {
        position: relative;
      }

      .goal-card-text-wrap {
        flex: 1;
        min-width: 0;
      }

      .goal-card-hover-complete,
      .goal-card-achieve,
      .goal-card-menu-trigger {
        display: none;
        z-index: 3;
      }

      .goal-card-drag-handle {
        position: absolute;
        left: 7px;
        bottom: 8px;
        display: flex;
        color: rgba(232,230,225,.7);
        pointer-events: none;
      }

      .goal-card-due-date {
        position: absolute;
        left: 24px;
        bottom: 9px;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        font-size: 10px;
        line-height: 1;
        color: rgba(232,230,225,.62);
        font-weight: 600;
      }

      .goal-card-shell.goal-card-done .goal-card-hover-complete,
      .goal-card-shell.goal-card-done .goal-card-achieve,
      .goal-card-shell.goal-card-menu-open .goal-card-menu-trigger {
        display: flex;
        opacity: 1;
        transform: translateY(0);
        pointer-events: auto;
      }

      @media (hover: hover) and (pointer: fine) {
        .goal-card-shell.goal-card-actionable .goal-card-hover-complete,
        .goal-card-shell.goal-card-actionable .goal-card-achieve,
        .goal-card-shell.goal-card-actionable .goal-card-menu-trigger {
          display: flex;
          position: absolute;
          opacity: 0;
          transform: translateY(-2px);
          transition: opacity .14s ease, transform .14s ease, background .14s ease, border-color .14s ease, color .14s ease;
          pointer-events: none;
        }

        .goal-card-shell.goal-card-actionable .goal-card-menu-trigger {
          pointer-events: auto;
        }

        .goal-card-shell.goal-card-actionable:hover .goal-card-hover-complete,
        .goal-card-shell.goal-card-actionable:hover .goal-card-achieve,
        .goal-card-shell.goal-card-actionable:hover .goal-card-menu-trigger,
        .goal-card-shell.goal-card-actionable:focus-within .goal-card-hover-complete,
        .goal-card-shell.goal-card-actionable:focus-within .goal-card-achieve,
        .goal-card-shell.goal-card-actionable:focus-within .goal-card-menu-trigger {
          opacity: 1;
          transform: translateY(0);
          pointer-events: auto;
        }

        .goal-card-shell.goal-card-actionable .goal-card-inline-check {
          opacity: 0;
          pointer-events: none;
        }

        .goal-card-shell.goal-card-done .goal-card-hover-complete,
        .goal-card-shell.goal-card-done .goal-card-achieve,
        .goal-card-shell.goal-card-menu-open .goal-card-menu-trigger {
          opacity: 1;
          transform: translateY(0);
          pointer-events: auto;
        }
      }

      @media (hover: none), (pointer: coarse) {
        .goal-card-hover-complete,
        .goal-card-menu-trigger {
          display: flex;
        }
      }

      @media (max-width: 720px) {
        .goal-card-editor-modal {
          grid-template-columns: minmax(0, 1fr) !important;
          overflow-y: auto !important;
        }

        .goal-card-editor-main {
          overflow: visible !important;
        }

        .goal-card-editor-side {
          min-height: auto !important;
          border-left: 0 !important;
          border-top: 1px solid rgba(255,255,255,.07) !important;
        }
      }
    `}</style>
  );
}

// ── Bug #1 (2026-05-13) Inline editable goal title ────────────────────────
// Click the title text to enter edit mode. Enter (no shift) saves via
// onRename; Esc / outside-click cancels and reverts. While editing, the
// parent card disables HTML5 drag so accidental drag-start cannot fire.
function EditableTitle({ value, done, cancelled, onRename, editing, onStartEdit, onFinishEdit }) {
  const ref = useRef(null);
  const [draft, setDraft] = useState(value);
  // Reset draft whenever we enter edit mode or the upstream value changes.
  useEffect(() => { if (editing) setDraft(value); }, [editing, value]);
  // Autofocus + caret at end on open.
  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      const len = ref.current.value.length;
      ref.current.setSelectionRange(len, len);
    }
  }, [editing]);
  const commit = () => {
    const trimmed = (draft || "").trim();
    if (trimmed && trimmed !== value && typeof onRename === "function") {
      onRename(trimmed);
    }
    onFinishEdit();
  };
  const cancel = () => { setDraft(value); onFinishEdit(); };
  const baseTextStyle = { ...S.cardText, textDecoration: done || cancelled ? "line-through" : "none" };
  if (!editing) {
    return (
      <p
        style={{ ...baseTextStyle, cursor: typeof onRename === "function" ? "text" : "default", margin: 0 }}
        onClick={(e) => {
          e.stopPropagation();
          if (typeof onRename === "function") onStartEdit();
        }}
        title={typeof onRename === "function" ? "点击编辑标题" : undefined}
      >
        {value}
      </p>
    );
  }
  return (
    <textarea
      ref={ref}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commit(); }
        else if (e.key === "Escape") { e.preventDefault(); cancel(); }
      }}
      onBlur={commit}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      rows={Math.max(1, Math.min(4, (draft || "").split("\n").length))}
      style={{
        ...baseTextStyle,
        width: "100%",
        background: "rgba(13,20,32,.65)",
        border: "1px solid rgba(93,175,184,.45)",
        borderRadius: 5,
        padding: "3px 6px",
        margin: 0,
        outline: "none",
        resize: "none",
        fontFamily: "inherit",
        boxSizing: "border-box",
      }}
    />
  );
}

// ── Bug #2 (2026-05-13) GCard `…` menu via React Portal ───────────────────
// Renders the menu panel as a child of document.body so it escapes the
// column's overflow-clip and any sibling-card stacking context. Position
// computed from the trigger button's bounding rect; flips upward when the
// menu would overflow the viewport bottom. Closes on any scroll (capture
// phase catches column-body scrolls too) or outside-click via data-cm.
function CardMenuPortal({ open, anchorRef, children, onRequestClose }) {
  const [coords, setCoords] = useState(null);
  const measure = () => {
    if (!anchorRef.current) return;
    const r = anchorRef.current.getBoundingClientRect();
    const MENU_W = 155;
    const MENU_H = 280;
    const BUFFER = 4;
    const fitsBelow = r.bottom + MENU_H + BUFFER < window.innerHeight;
    setCoords({
      top: fitsBelow ? r.bottom + BUFFER : Math.max(8, r.top - MENU_H - BUFFER),
      right: window.innerWidth - r.right,
      width: MENU_W,
    });
  };
  useLayoutEffect(() => { if (open) measure(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = () => onRequestClose && onRequestClose();
    // capture phase catches scroll on any ancestor (including the column
    // body which is the actual scrolling element).
    window.addEventListener("scroll", close, { capture: true, passive: true });
    window.addEventListener("resize", close, { passive: true });
    return () => {
      window.removeEventListener("scroll", close, { capture: true });
      window.removeEventListener("resize", close);
    };
  }, [open, onRequestClose]);
  if (!open || !coords || typeof document === "undefined") return null;
  return createPortal(
    <div
      data-cm
      role="menu"
      style={{
        position: "fixed",
        top: coords.top,
        right: coords.right,
        width: coords.width,
        background: "var(--bg-3)",
        border: "1px solid var(--border-glow)",
        borderRadius: "var(--radius-md)",
        padding: "3px 0",
        zIndex: 9999,
        boxShadow: "0 6px 20px rgba(0,0,0,.5), 0 0 1px rgba(78,205,196,0.15)",
        maxHeight: 280,
        overflowY: "auto",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

// 单张目标卡片（含拖拽、菜单、完成/归档/删除/状态标记 + 内联标题编辑）
function GCard({g,col,onToggle,onDelete,onArchive,onMove,onStatus,onSchedule,onRename,onEdit,menu,setMenu,setDragId,dragId}){
  const open=menu===g.id;const ci=COL_IDS.indexOf(g.column);
  const st=g.status||"todo";const sc=STATUS_CFG[st]||STATUS_CFG.todo;
  const label=goalLabel(g);
  const dueDate=extractGoalDueDate(g);
  const dueLabel=formatGoalDueDate(dueDate);
  const isMobile=typeof window!=="undefined"&&window.innerWidth<768;
  const canToggleDone=st!=="cancelled"&&typeof onToggle==="function";
  const canArchiveDone=g.done&&st!=="cancelled"&&typeof onArchive==="function";
  const hasCardActions=st!=="cancelled"||typeof onDelete==="function";
  const [editing,setEditing]=useState(false);
  const triggerRef=useRef(null);
  const cardStyle={...S.card};
  delete cardStyle.borderLeft;
  const completeGoal=e=>{e.stopPropagation();if(canToggleDone)onToggle(g.id);};
  const achieveGoal=e=>{
    e.stopPropagation();
    if(canArchiveDone) onArchive(g.id);
    setMenu(null);
  };
  const startDrag=e=>{
    if (editing) { e.preventDefault(); return; }
    setDragId(g.id);
    e.dataTransfer?.setData("text/plain", g.text);
    e.dataTransfer?.setData("application/x-osborn-goal", JSON.stringify({
      id: g.id,
      title: g.text,
      column: g.column,
    }));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  };
  return(
    <div draggable={!editing} onDragStart={startDrag} onDragEnd={()=>setDragId(null)}
      className={`goal-card-shell${hasCardActions?" goal-card-actionable":""}${g.done?" goal-card-done":""}${open?" goal-card-menu-open":""}${editing?" goal-card-editing":""}`}
      style={{...cardStyle,borderLeftWidth:3,borderLeftStyle:"solid",borderLeftColor:label?.color||"transparent",minHeight:78,padding:"26px 30px 30px 25px",boxSizing:"border-box",opacity:dragId===g.id?0.4:st==="cancelled"?0.5:1,cursor:editing?"text":"grab"}}>
      {canToggleDone&&(
        <button
          className="goal-card-hover-complete"
          aria-label={g.done?"取消完成":"完成目标"}
          title={g.done?"取消完成":"标记完成"}
          onMouseDown={e=>e.stopPropagation()}
          onClick={completeGoal}
          style={{...S.ckBox,position:"absolute",top:6,left:6,width:18,height:18,minWidth:18,borderRadius:9,background:g.done?"#5dafb8":"rgba(13,20,32,.85)",borderColor:g.done?"#5dafb8":"rgba(93,175,184,.62)",color:g.done?"#0d1420":"#5dafb8",boxShadow:"0 0 0 1px rgba(13,20,32,.7)"}}
        >
          {g.done&&<I.Check/>}
        </button>
      )}
      {canArchiveDone&&(
        <button
          className="goal-card-achieve"
          aria-label="归档为成就"
          title="归档为成就"
          onMouseDown={e=>e.stopPropagation()}
          onClick={achieveGoal}
          style={{position:"absolute",top:6,right:6,width:22,height:22,alignItems:"center",justifyContent:"center",padding:0,borderRadius:6,border:"1px solid rgba(93,175,184,.28)",background:"rgba(93,175,184,.1)",color:"#5dafb8",cursor:"pointer"}}
        >
          <I.Archive/>
        </button>
      )}
      <div className="goal-card-drag-handle" aria-hidden="true"><I.Grip/></div>
      <div style={S.cardTop}>
        <div className="goal-card-text-wrap">
          <EditableTitle
            value={g.text}
            done={g.done}
            cancelled={st==="cancelled"}
            onRename={typeof onRename==="function" ? (text)=>onRename(g.id,text) : null}
            editing={editing}
            onStartEdit={()=>setEditing(true)}
            onFinishEdit={()=>setEditing(false)}
          />
          <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap",marginTop:label||(!g.done&&st!=="todo")?5:0}}>
            <GoalLabelChip goal={g} />
            {!g.done&&st!=="todo"&&<span style={{fontSize:9,color:sc.color,fontWeight:600}}>{sc.emoji} {sc.label}</span>}
          </div>
        </div>
        <div
          className="goal-card-menu-trigger"
          style={{right:5,bottom:4,position:"absolute"}}
          data-cm
        >
          <button
            ref={triggerRef}
            style={{...S.dotBtn,width:22,height:20,alignItems:"center",justifyContent:"center",background:open?"rgba(255,255,255,.08)":"rgba(13,20,32,.55)"}}
            aria-label="更多目标操作"
            aria-haspopup="menu"
            aria-expanded={open}
            title="更多操作"
            onMouseDown={e=>e.stopPropagation()}
            onClick={e=>{e.stopPropagation();setMenu(open?null:g.id);}}
          ><I.Dots/></button>
          <CardMenuPortal open={open} anchorRef={triggerRef} onRequestClose={()=>setMenu(null)}>
            <button style={S.mi} onClick={()=>{onEdit(g,"edit");setMenu(null);}}><I.Board/> 编辑卡片</button>
            <button style={S.mi} onClick={()=>{onEdit(g,"label");setMenu(null);}}><span style={{...localStyles.menuDot,background:label?.color||"#5dafb8"}}/> 设置标签</button>
            <div style={S.mdiv}/>
            {/* 1. 移到日程（最高优先级） */}
            {!g.done&&<button style={{...S.mi,color:"#5dafb8"}} onClick={()=>{onSchedule(g);setMenu(null);}}><I.Cal/> 移到日程</button>}
            {/* 2. 列移动（仅手机端 — 桌面端用拖拽） */}
            {isMobile&&<>
              <div style={S.mdiv}/>
              {ci>0&&<button style={S.mi} onClick={()=>{onMove(g.id,COL_IDS[ci-1]);setMenu(null);}}><I.ArrowL/> {COLS[ci-1].short}</button>}
              {ci<COL_IDS.length-1&&<button style={S.mi} onClick={()=>{onMove(g.id,COL_IDS[ci+1]);setMenu(null);}}><I.ArrowR/> {COLS[ci+1].short}</button>}
              <div style={S.mdiv}/>
              {COLS.filter(c=>c.id!==g.column).map(c=><button key={c.id} style={S.mis} onClick={()=>{onMove(g.id,c.id);setMenu(null);}}><div style={{width:5,height:5,borderRadius:3,background:c.color}}/>{c.short}</button>)}
            </>}
            {/* 3. 状态标记 */}
            {!g.done&&<><div style={S.mdiv}/>
              {STATUS_CYCLE.filter(s=>s!==st).map(s=><button key={s} style={{...S.mis,color:STATUS_CFG[s].color}} onClick={()=>{onStatus(g.id,s);setMenu(null);}}>{STATUS_CFG[s].emoji||"·"} {STATUS_CFG[s].label}</button>)}
            </>}
            {/* 4. 归档/删除 */}
            <div style={S.mdiv}/>
            {typeof onArchive==="function"&&<button style={{...S.mi,color:"#34A853"}} onClick={()=>{onArchive(g.id);setMenu(null);}}><I.Archive/> 归档</button>}
            <button style={{...S.mi,color:"#e85d5d"}} onClick={()=>{onDelete(g.id);setMenu(null);}}><I.Trash/> 删除</button>
          </CardMenuPortal>
        </div>
      </div>
      {dueLabel&&(
        <span className="goal-card-due-date" title={`截止日期 ${dueDate}`}>
          <I.Clock /> {dueLabel}
        </span>
      )}
    </div>
  );
}
