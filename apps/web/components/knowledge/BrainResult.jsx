'use client';
import {useEffect,useState} from 'react';
import {enqueueKnowledgeAction} from '../../lib/local/knowledge-bridge';
import outbox from '../../lib/local/outbox';
const labels={deployment_not_configured:'云端传输与授权尚未配置；当前仅支持隔离文件验收',no_result:'尚未导入 Brain 成果',source_unavailable:'来源尚未完成快照',version_mismatch:'来源已更新，请重新加工',withdrawn:'来源或共享权限已撤回',stale:'成果已失效，请重新加工',scope_denied:'当前作用域无权查看',policy_blocked:'没有当前有效的展示许可',not_daily_baseline:'此成果尚未满足日常展示条件',citation_invalid:'引用校验未通过',reader_bridge_disabled:'Brain 回接尚未启用',bridge_not_ready:'Brain 回接尚未完成迁移'};
Object.assign(labels,{hash_mismatch:'成果文件完整性校验未通过',build_provenance_required:'缺少当前版本标识，请联系管理员',fixture_not_operational:'工程测试包不能作为真实成果导入',invalid_receipt:'Brain 回执与待送事件不一致',unprepared_receipt:'请先导出对应反馈再导入回执',explicit_export_confirmation_required:'请填写候选理由并确认导出',offline:'离线，暂时无法核对成果'});
const message=code=>Object.hasOwn(labels,code)?labels[code]:'请求未完成，请检查同步状态。';
const values=[['worth_reading','值得读'],['defer','稍后读'],['not_relevant','不相关'],['changed_view','改变判断'],['action_taken','促成行动']];
async function api(body){const r=await fetch('/api/knowledge-brain',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw new Error(message(d.error));return d;}
function download(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export default function BrainResult({article}){
 const [view,setView]=useState(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[value,setValue]=useState('worth_reading'),[reason,setReason]=useState(''),[phase,setPhase]=useState('after_reading'),[candidateReason,setCandidateReason]=useState(''),[company,setCompany]=useState(''),[grant,setGrant]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[receipt,setReceipt]=useState(null),[citation,setCitation]=useState(null),[syncScope,setSyncScope]=useState(''),[scopes,setScopes]=useState([]),[reload,setReload]=useState(0);
 useEffect(()=>{
  let live=true,serial=0;setView(null);setCitation(null);setReceipt(null);setError('');setNotice('');setGrant('');setConfirmed(false);setCandidateReason('');setCompany('');setReason('');setSyncScope('');
  fetch('/api/knowledge-brain?action=scopes',{cache:'no-store'}).then(r=>r.json()).then(d=>{if(live)setScopes(d.scopes||[]);}).catch(()=>{});
  const refresh=async()=>{const turn=++serial;setView(null);setCitation(null);try{const r=await fetch(`/api/knowledge-brain?id=${encodeURIComponent(article.id)}`,{cache:'no-store'});const data=await r.json();if(live&&turn===serial){setView(r.ok?data:{status:data.error});if(r.ok&&data.owner_scope)setSyncScope(previous=>previous||(data.owner_scope.workspace_id||'personal'));}}catch{if(live&&turn===serial)setView({status:'offline'});}};
  refresh();const timer=setInterval(refresh,60000);const visible=()=>{if(document.visibilityState==='visible')refresh();else{setView(null);setCitation(null);}};document.addEventListener('visibilitychange',visible);
  return()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
 },[article.id,reload]);
 const run=async(fn)=>{if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){setError(e.message);}finally{setBusy(false);}};
 const feedback=()=>run(async()=>{
  if(!reason.trim())throw new Error('请填写这次判断的理由。');
  await enqueueKnowledgeAction({id:article.id,revision:article.bridge_revision,valueFeedback:{value,reason,phase}});
  const r=await outbox.replay({fetcher:fetch});setNotice(r.dead?'反馈发生冲突，请查看同步状态。':'反馈已保存到 PA 队列；Brain 回执确认前仍为待送达。');setReason('');
 });
 const upload=async(event,action)=>{const file=event.target.files?.[0];event.target.value='';if(!file)return;await run(async()=>{if(file.size>2*1024*1024)throw new Error('文件超过 2 MiB');const data=JSON.parse(await file.text());const result=await api(action==='ack'?{action,receipts:data.receipts}:{action,files:data.files});setReceipt(result);if(action==='import')setReload(n=>n+1);setNotice(action==='ack'?'Brain 回执已核验并保存。':'成果已导入；刷新后按当前权限展示。');});};
 return <section aria-label="Brain 知识成果" style={{border:'1px solid rgba(78,205,196,.25)',padding:16,borderRadius:8,margin:'20px 0',overflowWrap:'anywhere'}}>
  <h2 style={{fontSize:16}}>Brain 知识成果</h2>
  <p style={{fontSize:12}}>以下为派生解释；原文仍由 PA 保存。</p>
  {!view?<p>正在核对来源与权限…</p>:view.status!=='current'?<p role="status">{message(view.status)}</p>:<>
   <p>修订 {view.result.revision_id} · 更新于 {view.result.generated_at}</p>
   <p>{view.result.previous_revision_id?`替代修订 ${view.result.previous_revision_id}`:'首次修订'}</p>
   <div style={{whiteSpace:'pre-wrap'}}>{view.result.text}</div>
   <ul>{view.result.references.map(c=><li key={c.claim_id}><button type="button" onClick={()=>run(async()=>{setCitation(null);const r=await fetch(`/api/knowledge-brain?id=${encodeURIComponent(article.id)}&claim=${encodeURIComponent(c.claim_id)}`,{cache:'no-store'});const d=await r.json();if(d.status!=='current'){setView({status:d.status||d.error});throw new Error('引用已不可访问');}setCitation(d.citation);})}>查看出处：{c.text||c.claim_id}</button></li>)}</ul>
   {citation&&<blockquote style={{whiteSpace:'pre-wrap'}}>{citation.quote}<footer>来源版本 {citation.source_ref.version_id} · UTF-8 字节 {citation.span.start}–{citation.span.end}</footer></blockquote>}
  </>}
  <details><summary>记录阅读价值</summary>
   <label>价值判断 <select aria-label="价值判断" value={value} onChange={e=>setValue(e.target.value)}>{values.map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label>
   <label>阶段 <select aria-label="阅读阶段" value={phase} onChange={e=>setPhase(e.target.value)}><option value="before_reading">阅读前</option><option value="after_reading">阅读后</option></select></label>
   <textarea aria-label="反馈理由" maxLength={2048} value={reason} onChange={e=>setReason(e.target.value)} placeholder="这次判断的理由" style={{display:'block',width:'100%'}}/>
   <button disabled={busy} onClick={feedback}>保存价值反馈</button>
  </details>
  <details><summary>显式文件同步</summary>
   <p>当前为隔离文件验收。Brain 落库后导入回执才算送达；云端传输尚未配置。</p><label>反馈作用域 <select aria-label="反馈作用域" value={syncScope} onChange={e=>setSyncScope(e.target.value)}><option value="">等待作用域确认</option>{Array.from(new Set([...scopes.map(s=>s.workspace_id||'personal'),...(syncScope?[syncScope]:[])])).map(s=><option key={s} value={s}>{s==='personal'?'个人':s}</option>)}</select></label>
   <button disabled={busy||!syncScope} onClick={()=>run(async()=>{const d=await api({action:'prepare',workspace_id:syncScope==='personal'?null:syncScope});download('pa-feedback-transfer.json',d);setNotice(`已导出 ${d.events.length} 个事件，${d.blocked.length} 个被阻止。`);})}>导出待送反馈</button>
   <button disabled={busy||!syncScope} onClick={()=>run(async()=>{const d=await api({action:'prepare',retry:true,workspace_id:syncScope==='personal'?null:syncScope});download('pa-feedback-transfer-retry.json',d);setNotice('已显式重试，事件 ID 保持不变。');})}>重试未送达反馈</button>
   <label>导入 Brain 回执 <input aria-label="导入 Brain 回执" type="file" accept="application/json" onChange={e=>upload(e,'ack')}/></label>
   <label>导入 Brain 成果 <input aria-label="导入 Brain 成果" type="file" accept="application/json" onChange={e=>upload(e,'import')}/></label>
   <button disabled={!syncScope} onClick={()=>run(async()=>{const r=await fetch('/api/knowledge-brain?action=delivery'+(syncScope!=='personal'?`&workspace=${encodeURIComponent(syncScope)}`:''),{cache:'no-store'});const d=await r.json();if(!r.ok)throw new Error(d.error);setReceipt(d);})}>查看送达状态</button>
   {receipt&&<pre style={{whiteSpace:'pre-wrap',maxHeight:200,overflow:'auto'}}>{JSON.stringify(receipt,null,2)}</pre>}
  </details>
  <details><summary>进入投研</summary>
   <label>候选理由 <textarea aria-label="候选理由" maxLength={2048} value={candidateReason} onChange={e=>setCandidateReason(e.target.value)}/></label>
   <label>公司候选（可留空）<input aria-label="公司候选" maxLength={200} value={company} onChange={e=>setCompany(e.target.value)}/></label>
   <label>导出许可 <select aria-label="导出许可" value={grant} onChange={e=>setGrant(e.target.value)}><option value="">请选择已批准的 Alpha 本地导出许可</option>{(view?.export_grants||[]).map(g=><option key={g} value={g}>{g}</option>)}</select></label>
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>允许把上面填写的理由与获准来源导出到本机 Alpha 候选包</label>
   <button disabled={busy||!confirmed||!grant||!view?.export_grants?.includes(grant)} onClick={()=>run(async()=>{const pack=await api({action:'candidate',id:article.id,reason:candidateReason,company_name:company,grant_id:grant,confirm_export:confirmed});download('research-candidate-pack.json',pack);setNotice('候选包已导出，公司身份仍待核实。');})}>导出投研候选</button>
  </details>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
