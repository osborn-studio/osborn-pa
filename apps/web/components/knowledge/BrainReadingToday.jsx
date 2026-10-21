'use client';
import {VerdictBadge} from './VerdictBadge.jsx';
import {useState,useEffect,useRef} from 'react';
import DailyActionPanel from './DailyActionPanel.jsx';
const TOPICS=[['ai-engineering','AI 工程'],['investment-research','投资研究'],['knowledge-systems','知识系统']];
const P={H:'匹配当前问题',M:'匹配明确兴趣',L:'命中少看主题',U:'尚无明确匹配'};
const ERR={DAILY_LOOP_DISABLED:'每日行动闭环尚未启用。',ACTION_GONE:'任务已删除，请刷新查看。',ACTION_CONFIRMATION_REQUIRED:'请先采纳草稿，再确认创建任务。',DAILY_STALE:'准备状态已变化，请重试。',ACTION_REOPEN_REQUIRED:'请先重新打开草稿，再修改或采纳。',READING_DISABLED:'今日阅读尚未启用，请继续使用资料库。',SESSION_REQUIRED:'请先登录你的 PA 账号。',FEATURE_UNAVAILABLE:'该功能尚未对你的账号开放。',LEDGER_NOT_VERIFIED:'恢复与清除保护尚未验收，推荐暂不可用。',LEDGER_UNAVAILABLE:'清除保护服务暂时不可用，请稍后重试。',REVISION_CONFLICT:'另一处修改了状态。已刷新，请重新表达这次操作。',EVENT_CONFLICT:'此请求与已保存操作不同，请刷新后重试。',EPOCH_STALE:'画像已被清除。旧操作已丢弃，请重新设置。',RUNTIME_STALE:'服务已恢复或升级，旧操作已丢弃。请刷新后重新设置。',SOURCE_UNAVAILABLE:'原文已更新或不可用，请换一批。',CLEARING:'正在清除，完成前暂停读取画像。',PERSONAL_CONTEXT_GONE:'这份推荐已被清除或到期，请重新生成。',POLICY_DISABLED:'推荐已暂停；你仍可清除个人数据。',LEDGER_BEHIND:'恢复保护需要维护，请稍后再试。',SOURCE_CONFLICT:'生成期间原文已变化，请重新换一批。',CLEAR_CONFLICT:'清除状态已变化，请刷新确认。',STATE_LIMIT:'已达到本版个人状态容量上限，请先移除不需要的设置。',INVALID_INPUT:'设置格式或长度不符合要求，请检查关键词数量、日期和文本。',EXPIRY_REQUIRED:'到期日或暂缓日期必须在未来。',POLICY_TIMEOUT:'推荐计算超时，请稍后重试。',UNDO_CONFLICT:'该设置后来已改变，不能撤销，请直接重新设置。'};
async function api(body){
 const response=await fetch('/api/brain-reading',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(30000)});
 const result=await response.json();if(!response.ok||!result.ok)throw Object.assign(new Error(result.code||'READING_UNAVAILABLE'),{code:result.code,status:response.status});return result;
}
export default function BrainReadingToday(){
 const [snapshot,setSnapshot]=useState(null),[plan,setPlan]=useState(null),[budget,setBudget]=useState(90),[completed,setCompleted]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(true),[undo,setUndo]=useState(null),[retry,setRetry]=useState(false),[confirmClear,setConfirmClear]=useState(false);
 const [loop,setLoop]=useState(null),[loadAttempt,setLoadAttempt]=useState(0);
 const [pauseBusy,setPauseBusy]=useState(false);
 const [actions,setActions]=useState([]),[actionText,setActionText]=useState({}),[unavailableActions,setUnavailableActions]=useState(0);
 const [question,setQuestion]=useState(''),[keywords,setKeywords]=useState(''),[expiry,setExpiry]=useState(()=>new Date(Date.now()+14*86400000).toISOString().slice(0,10));
 const [questionId,setQuestionId]=useState(null),[deadline,setDeadline]=useState(''),[timeSensitive,setTimeSensitive]=useState(false);
 const actionFence=useRef(0);
 const pending=useRef(null),snapshotRef=useRef(null),pauseRequested=useRef(false),pauseInFlight=useRef(false);
 useEffect(()=>{snapshotRef.current=snapshot;},[snapshot]);const current=snapshot?.state;
 useEffect(()=>{
  if(!snapshot?.learning_enabled||!plan||typeof IntersectionObserver==='undefined')return;
  const timers=new Map(),sent=new Set();
  const observer=new IntersectionObserver(entries=>{for(const entry of entries){
   const hash=entry.target.dataset.readingHash;
   if(!entry.isIntersecting||entry.intersectionRatio<0.5){clearTimeout(timers.get(hash));timers.delete(hash);continue;}
   if(sent.has(hash)||timers.has(hash))continue;
   timers.set(hash,setTimeout(()=>{timers.delete(hash);if(document.visibilityState!=='visible')return;sent.add(hash);
    api({action:'exposure',epoch:plan.epoch,runtime_generation:snapshot.runtime_generation,plan_id:plan.plan_id,body_hash:hash}).catch(()=>{sent.delete(hash);});
   },1000));
  }},{threshold:0.5});
  document.querySelectorAll('[data-reading-hash]').forEach(el=>observer.observe(el));
  return()=>{observer.disconnect();timers.forEach(clearTimeout);};
 },[plan,snapshot?.learning_enabled,snapshot?.runtime_generation]);
 async function emergencyPause(){
  actionFence.current++;pauseRequested.current=true;pauseInFlight.current=true;setPauseBusy(true);setActions([]);setLoop(null);setPlan(null);setError('');
  try{const r=await fetch('/api/brain-policy-pause',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'pause',request_id:crypto.randomUUID(),reason:'owner_emergency'})});const d=await r.json();if(!r.ok||!d.ok)throw new Error();setSnapshot(s=>s?{...s,policy_enabled:false}:s);setError('推荐已暂停。版本切换不会解除暂停。');}catch{pauseRequested.current=false;setError('暂停尚未确认，正在重新检查服务状态。');setLoadAttempt(n=>n+1);}finally{pauseInFlight.current=false;setPauseBusy(false);}
 }
 async function loadActions(s,reconcile=true){
  const fence=actionFence.current;
  if(!s.state||s.policy_enabled===false){setActions([]);setLoop(null);setUnavailableActions(0);return;}
  const r=await api({action:'actions',input:{operation:'list',epoch:s.state.profile.epoch,runtime_generation:s.runtime_generation}});
  let l=null,loopFailed=false;
  if(s.daily_loop_enabled){try{l=await api({action:'loop_state',epoch:s.state.profile.epoch,runtime_generation:s.runtime_generation});}catch{loopFailed=true;}}
  // Check after BOTH payloads: a clear on another device has no browser broadcast.
  const latest=await api({action:'state'});
  if(fence!==actionFence.current||pauseRequested.current)return;
  if(latest.clearing||latest.policy_enabled===false||latest.runtime_generation!==s.runtime_generation||latest.state?.profile.epoch!==s.state.profile.epoch){
   actionFence.current++;setPlan(null);setSnapshot(latest);setActions([]);setLoop(null);setUnavailableActions(0);
   if(reconcile)await loadActions(latest,false);return;
  }
  setActions(r.actions);setUnavailableActions(r.unavailable_count);setLoop(l);
  if(loopFailed)setError('每日准备与执行记录暂不可用，已有阅读功能仍可使用。');
 }
 async function loadState(){const fence=actionFence.current;const s=await api({action:'state'});if(fence!==actionFence.current)throw Object.assign(new Error('RUNTIME_STALE'),{code:'RUNTIME_STALE'});setSnapshot(s);return s;}
 async function loadPlan(s,refresh=false,b=budget,inc=completed){const fence=actionFence.current;if(pauseRequested.current||!s.state)return;if(s.policy_enabled===false){setPlan(null);setError('推荐已暂停；仍可查看设置并清除个人数据。');return;}const r=await api({action:'plan',epoch:s.state.profile.epoch,runtime_generation:s.runtime_generation,request_id:crypto.randomUUID(),budget_minutes:b,include_completed:inc,refresh});if(pauseRequested.current||fence!==actionFence.current)return;const latest=await api({action:'state'});if(fence!==actionFence.current||pauseRequested.current)return;if(latest.clearing||latest.policy_enabled===false||latest.runtime_generation!==s.runtime_generation||latest.state?.profile.epoch!==s.state.profile.epoch){actionFence.current++;setPlan(null);setSnapshot(latest);await loadActions(latest);return;}setPlan(r.plan);setSnapshot(latest);}
 useEffect(()=>{let active=true;setBusy(true);setError('');(async()=>{try{const s=await api({action:'state'});if(!active)return;setSnapshot(s);if(s.state){if(s.daily_loop_enabled&&s.policy_enabled!==false){try{await api({action:'daily',epoch:s.state.profile.epoch,runtime_generation:s.runtime_generation});}catch{setError('今日自动准备暂不可用，你仍可手动阅读或重试。');}}await loadActions(s);await loadPlan(s);}}catch(e){if(active)setError(ERR[e.code]||'暂时无法载入推荐，请继续使用资料库。');}finally{if(active)setBusy(false);}})();return()=>{active=false;};},[loadAttempt]);
 useEffect(()=>{
  let alive=true;
  const invalidate=(preservePending=false)=>{actionFence.current++;if(!preservePending)pending.current=null;setRetry(!!pending.current);setUndo(null);setPlan(null);setSnapshot(null);setActions([]);setLoop(null);setUnavailableActions(0);setActionText({});};
  const refreshFence=async()=>{const fence=actionFence.current;try{const s=await api({action:'state'});if(!alive)return;const old=snapshotRef.current;
   const changed=s.clearing||s.runtime_generation!==old?.runtime_generation||s.state?.profile.epoch!==old?.state?.profile.epoch;
   if(fence!==actionFence.current){if(changed||s.policy_enabled===false)invalidate(true);return;}
   if(s.policy_enabled===false){pauseRequested.current=true;invalidate(true);setSnapshot(s);setError('推荐已暂停；仍可查看设置并清除个人数据。');}
   else if(!pauseInFlight.current&&(pauseRequested.current||old?.policy_enabled===false)){
    pauseRequested.current=false;invalidate(true);setSnapshot(s);setLoadAttempt(n=>n+1);
   }else if(changed){invalidate();setSnapshot(s);}
  }catch{if(alive&&fence===actionFence.current)invalidate(true);}};
  const onVisible=()=>{if(document.visibilityState==='visible')refreshFence();};
  const channel=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('brain-personal-clear');
  if(channel)channel.onmessage=e=>{if(e.data?.kind==='cleared'){invalidate();refreshFence();}};
  document.addEventListener('visibilitychange',onVisible);
  return()=>{alive=false;channel?.close();document.removeEventListener('visibilitychange',onVisible);};
 },[]);
 async function request(body){
  if(pending.current&&pending.current!==body&&body.action!=='clear')return false;
  const operationFence=++actionFence.current;setBusy(true);setError('');setRetry(false);pending.current=body;
  let r;
  try{r=await api(body);if(operationFence!==actionFence.current){
   if(pending.current===body){pending.current=null;setRetry(false);}setUndo(null);
   if(body.action==='clear'){setConfirmClear(false);setSnapshot(null);setPlan(null);setActions([]);setLoop(null);setActionText({});const channel=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('brain-personal-clear');channel?.postMessage({kind:'cleared'});channel?.close();}
   setBusy(false);return false;
  }}catch(e){
   if(operationFence!==actionFence.current){if(pending.current===body)setRetry(true);setBusy(false);return false;}
   setError(ERR[e.code]||'操作未确认，请检查连接后重试。');
   const transient=!e.status||e.status>=500;
   setRetry(transient);
   if(!transient){pending.current=null;setUndo(null);}
   if(body.action==='clear'){
    // Hide personal material immediately, preserving the exact clear operation.
    setPlan(null);setActions([]);setLoop(null);setUnavailableActions(0);setActionText({});setUndo(null);setSnapshot({runtime_generation:body.runtime_generation,clearing:{epoch:body.epoch,event_id:body.event_id,expected_revision:body.expected_revision}});
    try{await loadState();}catch{}
   }else if(['ACTION_GONE','DAILY_STALE','ACTION_CONFIRMATION_REQUIRED','POLICY_DISABLED','EPOCH_STALE','RUNTIME_STALE','REVISION_CONFLICT','SOURCE_UNAVAILABLE','SOURCE_CONFLICT','UNDO_CONFLICT','PERSONAL_CONTEXT_GONE','CLEARING','SESSION_REQUIRED'].includes(e.code)){
    setPlan(null);setActions([]);setLoop(null);setSnapshot(null);try{const s=await loadState();await loadActions(s);}catch{}
   }
   setBusy(false);return false;
  }
  pending.current=null;setPlan(null);
  if(body.action==='actions')setActionText(t=>{const next={...t};delete next[body.input.action_id];if(body.input.expected_revision===0)delete next[body.input.canonical_id];return next;});
  if(body.action==='event'&&body.event.type!=='undo')setUndo(r.record);
  if(body.action==='clear'||body.event?.type==='undo')setUndo(null);
  if(body.action==='clear'){setActionText({});setActions([]);setLoop(null);setUnavailableActions(0);setConfirmClear(false);const channel=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('brain-personal-clear');channel?.postMessage({kind:'cleared'});channel?.close();}
  try{const s=await loadState();await loadActions(s);if(body.action!=='daily'||r.run.status==='ready')await loadPlan(s);}catch{setError('操作已保存，但推荐暂时无法刷新。请稍后点击换一批。');}
  setBusy(false);return true;
 }
 function event(type,target,value,planId=null){
  const g=type==='undo'?undo?.group:type==='article_value'?'value':['article_completed','article_defer'].includes(type)?'presentation':'profile';
  const valueTarget=type==='undo'?undo.event.target:target;
  const revision=g==='value'?(current.values[valueTarget]?.revision||0):current[g].revision;
  return request({action:'event',event:{event_id:crypto.randomUUID(),epoch:current.profile.epoch,runtime_generation:snapshot.runtime_generation,type,target,value,expected_revision:revision,plan_id:planId}});
 }
 function deleteAction(a){if(a.has_execution&&!window.confirm('删除这项行动会同时删除执行记录与实际结果，是否继续？'))return Promise.resolve(false);return request({action:'actions',input:{operation:'delete',epoch:current.profile.epoch,runtime_generation:snapshot.runtime_generation,action_id:a.id,request_id:crypto.randomUUID(),expected_revision:a.revision}});}
 function saveAction(x,status='draft',existing=false){
  if(existing&&status!=='accepted'&&x.has_execution&&!window.confirm('重新打开草稿会移除现有执行记录与实际结果，是否继续？'))return Promise.resolve(false);
  return request({action:'actions',input:{operation:'save',epoch:current.profile.epoch,runtime_generation:snapshot.runtime_generation,action_id:existing?x.id:crypto.randomUUID(),request_id:crypto.randomUUID(),expected_revision:existing?x.revision:0,plan_id:existing?x.plan_id:plan.plan_id,canonical_id:x.canonical_id,text:existing?x.text:actionText[x.canonical_id],status}}).then(ok=>{if(ok&&!existing)setActionText(t=>({...t,[x.canonical_id]:''}));});
 }
 async function refresh(b=budget,inc=completed){setBusy(true);setError('');try{const s=await loadState();await loadActions(s);await loadPlan(s,true,b,inc);}catch(e){setError(ERR[e.code]||'推荐暂时不可用。');}finally{setBusy(false);}}
 function clear(){const c=snapshot.clearing||{epoch:current.profile.epoch,event_id:crypto.randomUUID(),expected_revision:current.profile.revision};request({action:'clear',...c,runtime_generation:snapshot.runtime_generation});}
 return <main className="brain-reading">
  <style>{`.brain-reading{max-width:1020px;margin:auto;padding:28px 20px 80px;color:#172b29;background:#f7faf8;min-height:100vh;font-family:system-ui,sans-serif}.brain-reading [hidden]{display:none}.brain-reading a{color:#125e53;text-decoration:underline}.brain-reading h1{font-size:30px;margin:20px 0 8px}.brain-reading h2{font-size:20px}.brain-reading p{line-height:1.7}.brain-reading button,.brain-reading select,.brain-reading input{font:inherit;padding:10px;border:1px solid #98b7b0;border-radius:8px;background:white;color:#163d35;max-width:100%}.brain-reading button{cursor:pointer}.brain-reading button:disabled{opacity:.5;cursor:wait}.brain-reading button:focus-visible,.brain-reading a:focus-visible,.brain-reading input:focus-visible{outline:3px solid #18826e;outline-offset:3px}.brain-reading .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.brain-reading .card{background:white;border:1px solid #ceded7;border-radius:12px;padding:20px;margin:16px 0;overflow-wrap:anywhere}.brain-reading .note{color:#48665d;font-size:14px}.brain-reading .error{background:#fff1df;border:1px solid #cbaa70;padding:14px;border-radius:10px}.brain-reading .form{display:grid;gap:12px}.brain-reading label{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.brain-reading ol{padding:0;list-style:none}.brain-reading .primary{background:#155c4f;color:white}.brain-reading .quote{border-left:3px solid #aecbc0;padding-left:12px;font-size:14px}.brain-reading small{display:block;margin-top:8px}@media(max-width:600px){.brain-reading{padding:18px 14px 60px}.brain-reading h1{font-size:26px}.brain-reading .card{padding:15px}}`}</style>
  <a href="/knowledge">← 返回资料库</a>
  <h1>今日阅读</h1><button hidden={!current} disabled={pauseBusy||!current} onClick={emergencyPause}>紧急暂停推荐</button><p>把 1–2 小时留给值得深入的资料。Brain 按你明确设置的问题和兴趣安排阅读，不从停留或沉默猜测偏好。</p>
  <div className="row" hidden={!current} style={!current?{display:"none"}:undefined}><label>阅读预算 <select aria-label="阅读预算" value={budget} disabled={busy||!current} onChange={e=>{const b=Number(e.target.value);setBudget(b);refresh(b);}}>{[60,90,120].map(n=><option key={n} value={n}>{n} 分钟</option>)}</select></label>
   <label><input type="checkbox" checked={completed} disabled={busy||!current} onChange={e=>{setCompleted(e.target.checked);refresh(budget,e.target.checked);}}/>包含已读，方便重读</label>
   <button disabled={busy||!current} onClick={()=>refresh()}>换一批</button>
  </div>
  <div role="status" aria-live="polite">{busy?'正在处理…':error?<p className="error">{error}</p>:null}</div>
  {!busy&&!current&&!snapshot?.clearing&&<section className="card" aria-label="阅读服务状态"><h2>{snapshot?.availability==='not_enabled'?'今日阅读尚未开放':'暂时无法准备今日阅读'}</h2><p>{snapshot?.availability==='not_enabled'?'阅读服务尚未完成启用；这不表示你的资料库没有文章。个人记录和原文仍可在资料库中使用。':'本次没有取得有效的推荐结果，不代表文章数量为零。请重试，或回到资料库继续阅读。'}</p><div className="row"><a href="/knowledge">回资料库阅读与记录</a><button onClick={()=>setLoadAttempt(n=>n+1)}>重新检查阅读服务</button></div></section>}
  {retry&&<button disabled={busy} onClick={()=>pending.current&&request(pending.current)}>重试未确认的操作</button>}
  {snapshot?.clearing&&<section className="card"><h2>清除正在完成</h2><p>当前不展示旧画像或推荐。重试会继续同一次清除。</p><button disabled={busy} onClick={clear}>继续完成清除</button></section>}
  {current&&<>
   <details className="card" open={!current.profile.questions.length}><summary>我的问题与兴趣</summary><p className="note">首版主题范围：AI 工程、投资研究、知识系统。只匹配你明确填写的关键词；到期后停止问题加权。</p>
    <label><input type="checkbox" checked={current.profile.personalization_enabled} disabled={busy} onChange={e=>event('personalization_set','enabled',e.target.checked)}/>按我的问题和兴趣推荐</label>
    {TOPICS.map(([id,label])=><label key={id}>{label}<select aria-label={label} disabled={busy} value={current.profile.topics.find(t=>t.topic_id===id)?.value||'neutral'} onChange={e=>event('topic_set',id,e.target.value)}><option value="neutral">不偏好</option><option value="more">多看</option><option value="less">少看</option></select></label>)}
    <h2>当前问题</h2>{current.profile.questions.map(q=><div key={q.id} className="card"><strong>{q.text}</strong><p>{q.keywords.join('、')} · 有效至 {q.expires_at.slice(0,10)}</p><div className="row"><button disabled={busy} onClick={()=>{setQuestionId(q.id);setQuestion(q.text);setKeywords(q.keywords.join('，'));setExpiry(q.expires_at.slice(0,10));setDeadline(q.deadline?.slice(0,10)||'');setTimeSensitive(q.time_sensitive);}}>编辑 / 续期</button><button disabled={busy} onClick={()=>event('question_set',q.id,null)}>移除问题</button></div></div>)}
    <form className="form" onSubmit={e=>{e.preventDefault();const words=keywords.split(/[,，]/).map(x=>x.trim()).filter(Boolean);event('question_set',questionId||crypto.randomUUID(),{text:question,keywords:words,topic_ids:[],expires_at:`${expiry}T23:59:59.000Z`,deadline:deadline?`${deadline}T23:59:59.000Z`:null,time_sensitive:timeSensitive}).then(ok=>{if(ok){setQuestionId(null);setQuestion('');setKeywords('');setDeadline('');setTimeSensitive(false);}});}}>
     <label>正在研究什么？<input required maxLength={2000} value={question} onChange={e=>setQuestion(e.target.value)}/></label>
     <label>匹配关键词（逗号分隔）<input required value={keywords} onChange={e=>setKeywords(e.target.value)}/></label>
     <label>到期日期（UTC）<input type="date" required value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
     <label>处理截止日（可选，UTC）<input type="date" value={deadline} onChange={e=>setDeadline(e.target.value)}/></label><label><input type="checkbox" checked={timeSensitive} onChange={e=>setTimeSensitive(e.target.checked)}/>问题需要关注时间先后（缺可靠日期时不猜测）</label><button disabled={busy||(!questionId&&current.profile.questions.length>=10)}>{questionId?'更新问题':'保存问题'}</button>
    </form>
    {!!current.profile.blocked_sources.length&&<><h2>已屏蔽来源</h2>{current.profile.blocked_sources.map(s=><p key={s}>{s} <button disabled={busy} onClick={()=>event('source_block_set',s,false)}>取消屏蔽</button></p>)}</>}
   </details>
   {undo&&<button disabled={busy} onClick={()=>event('undo',undo.event.event_id,null)}>撤销上一次明确操作</button>}
   {plan&&<section aria-label="推荐阅读清单"><h2>本次 {plan.selected.length} 篇 · 预计 {plan.selected.reduce((n,x)=>n+x.minutes,0)} 分钟</h2>
    <p className="note">每日清单以 UTC 日期为界；仅覆盖最近最多 100 篇可用资料。质量证据暂不足，未知不等于低质量；部分正文的用时只是下界。</p>
    {!!plan.coverage?.oversize_or_budget_omitted&&<p>有 {plan.coverage.oversize_or_budget_omitted} 篇因正文体积超限未参与，请在资料库阅读。</p>}
    {!!plan.unavailable_count&&<p>{plan.unavailable_count} 篇来源已更新或不可用，已隐藏。</p>}
    {!plan.selected.length&&<p>当前没有适合装入预算的资料。可以调整兴趣、包含已读或回资料库查看长文。</p>}
    <ol>{plan.selected.map(x=><li data-reading-hash={x.body_hash} className="card" key={x.canonical_id}><h2><a href={`/knowledge?open=${encodeURIComponent(x.saved_id)}`}>{x.title||'未命名资料'}</a></h2>
     <p>{P[x.p]} · 质量：{x.c==='U'?'证据不足，暂未知':x.c} · {x.estimate_is_lower_bound?'至少约':'预计'} {x.minutes} 分钟 <VerdictBadge machine={x.machine} savedId={x.saved_id}/></p>
     <p className="note">{x.source_id}</p>{x.matches?.[0]&&<p className="quote">匹配{x.matches[0].field==='title'?'标题':'原文'}：“{x.matches[0].quote}”</p>}
     <div className="row"><button disabled={busy} onClick={()=>event('article_value',x.body_hash,'useful',plan.plan_id)}>有帮助{current.values[x.body_hash]?.value==='useful'?' ✓':''}</button><button disabled={busy} onClick={()=>event('article_value',x.body_hash,'not_useful',plan.plan_id)}>帮助不大{current.values[x.body_hash]?.value==='not_useful'?' ✓':''}</button>
      <button disabled={busy} onClick={()=>event('article_completed',x.body_hash,!current.presentation.completed_hashes.includes(x.body_hash),plan.plan_id)}>{current.presentation.completed_hashes.includes(x.body_hash)?'标为未读':'已读完'}</button>
      <button disabled={busy} onClick={()=>event('article_defer',x.body_hash,new Date(Date.now()+7*86400000).toISOString(),plan.plan_id)}>暂缓 7 天</button>
      <button disabled={busy} onClick={()=>event('source_block_set',x.source_id,true)}>屏蔽此来源</button></div>
     <form className="form" onSubmit={e=>{e.preventDefault();saveAction(x);}}><label>读后下一步<input aria-label={`读后下一步：${x.title||'未命名资料'}`} required maxLength={2000} value={actionText[x.canonical_id]||''} onChange={e=>setActionText(t=>({...t,[x.canonical_id]:e.target.value}))}/></label><button disabled={busy||retry}>保存行动草稿</button></form>
     <small className="note">读完与暂缓同时适用于同一正文的副本。“帮助不大”不会改变主题偏好。摘要纠错请在原阅读面板提交。</small>
    </li>)}</ol>
   </section>}
   {snapshot.daily_loop_enabled&&snapshot.policy_enabled!==false&&<DailyActionPanel key={`${current.profile.epoch}:${snapshot.runtime_generation}`} loop={loop} actions={actions} busy={busy||retry} submit={(action,input)=>request({action,epoch:current.profile.epoch,runtime_generation:snapshot.runtime_generation,...input})}/>}
   <section className="card" aria-label="读后行动"><h2>读后行动</h2><p className="note">由你明确采纳后才记为行动；采纳不代表执行完成，也不会自动下单或发送任务。{snapshot.daily_loop_enabled?'采纳后可继续确认创建执行任务。重新打开或删除草稿会移除关联任务与结果。清除个人推荐数据会同时删除这些记录。':'清除个人推荐数据会同时删除这些草稿。'}</p>
    {!!unavailableActions&&<p>{unavailableActions} 条行动的原文已变化或不可用，内容已隐藏。</p>}
    {!actions.length&&<p>阅读后写下下一步，保存到这里。</p>}
    {actions.map(a=>a.unavailable?<article className="card" key={a.id}><p>原文已更新或不可用，行动内容已隐藏。</p><button disabled={busy||retry} onClick={()=>deleteAction(a)}>删除不可用的行动</button></article>:<article className="card" key={a.id}><p>{a.text}</p>{a.confirmation_required&&<p>备份恢复后，请核对原文并重新确认这项行动。</p>}<a href={`/knowledge?open=${encodeURIComponent(a.saved_id)}`}>核对原文：{a.title||'未命名资料'}</a><p>{a.status==='accepted'?'已采纳':a.status==='dismissed'?'已放弃':'待确认草稿'}{a.accepted_at?` · ${new Date(a.accepted_at).toLocaleString()}`:''}</p><div className="row">{a.status==='draft'?<><form className="form" onSubmit={e=>{e.preventDefault();saveAction({...a,text:actionText[a.id]??a.text},'draft',true);}}><label>修改行动草稿<input required maxLength={2000} value={actionText[a.id]??a.text} onChange={e=>setActionText(t=>({...t,[a.id]:e.target.value}))}/></label><button disabled={busy||retry||(actionText[a.id]??a.text)===a.text}>保存修改</button></form><button disabled={busy||retry||(actionText[a.id]??a.text)!==a.text} onClick={()=>saveAction(a,'accepted',true)}>采纳这项行动</button><button disabled={busy||retry} onClick={()=>saveAction(a,'dismissed',true)}>放弃</button></>:<button disabled={busy||retry} onClick={()=>saveAction(a,'draft',true)}>重新打开草稿</button>}<button disabled={busy||retry} onClick={()=>deleteAction(a)}>删除行动</button></div></article>)}
   </section>
   <section className="card"><h2>清除个人推荐数据</h2><p>删除行动草稿、{snapshot.daily_loop_enabled?'关联执行任务及结果、':''}问题、偏好、价值反馈、阅读状态及推荐理由，保留原文章。备份按保留期到期删除；恢复时先应用独立清除记录，防止旧画像重新出现。此操作不可撤销。</p>
    {!confirmClear?<button disabled={busy} onClick={()=>setConfirmClear(true)}>清除画像与推荐记录</button>:<div className="row"><button disabled={busy} onClick={clear}>确认清除</button><button disabled={busy} onClick={()=>setConfirmClear(false)}>取消</button></div>}
   </section>
  </>}
 </main>;
}
