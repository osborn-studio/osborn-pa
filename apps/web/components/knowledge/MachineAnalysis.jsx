'use client';
import {useEffect,useRef,useState} from 'react';
const names={relevance:'相关性',verifiability:'可核验性',novelty:'新颖性',freshness:'时效性',explanatory_depth:'解释深度',actionability:'可行动性',corroboration:'交叉佐证',attention_return:'注意力回报'};
const feedbackLabels={useful:'有帮助',not_useful:'帮助不大',needs_correction:'需要纠正'};
const errors={scope_denied:'请登录后查看分析。',session_required:'请登录后记录你自己的判断。',machine_disabled:'云端分析尚未启用。',BRAIN_SOURCE_OR_GRANT_HELD:'来源或授权已变化，分析暂停展示。',BRAIN_FEEDBACK_CONFLICT:'反馈版本已变化，请重新加载后再决定。',BRAIN_AUTHORIZATION_REQUIRED:'来源已更新，请重新加载后授权。',BRAIN_NO_BODY:'当前没有可分析的正文。',BRAIN_SOURCE_TOO_LARGE:'正文超过本批处理上限，已保留原文。'};
async function request(body,signal){
 const bounded=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
 let response,value;
 try{response=await fetch('/api/brain-machine',{method:'POST',credentials:'same-origin',cache:'no-store',signal:bounded,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 value=await response.json();}catch{throw new Error('暂时无法核对分析状态，请重新加载。');}
 if(!response.ok||value.ok!==true)throw Object.assign(new Error(errors[value.code]||'暂时无法核对分析状态，请重新加载。'),{code:value.code});return value;
}
const panel={border:'1px solid var(--border, rgba(232,230,225,.2))',padding:16,borderRadius:8,margin:'20px 0',overflowWrap:'anywhere',lineHeight:1.6};
export default function MachineAnalysis({savedId,originalBody,sourcePins,accountKey}){
 const key=JSON.stringify([savedId,originalBody,sourcePins,accountKey]);
 const [view,setView]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[reload,setReload]=useState(0);
 const live=useRef(0),controller=useRef(null),pending=useRef(null);
 useEffect(()=>{
  const serial=++live.current,abort=new AbortController();controller.current=abort;setView(null);setError('');setBusy(false);pending.current=null;
  if(typeof originalBody!=='string'||!accountKey)return()=>{++live.current;abort.abort();};
  request({action:'load',saved_id:savedId},abort.signal).then(async data=>{
   const pins=data.pins;
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(originalBody));
   const bodyHash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
   if(!pins||pins.saved_id!==savedId||pins.body_hash!==bodyHash||data.job&&data.job.user_id!==accountKey||sourcePins&&['item_id','revision_id','body_hash','capture_epoch'].some(k=>sourcePins[k]!=null&&sourcePins[k]!==pins[k]))throw new Error('正文版本已变化，请重新加载文章。');
   if(live.current===serial)setView({...data,savedId,key});
  }).catch(e=>{if(live.current===serial&&!abort.signal.aborted)setError(e.message);});
  return()=>{++live.current;abort.abort();};
 },[key,reload]); // key binds the displayed original, canonical pins and account
 useEffect(()=>{const visibility=()=>{if(document.visibilityState==='hidden'){++live.current;controller.current?.abort();setView(null);}else setReload(x=>x+1);};document.addEventListener('visibilitychange',visibility);return()=>document.removeEventListener('visibilitychange',visibility);},[]);
 const current=view?.key===key?view:null;
 async function run(fn){if(busy)return;const serial=live.current;setBusy(true);setError('');try{await fn(serial);}catch(e){if(live.current===serial&&!controller.current?.signal.aborted)setError(e.message);}finally{if(live.current===serial)setBusy(false);}}
 const refresh=()=>setReload(x=>x+1);
 const enqueue=()=>run(async serial=>{
  if(!current?.pins)throw new Error('来源已更新，请重新加载后授权。');
  const data=await request({action:'enqueue',authorization_id:crypto.randomUUID(),saved_id:savedId,pins:current.pins,model:'deepseek-flash',authorize_external_processing:true},controller.current.signal);
  if(serial===live.current)setView({...data,savedId,key});
 });
 const revoke=()=>run(async serial=>{
  await request({action:'revoke',job_id:current.job.id},controller.current.signal);
  if(serial===live.current)refresh();
 });
 const feedback=value=>run(async serial=>{
  if(!current?.artifact)return;
  // A lost response can be retried only with the same event and decision.
  const command=pending.current||{action:'feedback',job_id:current.job.id,event_id:crypto.randomUUID(),expected_revision:current.feedback?.revision||0,value};
  pending.current=command;
  let data;
  try{data=await request(command,controller.current.signal);}catch(error){if(serial===live.current&&['BRAIN_FEEDBACK_CONFLICT','BRAIN_EVENT_CONFLICT','BRAIN_SOURCE_OR_GRANT_HELD','session_required'].includes(error.code))pending.current=null;throw error;}
  if(serial===live.current){pending.current=null;setView(v=>!v.feedback||data.feedback.revision>=v.feedback.revision?{...v,feedback:data.feedback,feedback_delivery:'pending'}:v);}
 });
 const a=current?.artifact;
 const held=current?.job&&['held','failed','revoked'].includes(current.job.state);
 return <section aria-label="云端 AI 分析" style={panel} aria-busy={busy}>
  <h2 style={{fontSize:16,margin:'0 0 8px'}}>云端 AI 分析</h2>
  <p>AI 分析，未经人工复核；引用与原文逐字核对，观点尚未验证。</p>
  {!current&&!error&&<p role="status">{typeof originalBody!=='string'?'原文暂不可用，请重新加载文章。':'正在核对来源和分析状态…'}</p>}
  {current&&!a&&<p role="status">{held?'上次分析已停止，需要你重新授权后才会再调用模型。':current.job?'已进入分析队列；结果尚未回传。':'此文尚无云端分析。'}</p>}
  {current&&(!current.job||held)&&<><p>授权后，本篇正文会发送至 DeepSeek 进行分析。</p><button type="button" disabled={busy} onClick={enqueue}>{held?'重新授权分析（可能再次产生调用）':'授权 DeepSeek 分析此文'}</button></>}
  {a&&<>
   <p style={{whiteSpace:'pre-wrap'}}>{a.summary}</p>
   <details><summary>八维评分与依据</summary><dl>{a.dimensions.map(d=><div key={d.id}><dt><strong>{names[d.id]}</strong> · {d.value===null?'暂不评分':`${d.value} / 3`}</dt><dd style={{margin:'4px 0 16px'}}>{d.reason}{d.evidence.kind==='source'?<blockquote style={{whiteSpace:'pre-wrap',margin:'8px 0',paddingLeft:12,borderLeft:'2px solid var(--primary, #4ecdc4)'}}>{d.evidence.quote}</blockquote>:<p>依据：{d.evidence.basis}</p>}</dd></div>)}</dl></details>
   <details><summary>关键判断与原文引用</summary>{a.claims.length?a.claims.map((c,i)=><div key={i}><p>{c.text}</p><blockquote style={{whiteSpace:'pre-wrap',margin:'8px 0',paddingLeft:12,borderLeft:'2px solid var(--primary, #4ecdc4)'}}>{c.quote}</blockquote></div>):<p>本次没有可展示的关键判断。</p>}</details>
   <p>来源完整性：{a.source_completeness==='partial'?'部分正文':'未知'} · {a.model}</p>
   <fieldset disabled={busy} style={{border:0,padding:0,marginTop:16}}><legend>这份分析对你有帮助吗？</legend><div style={{display:'flex',flexWrap:'wrap',gap:8}}>{Object.entries(feedbackLabels).map(([value,label])=><button key={value} type="button" disabled={!!pending.current&&pending.current.value!==value} onClick={()=>feedback(value)}>{label}</button>)}</div></fieldset>
   {current.feedback&&<p role="status">你的反馈：{feedbackLabels[current.feedback.value]}。已保存到 PA；{current.feedback_delivery==='acknowledged'?'Brain 已确认收妥。':'等待 Brain 回执。'}</p>}
  </>}
  {current?.job&&!held&&<details><summary>停止或撤回本次分析</summary>
   <p>撤回只针对本次任务，并隐藏其结果。已发出的模型调用可能仍会计费；再次授权可能产生新的调用。已经记录的阅读反馈仍会送达 Brain。</p>
   <button type="button" disabled={busy} onClick={revoke}>撤回本次任务授权</button>
  </details>}
  {error&&<p role="alert">{error}</p>}
  <button type="button" onClick={refresh}>重新加载分析</button>
 </section>;
}
