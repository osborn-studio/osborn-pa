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
 async function save(e){
  e.preventDefault();if(busy||!loaded||conflict)return;
  const keywords=[...new Set(draft.keywords.split(/[,，\n]/).map(w=>w.trim()).filter(Boolean))];
  if(keywords.length>12||keywords.some(w=>w.length>40)){setMessage('最多 12 个关键词，每个不超过 40 字。');return;}
  if(/[\u0000\uD800-\uDFFF]/u.test(draft.note)||keywords.some(w=>/[\u0000\uD800-\uDFFF]/u.test(w))){setMessage('内容包含无法保存的特殊字符，请删除后重试。');return;}
  pending.current??={event_id:crypto.randomUUID(),expected_revision:record.revision,keywords,note:draft.note,judgment:draft.judgment};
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
 return <section aria-label="我的阅读记录" style={panel}>
  <h2 style={{fontSize:18}}>我的阅读记录</h2>
  <p>不必等待 AI 分析。仅自己可见，不随工作空间共享，也不自动发送给模型或改变推荐偏好。</p>
  <form onSubmit={save} style={{display:'grid',gap:12}}>
   <fieldset disabled={busy||!loaded||uncertain} style={{border:0,padding:0,display:'grid',gap:12,minWidth:0}}>
    <label>我的关键词<input aria-label="我的关键词" value={loaded?draft.keywords:''} maxLength={600} placeholder="例如：知识管理，待验证；用逗号分隔" onChange={e=>edit('keywords',e.target.value)} style={{display:'block',width:'100%',boxSizing:'border-box',minHeight:44}}/></label>
    <label>我的判断<select aria-label="我的判断" value={loaded?draft.judgment:'unrated'} onChange={e=>edit('judgment',e.target.value)} style={{display:'block',minHeight:44}}>{Object.entries(labels).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
    <label>我的笔记<textarea aria-label="我的笔记" value={loaded?draft.note:''} maxLength={4000} rows={4} placeholder="记下你的理解、疑问，或值得核实的地方" onChange={e=>edit('note',e.target.value)} style={{display:'block',width:'100%',boxSizing:'border-box',font:'inherit'}}/></label>
   </fieldset>
   <p role="status">{message}</p>
   <button type="submit" disabled={busy||!loaded||conflict} style={{minHeight:44}}>{uncertain?'重试同一次保存':'保存我的记录'}</button>
   {(!loaded||conflict||uncertain)&&<button type="button" disabled={busy} onClick={()=>load(conflict||uncertain)} style={{minHeight:44}}>{conflict||uncertain?'读取最新版本，保留草稿':'重新读取个人记录'}</button>}
  </form>
  {loaded&&dirty.current&&(record.note!==draft.note||record.keywords.join('，')!==draft.keywords||record.judgment!==draft.judgment)&&<details><summary>对照最近读取的已保存版本</summary><p>{record.keywords.join('、')} · {labels[record.judgment]}</p><p style={{whiteSpace:'pre-wrap'}}>{record.note||'没有笔记'}</p></details>}
  <p>清空字段并保存可清除笔记内容，保留保存版本号；归档保留记录，永久删除原文章时一并删除。恢复旧备份可能恢复旧记录。这里的判断不等于已读或行动完成。</p>
  <a href="/knowledge/today">设置阅读兴趣与确认行动 →</a>
 </section>;
}
