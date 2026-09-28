'use client';
import {useEffect,useRef,useState} from 'react';
const labels={unrated:'未判断',useful:'有帮助',not_useful:'帮助不大',verify:'待核实'};
const empty={keywords:'',note:'',judgment:'unrated'};
const panel={border:'1px solid var(--border, #666)',borderRadius:8,padding:16,margin:'20px 0',overflowWrap:'anywhere'};
export default function PersonalArticleNotes({savedId,accountKey,onDirtyChange}){
 const [draft,setDraft]=useState(empty),[record,setRecord]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[conflict,setConflict]=useState(false),[uncertain,setUncertain]=useState(false);
 const serial=useRef(0),pending=useRef(null),dirty=useRef(false),controller=useRef(null);
 const identity=JSON.stringify([savedId,accountKey]);
 const loaded=record?.identity===identity;
 async function call(command,signal){
  const abort=new AbortController(),cancel=()=>abort.abort();
  signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
  const timer=setTimeout(cancel,15000);
  let response;
  try{response=await fetch(`/api/knowledge-personal?id=${encodeURIComponent(savedId)}`,{method:command?'PUT':'GET',credentials:'same-origin',cache:'no-store',signal:abort.signal,headers:command?{'Content-Type':'application/json'}:undefined,body:command?JSON.stringify(command):undefined});
  const data=await response.json();
  if(!response.ok||data.ok!==true)throw Object.assign(new Error(),{status:response.status,code:data.code});
  if(data.saved_id!==savedId||!Number.isSafeInteger(data.revision)||data.revision<0||typeof data.note!=='string'||!Array.isArray(data.keywords)||data.keywords.some(w=>typeof w!=='string')||!Object.hasOwn(labels,data.judgment))throw new Error('INVALID_RESPONSE');
  return data;
  }finally{clearTimeout(timer);signal.removeEventListener('abort',cancel);}
 }
 async function load(preserve=false){
  if(!accountKey)return;
  const turn=++serial.current;controller.current?.abort();const abort=new AbortController();controller.current=abort;
  setBusy(true);setMessage('正在读取个人记录…');
  try{
   const data=await call(null,abort.signal);if(turn!==serial.current)return;
   setRecord({...data,identity});pending.current=null;setUncertain(false);setConflict(false);
   if(!preserve){setDraft({keywords:data.keywords.join('，'),note:data.note,judgment:data.judgment});dirty.current=false;onDirtyChange?.(false);}
   setMessage(preserve?'已读取最新版本。你的草稿仍保留，请核对后再保存。':data.revision?'已从 PA 读取保存的记录。':'尚无个人记录，可以直接填写。');
  }catch(e){if(turn===serial.current)setMessage(e.status===401?'请登录后记录自己的判断。':e.status===404?'文章已不可用，无法读取个人记录。':'个人记录暂不可用，请重试；原文仍可阅读。');}
  finally{if(turn===serial.current)setBusy(false);}
 }
 useEffect(()=>{setRecord(null);setDraft(empty);setConflict(false);setUncertain(false);setBusy(false);setMessage(accountKey?'正在读取个人记录…':'等待文章加载完成后读取个人记录。');pending.current=null;dirty.current=false;onDirtyChange?.(false);load();return()=>{++serial.current;controller.current?.abort();onDirtyChange?.(false);};},[identity]);
 useEffect(()=>{const leave=e=>{if(dirty.current||pending.current){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',leave);return()=>window.removeEventListener('beforeunload',leave);},[]);
 function edit(key,value){dirty.current=true;onDirtyChange?.(true);setDraft(d=>({...d,[key]:value}));setMessage('有未保存的修改。');}
 async function save(e,override){
  e?.preventDefault();if(busy||!loaded||conflict)return;
  const source=override||draft;
  const keywords=[...new Set(source.keywords.split(/[,，\n]/).map(w=>w.trim()).filter(Boolean))];
  if(keywords.length>12||keywords.some(w=>w.length>40)){setMessage('最多 12 个关键词，每个不超过 40 字。');return;}
  if(/[\u0000\uD800-\uDFFF]/u.test(source.note)||keywords.some(w=>/[\u0000\uD800-\uDFFF]/u.test(w))){setMessage('内容包含无法保存的特殊字符，请删除后重试。');return;}
  pending.current??={event_id:crypto.randomUUID(),expected_revision:record.revision,keywords,note:source.note,judgment:source.judgment};
  const turn=serial.current;setBusy(true);setMessage('正在保存…');
  try{
   const data=await call(pending.current,controller.current.signal);if(turn!==serial.current)return;
   setRecord({...data,identity});pending.current=null;dirty.current=false;onDirtyChange?.(false);setUncertain(false);setMessage('已保存到 PA，刷新或重新登录后仍可读取。');
  }catch(e){if(turn!==serial.current)return;
   if(e.status===409){pending.current=null;setUncertain(false);setConflict(true);setMessage('保存版本已变化，可能包含你此前的保存。请读取最新版本，核对后再保存草稿。');}
   else if(e.status&&e.status<500){pending.current=null;setUncertain(false);setMessage('保存被拒绝，请检查登录状态与文章是否仍可用。');}
   else{setUncertain(true);setMessage('保存结果尚未确认，请重试同一次保存。');}
  }finally{if(turn===serial.current)setBusy(false);}
 }
 const [adding,setAdding]=useState(false),[newKeyword,setNewKeyword]=useState('');
 const mine=loaded?[...new Set(draft.keywords.split(/[,，\n]/).map(w=>w.trim()).filter(Boolean))]:[];
 function commitKeywords(words){
  const next={...draft,keywords:words.join('，')};
  dirty.current=true;onDirtyChange?.(true);setDraft(next);save(null,next);
 }
 function addKeyword(e){
  e.preventDefault();const word=newKeyword.trim();if(!word)return;
  // Validate before touching the draft, so a rejected keyword never blocks later saves.
  if(mine.includes(word)){setNewKeyword('');setAdding(false);return;}
  if(mine.length>=12){setMessage('最多 12 个关键词，请先删除一个。');return;}
  if(word.length>40||/[\u0000\uD800-\uDFFF]/u.test(word)){setMessage('关键词不超过 40 字，且不能包含特殊字符。');return;}
  setNewKeyword('');setAdding(false);commitKeywords([...mine,word]);
 }
 const removeKeyword=word=>commitKeywords(mine.filter(w=>w!==word));
 const heading={fontSize:12,fontWeight:600,color:'var(--text-muted, #8a97a8)',letterSpacing:'0.04em',margin:0};
 const chip={display:'inline-flex',alignItems:'center',minHeight:28,padding:'0 10px',borderRadius:6,background:'var(--bg-3, #162236)',fontSize:12.5};
 const quiet={minHeight:32,padding:0,border:'none',background:'transparent',color:'var(--text-muted, #8a97a8)',fontSize:12.5,cursor:'pointer',textAlign:'left'};
 return <section aria-label="我的阅读记录" style={{display:'grid',gap:14,overflowWrap:'anywhere'}}>
  <form onSubmit={save} style={{display:'grid',gap:12}}>
   <fieldset disabled={busy||!loaded||uncertain} style={{border:0,padding:0,margin:0,display:'grid',gap:12,minWidth:0}}>
    <div style={{display:'grid',gap:8}}>
     <h3 style={heading}>我的关键词</h3>
     <div style={{display:'flex',flexWrap:'wrap',gap:6,alignItems:'center'}}>
      {mine.map(w=><span key={w} style={{...chip,gap:4,paddingRight:2}}>{w}<button type="button" aria-label={`删除关键词 ${w}`} onClick={()=>removeKeyword(w)} style={{minWidth:28,minHeight:28,padding:0,border:'none',background:'transparent',color:'var(--text-muted, #8a97a8)',cursor:'pointer'}}>×</button></span>)}
      {!adding&&<button type="button" onClick={()=>setAdding(true)} style={{...chip,border:'1px dashed var(--border-glow, rgba(100,210,255,0.28))',background:'transparent',color:'var(--text-muted, #8a97a8)',cursor:'pointer'}}>+ 添加</button>}
     </div>
     {adding&&<div style={{display:'flex',gap:6}}>
      <input aria-label="我的关键词" value={newKeyword} maxLength={40} autoFocus placeholder="输入后回车保存" onChange={e=>setNewKeyword(e.target.value)} onKeyDown={e=>{if(e.nativeEvent.isComposing||e.keyCode===229)return; /* Enter confirming an IME composition */ if(e.key==='Enter')addKeyword(e);if(e.key==='Escape'){setAdding(false);setNewKeyword('');}}} style={{flexGrow:1,minWidth:0,minHeight:36,boxSizing:'border-box'}}/>
      <button type="button" onClick={addKeyword} style={{minHeight:36}}>添加</button>
     </div>}
    </div>
    <details open={!!record?.note} style={{display:'grid',gap:8}}>
     <summary style={{...quiet,display:'list-item'}}>{record?.note?'我的想法':'+ 写一句想法（可选）'}</summary>
     <label style={{display:'grid',gap:6,marginTop:8}}><span style={heading}>我的笔记</span><textarea aria-label="我的笔记" value={loaded?draft.note:''} maxLength={4000} rows={3} placeholder="只在想写的时候写" onChange={e=>edit('note',e.target.value)} style={{display:'block',width:'100%',boxSizing:'border-box',font:'inherit'}}/></label>
     <button type="submit" disabled={busy||!loaded||conflict} style={{minHeight:40,marginTop:8}}>保存我的记录</button>
    </details>
   </fieldset>
   <p role="status" style={{margin:0,fontSize:12,color:'var(--text-muted, #8a97a8)'}}>{message}</p>
   {uncertain&&<button type="submit" disabled={busy||!loaded||conflict} style={{minHeight:40}}>重试同一次保存</button>}
   {(!loaded||conflict||uncertain)&&<button type="button" disabled={busy} onClick={()=>load(conflict||uncertain)} style={{minHeight:40}}>{conflict||uncertain?'读取最新版本，保留草稿':'重新读取个人记录'}</button>}
  </form>
  {loaded&&dirty.current&&(record.note!==draft.note||record.keywords.join('，')!==draft.keywords||record.judgment!==draft.judgment)&&<details><summary style={{...quiet,display:'list-item'}}>对照最近读取的已保存版本</summary><p style={{fontSize:12.5}}>{record.keywords.join('、')||'没有关键词'}</p><p style={{whiteSpace:'pre-wrap',fontSize:12.5}}>{record.note||'没有笔记'}</p></details>}
  <details><summary style={{...quiet,display:'list-item'}}>说明</summary>
   <p style={{fontSize:12}}>仅自己可见，不随工作空间共享，也不自动发送给模型或改变推荐偏好。清空字段并保存可清除笔记内容，保留保存版本号；归档保留记录，永久删除原文章时一并删除。恢复旧备份可能恢复旧记录。</p>
   <a href="/knowledge/today" style={{fontSize:12}}>设置阅读兴趣与确认行动 →</a>
  </details>
 </section>;
}
