'use client';
import {useEffect,useRef,useState} from 'react';
// State and commands of the cloud machine analysis for one displayed article. Extracted from
// MachineAnalysis unchanged so the Reader's verdict strip and the record sidebar share one
// instance: the displayed original, canonical pins and account bind every response.
export const errors={scope_denied:'请登录后查看分析。',session_required:'请登录后记录你自己的判断。',machine_disabled:'云端分析尚未启用。',BRAIN_SOURCE_OR_GRANT_HELD:'来源或授权已变化，分析暂停展示。',BRAIN_FEEDBACK_CONFLICT:'反馈版本已变化，请重新加载后再决定。',BRAIN_AUTHORIZATION_REQUIRED:'来源已更新，请重新加载后授权。',BRAIN_NO_BODY:'当前没有可分析的正文。',BRAIN_SOURCE_TOO_LARGE:'正文超过本批处理上限，已保留原文。',SPEND_LIMIT_MISSING:'Brain 分析额度尚未开通。',BRAIN_BOUND_MISSING:'云端分析暂时不可用，请稍后再试。'};
// The Brain analysis allowance is cumulative and never resets on its own (second-user design §4): the copy names the
// user's own limit when the server sent it.
export function spendLimitMessage(limitMicroCny){
 const yuan=Number.isFinite(limitMicroCny)&&limitMicroCny>0?String(Math.round(limitMicroCny/10000)/100):null;
 return yuan?`Brain 分析额度已用完（累计 ${yuan} 元）。`:'Brain 分析额度已用完（累计额度，不会自动重置）。';
}
async function request(body,signal){
 const bounded=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
 let response,value;
 try{response=await fetch('/api/brain-machine',{method:'POST',credentials:'same-origin',cache:'no-store',signal:bounded,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 value=await response.json();}catch{throw new Error('暂时无法核对分析状态，请重新加载。');}
 if(!response.ok||value.ok!==true)throw Object.assign(new Error(value.code==='SPEND_LIMIT'?spendLimitMessage(value.limit_micro_cny):errors[value.code]||'暂时无法核对分析状态，请重新加载。'),{code:value.code});return value;
}
export function useMachineAnalysis({savedId,originalBody,sourcePins,accountKey,enabled=true}){
 const key=JSON.stringify([savedId,originalBody,sourcePins,accountKey]);
 const [view,setView]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[reload,setReload]=useState(0);
 const live=useRef(0),controller=useRef(null),pending=useRef(null);
 useEffect(()=>{
  const serial=++live.current,abort=new AbortController();controller.current=abort;setView(null);setError('');setBusy(false);pending.current=null;
  if(!enabled||typeof originalBody!=='string'||!accountKey)return()=>{++live.current;abort.abort();};
  request({action:'load',saved_id:savedId},abort.signal).then(async data=>{
   const pins=data.pins;
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(originalBody));
   const bodyHash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
   if(!pins||pins.saved_id!==savedId||pins.body_hash!==bodyHash||data.job&&data.job.user_id!==accountKey||sourcePins&&['item_id','revision_id','body_hash','capture_epoch'].some(k=>sourcePins[k]!=null&&sourcePins[k]!==pins[k]))throw new Error('正文版本已变化，请重新加载文章。');
   if(live.current===serial)setView({...data,savedId,key});
  }).catch(e=>{if(live.current===serial&&!abort.signal.aborted)setError(e.message);});
  return()=>{++live.current;abort.abort();};
 },[key,reload,enabled]); // key binds the displayed original, canonical pins and account
 useEffect(()=>{if(!enabled)return;const visibility=()=>{if(document.visibilityState==='hidden'){++live.current;controller.current?.abort();setView(null);}else setReload(x=>x+1);};document.addEventListener('visibilitychange',visibility);return()=>document.removeEventListener('visibilitychange',visibility);},[enabled]);
 const current=view?.key===key?view:null;
 async function run(fn){if(busy)return;const serial=live.current;setBusy(true);setError('');try{await fn(serial);}catch(e){if(live.current===serial&&!controller.current?.signal.aborted)setError(e.message);}finally{if(live.current===serial)setBusy(false);}}
 const refresh=()=>setReload(x=>x+1);
 const enqueue=()=>run(async serial=>{
  if(!current?.pins)throw new Error('来源已更新，请重新加载后授权。');
  const data=await request({action:'enqueue',authorization_id:crypto.randomUUID(),saved_id:savedId,pins:current.pins,model:'auto',authorize_external_processing:true},controller.current.signal);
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
 const artifact=current?.artifact||null;
 const held=!!(current?.job&&['held','failed','revoked'].includes(current.job.state));
 return {enabled,current,artifact,held,busy,error,originalAvailable:typeof originalBody==='string',pendingValue:pending.current?.value??null,enqueue,revoke,feedback,refresh};
}
