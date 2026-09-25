'use client';
import {useState} from 'react';
export default function DailyActionPanel({loop,actions,busy,submit}){
 const [confirm,setConfirm]=useState(null),[results,setResults]=useState({});
 const run=loop?.run, items=loop?.actions||[];
 return <section className="card" aria-label="每日准备与行动结果">
  <h2>每日准备与行动结果</h2>
  <p role="status">{!run?'今日清单尚未准备':run.status==='ready'?'今日清单已准备':run.status==='failed'?'今日准备失败，可以重试':'正在准备今日清单；若长时间未完成，可重试'}{run?.day?` · ${run.day} UTC`:''}</p>
  <p className="note">每天默认准备 90 分钟的清单；打开页面也会补做。换一批和调整预算仍由你决定。</p>
  <button disabled={busy} onClick={()=>submit('daily',{})}>检查 / 重试今日准备</button>
  {actions.filter(a=>!a.unavailable&&a.status==='accepted'&&!items.some(x=>x.draft_id===a.id&&!x.suspended)).map(a=><div className="card" key={a.id}>
   <p>{a.text}</p>
   {confirm!==a.id?<button disabled={busy} onClick={()=>setConfirm(a.id)}>创建执行任务</button>:<><p>确认把这项已采纳的行动加入任务？将保留原文关联；重新打开、删除草稿或清除阅读数据会移除该任务及结果。</p><button disabled={busy} onClick={()=>submit('action_create',{draft_id:a.id,expected_revision:a.revision,request_id:crypto.randomUUID(),confirmed:true}).then(ok=>{if(ok)setConfirm(null);})}>确认创建任务</button> <button disabled={busy} onClick={()=>setConfirm(null)}>取消创建</button></>}
  </div>)}
  {items.map(a=>a.suspended?<article key={a.id}><p>备份恢复后的行动已暂停，原结果暂不展示。请核对并重新采纳草稿，再确认恢复执行记录。</p></article>:a.unavailable?<article key={a.id}><p>原文已变化，关联行动内容已隐藏。可在读后行动中删除。</p></article>:<article className="card" key={a.id}>
   <h3>{a.title}</h3><a href={`/knowledge?open=${encodeURIComponent(a.saved_id)}`}>查看行动来源</a>
   <p>阅读：{a.read?'已读':'未标记已读'} · 价值：{a.value==='useful'?'有帮助':a.value==='not_useful'?'帮助不大':'未评价'} · 行动：{a.task_status==='done'?'已完成':a.task_status==='deleted'?'任务已删除':'待执行'}</p>
   {a.result&&<p>实际结果：{a.result}</p>}
   {a.task_status!=='deleted'&&<form className="form" onSubmit={e=>{e.preventDefault();submit('action_complete',{action_id:a.id,expected_revision:a.revision,request_id:crypto.randomUUID(),result:results[a.id]??a.result??''}).then(ok=>{if(ok)setResults(v=>{const n={...v};delete n[a.id];return n;});});}}>
    <label>行动结果<input required maxLength={2000} value={results[a.id]??a.result??''} onChange={e=>setResults(v=>({...v,[a.id]:e.target.value}))}/></label>
    <button disabled={busy||(!results[a.id]&&!!a.result&&a.task_status==='done')}>{a.result?'更新结果并标记完成':'记录结果并完成任务'}</button>
   </form>}
  </article>)}
  <p className="note">读过、有帮助、采取行动分别记录；完成任务不会自动改变阅读评价或推荐偏好。</p>
 </section>;
}
