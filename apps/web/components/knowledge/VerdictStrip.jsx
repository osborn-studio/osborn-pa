'use client';
import {verdictOf} from './MachineAnalysis';
import ReadingDigest from './ReadingDigest';
// The single piece of analysis shown in the reading column (Reader redesign 2026-09-28):
// overall score, reading verdict and the layered reading digest. Scoring evidence stays in the sidebar.
const TONES={read:'var(--primary-bright, #7eeee5)',skim:'#f0c29f',skip:'#a9b4c2',verify:'#9cc4fb'};
export default function VerdictStrip({analysis}){
 if(!analysis?.enabled)return null;
 const {current,artifact:a,held}=analysis;
 if(!a){
  if(!current?.job||held)return null;
  return <p role="status" style={{margin:'0 0 20px',fontSize:13,color:'var(--text-muted, #8a97a8)'}}>云分析进行中，完成后这里显示总分与阅读建议。</p>;
 }
 const v=verdictOf(a),score=v.score,color=TONES[v.verdict]||'var(--text, #e0e6ed)';
 const scored=Number.isInteger(score);
 const ring=scored?`conic-gradient(${color} 0 ${score}%, var(--bg-4, #1c2b42) ${score}% 100%)`:'var(--bg-4, #1c2b42)';
 const scoredCount=(a.dimensions||[]).filter(d=>d.value!==null).length;
 return <section aria-label="阅读建议" style={{display:'flex',alignItems:'flex-start',gap:18,padding:'14px 18px',margin:'0 0 24px',borderRadius:12,background:'var(--bg-2, #111a2b)',border:'1px solid var(--border, rgba(100,210,255,0.12))'}}>
  <div aria-hidden="true" style={{width:58,height:58,flexShrink:0,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',background:ring}}>
   <div style={{width:46,height:46,borderRadius:'50%',background:'var(--bg-2, #111a2b)',display:'flex',alignItems:'center',justifyContent:'center',fontSize:18,fontWeight:700,fontVariantNumeric:'tabular-nums'}}>{scored?score:'—'}</div>
  </div>
  <div style={{flexGrow:1,minWidth:0,display:'grid',gap:4}}>
   <div style={{display:'flex',alignItems:'baseline',gap:10,flexWrap:'wrap'}}>
    <span data-verdict={v.verdict||'none'} style={{fontSize:15,fontWeight:700,color}}>{v.label||'暂无阅读建议'}</span>
    <span style={{fontSize:12,color:'var(--text-muted, #8a97a8)'}}>{scored?`总分 ${score} · 8 维中 ${scoredCount} 项已评分`:'各维度暂不评分'}</span>
   </div>
   <ReadingDigest summary={a.summary}/>
  </div>
 </section>;
}
