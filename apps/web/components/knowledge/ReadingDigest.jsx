'use client';
const headings=['内容摘要','核心观点','文章脉络','阅读收获'];
// A versioned Brain prompt uses these headings inside the existing summary string.
// Historical/partial output stays readable as plain text. Never interpret model text as HTML.
export function readingDigestSections(summary){
 if(typeof summary!=='string')return null;
 const matches=[...summary.matchAll(/^### (内容摘要|核心观点|文章脉络|阅读收获)\s*$/gm)];
 if(matches.length!==4||matches.some((m,i)=>m[1]!==headings[i]))return null;
 const oneLiner=summary.slice(0,matches[0].index).trim();
 const sections=matches.map((m,i)=>({title:m[1],body:summary.slice(m.index+m[0].length,matches[i+1]?.index??summary.length).trim()}));
 return oneLiner&&sections.every(s=>s.body)?{oneLiner,sections}:null;
}
const paragraph={margin:0,fontSize:13.5,lineHeight:1.8,whiteSpace:'pre-wrap',overflowWrap:'anywhere'};
export default function ReadingDigest({summary}){
 const digest=readingDigestSections(summary);
 if(!digest)return <p style={paragraph}>{summary}</p>;
 return <div aria-label="AI 阅读梗概" style={{display:'grid',gap:12}}>
  <p style={{...paragraph,fontWeight:600}}>{digest.oneLiner}</p>
  <details open>
   <summary style={{cursor:'pointer',fontSize:12.5,color:'var(--primary, #4ecdc4)',minHeight:32}}>阅读梗概</summary>
   <div style={{display:'grid',gap:16}}>{digest.sections.map(section=><section key={section.title}>
    <h3 style={{margin:'0 0 6px',fontSize:12.5,color:'var(--text-muted, #8a97a8)'}}>{section.title}</h3>
    {section.title==='核心观点'?<ul style={{...paragraph,paddingLeft:20}}>{section.body.split('\n').filter(line=>line.trim()).map((line,i)=><li key={i}>{line.replace(/^\s*[-*]\s+/,'')}</li>)}</ul>:<p style={paragraph}>{section.body}</p>}
   </section>)}</div>
  </details>
 </div>;
}
