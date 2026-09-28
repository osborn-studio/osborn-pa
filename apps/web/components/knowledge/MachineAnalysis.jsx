'use client';
import {analysisVerdict} from '../../app/api/lib/brain-cloud/verdict.js';
// The cloud analysis section of the Reader's "我的记录" sidebar (Reader redesign 2026-09-28).
// Presentation only: state and commands come from useMachineAnalysis, shared with the verdict
// strip above the article, which is where the summary is shown.
export const dimensionNames={relevance:'相关性',verifiability:'可核验性',novelty:'新颖性',freshness:'时效性',explanatory_depth:'解释深度',actionability:'可行动性',corroboration:'交叉佐证',attention_return:'注意力回报'};
const feedbackLabels={useful:'有帮助',not_useful:'帮助不大',needs_correction:'需要纠正'};
const heading={fontSize:12,fontWeight:600,color:'var(--text-muted, #8a97a8)',letterSpacing:'0.04em',margin:0};
const chip={display:'inline-flex',alignItems:'center',minHeight:28,padding:'0 10px',borderRadius:6,background:'var(--bg-3, #162236)',color:'var(--text, #e0e6ed)',fontSize:12.5};
const quote={whiteSpace:'pre-wrap',margin:'8px 0',paddingLeft:12,borderLeft:'2px solid var(--primary, #4ecdc4)'};
const textButton={minHeight:32,padding:0,border:'none',background:'transparent',color:'var(--primary, #4ecdc4)',fontSize:12.5,cursor:'pointer',textAlign:'left'};
export function verdictOf(artifact){
 return artifact?analysisVerdict({conclusion:artifact.conclusion,values:(artifact.dimensions||[]).map(d=>d.value)}):null;
}
export default function MachineAnalysis({analysis}){
 const {current,artifact:a,held,busy,error,originalAvailable,pendingValue,enqueue,revoke,feedback,refresh}=analysis;
 const bars=a?.dimensions||[];
 return <section aria-label="云端 AI 分析" aria-busy={busy} style={{display:'grid',gap:16,overflowWrap:'anywhere',lineHeight:1.55}}>
  <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline',gap:8}}>
   <h2 style={{fontSize:14,margin:0}}>云端 AI 分析</h2>
   {a&&<span style={{fontSize:11.5,color:'var(--text-muted, #8a97a8)'}}>{a.model} · {a.source_completeness==='partial'?'部分正文':'来源完整性未知'}</span>}
  </div>
  <p style={{margin:0,fontSize:12,color:'var(--text-muted, #8a97a8)'}}>AI 分析，未经人工复核；引用与原文逐字核对，观点尚未验证。</p>
  {!current&&!error&&<p role="status" style={{margin:0,fontSize:13}}>{!originalAvailable?'原文暂不可用，请重新加载文章。':'正在核对来源和分析状态…'}</p>}
  {current&&!a&&<p role="status" style={{margin:0,fontSize:13}}>{held?'上次分析已停止，需要你重新授权后才会再调用模型。':current.job?'已进入分析队列；结果尚未回传。':'此文尚无云端分析。'}</p>}
  {current&&(!current.job||held)&&<div style={{display:'grid',gap:8}}><p style={{margin:0,fontSize:13}}>授权后，本篇正文会发送至 DeepSeek 进行分析。</p><button type="button" disabled={busy} onClick={enqueue} style={{minHeight:40}}>{held?'重新授权分析（可能再次产生调用）':'授权 DeepSeek 分析此文'}</button></div>}
  {a&&<>
   <fieldset disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0,display:'grid',gap:8}}>
    <legend style={{...heading,marginBottom:8}}>这篇对我</legend>
    <div style={{display:'grid',gridTemplateColumns:'repeat(3, minmax(0, 1fr))',gap:6}}>
     {Object.entries(feedbackLabels).map(([value,label])=>{const on=current.feedback?.value===value;return <button key={value} type="button" aria-pressed={on} disabled={!!pendingValue&&pendingValue!==value} onClick={()=>feedback(value)} style={{minHeight:40,borderRadius:8,border:`1px solid ${on?'rgba(78,205,196,0.5)':'var(--border, rgba(100,210,255,0.14))'}`,background:on?'rgba(78,205,196,0.16)':'var(--bg-2, #111a2b)',color:on?'var(--primary-bright, #7eeee5)':'var(--text, #e0e6ed)',fontWeight:600,cursor:'pointer'}}>{label}</button>;})}
    </div>
   </fieldset>
   {current.feedback&&<p role="status" style={{margin:0,fontSize:12.5}}>你的反馈：{feedbackLabels[current.feedback.value]}。已保存到 PA；{current.feedback_delivery==='acknowledged'?'Brain 已确认收妥。':'等待 Brain 回执。'}</p>}
   {a.topics?.length>0&&<div style={{display:'grid',gap:8}}>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline'}}><h3 style={heading}>关键词</h3><span style={{fontSize:11,color:'var(--text-muted, #8a97a8)'}}>由云分析生成</span></div>
    <ul aria-label="云分析关键词" style={{listStyle:'none',margin:0,padding:0,display:'flex',flexWrap:'wrap',gap:6}}>{a.topics.map(t=><li key={t} style={chip}>{t}</li>)}</ul>
   </div>}
   <div style={{display:'grid',gap:8}}>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline'}}><h3 style={heading}>八维评分</h3><span style={{fontSize:11,color:'var(--text-muted, #8a97a8)'}}>每项 0–3</span></div>
    <ul aria-label="八维评分" style={{listStyle:'none',margin:0,padding:0,display:'grid',gap:7}}>{bars.map(d=><li key={d.id} style={{display:'grid',gridTemplateColumns:'78px minmax(0, 1fr) 30px',alignItems:'center',gap:10,fontSize:12.5}}>
     <span>{dimensionNames[d.id]}</span>
     <span aria-hidden="true" style={{height:6,borderRadius:3,background:'var(--bg-4, #1c2b42)',overflow:'hidden'}}><span style={{display:'block',height:6,borderRadius:3,width:d.value===null?0:`${Math.round(d.value/3*100)}%`,background:d.value>=3?'var(--primary, #4ecdc4)':d.value===2?'#3a9e97':'var(--accent, #e8a87c)'}}/></span>
     <span style={{textAlign:'right',fontVariantNumeric:'tabular-nums'}}>{d.value===null?'—':d.value}</span>
    </li>)}</ul>
    <details><summary style={{...textButton,display:'list-item'}}>八维评分与依据</summary><dl style={{margin:'8px 0 0'}}>{bars.map(d=><div key={d.id}><dt style={{fontSize:13}}><strong>{dimensionNames[d.id]}</strong> · {d.value===null?'暂不评分':`${d.value} / 3`}</dt><dd style={{margin:'4px 0 14px',fontSize:12.5}}>{d.reason}{d.evidence.kind==='source'?<blockquote style={quote}>{d.evidence.quote}</blockquote>:<p>依据：{d.evidence.basis}</p>}</dd></div>)}</dl></details>
    <details><summary style={{...textButton,display:'list-item'}}>关键判断与原文引用</summary>{a.claims.length?a.claims.map((c,i)=><div key={i} style={{fontSize:12.5}}><p>{c.text}</p><blockquote style={quote}>{c.quote}</blockquote></div>):<p style={{fontSize:12.5}}>本次没有可展示的关键判断。</p>}</details>
   </div>
   {a.next_actions?.length>0&&<div style={{display:'grid',gap:8}}>
    <h3 style={heading}>建议下一步</h3>
    <ul style={{margin:0,paddingLeft:18,display:'grid',gap:4,fontSize:13}}>{a.next_actions.map((x,i)=><li key={i}>{x}</li>)}</ul>
   </div>}
  </>}
  {current?.job&&!held&&<details><summary style={{...textButton,color:'var(--text-muted, #8a97a8)',display:'list-item'}}>停止或撤回本次分析</summary>
   <p style={{fontSize:12.5}}>撤回只针对本次任务，并隐藏其结果。已发出的模型调用可能仍会计费；再次授权可能产生新的调用。已经记录的阅读反馈仍会送达 Brain。</p>
   <button type="button" disabled={busy} onClick={revoke} style={{minHeight:40}}>撤回本次任务授权</button>
  </details>}
  {error&&<p role="alert" style={{margin:0,fontSize:13}}>{error}</p>}
  <button type="button" onClick={refresh} style={{...textButton,color:'var(--text-muted, #8a97a8)'}}>重新加载分析</button>
 </section>;
}
