// @vitest-environment jsdom
// Reader redesign 2026-09-28: verdict strip above the article, "我的记录" sidebar, collapsible
// columns and focus mode, keywords from the cloud analysis, one-step keyword add.
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi,beforeEach,afterEach,describe} from 'vitest';
import VerdictStrip from '../components/knowledge/VerdictStrip.jsx';
import MachineAnalysis from '../components/knowledge/MachineAnalysis.jsx';
import ReadingPanel from '../components/knowledge/ReadingPanel.jsx';
import PersonalArticleNotes from '../components/knowledge/PersonalArticleNotes.jsx';
let host,root;
const memoryStorage=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),clear:()=>m.clear()};};
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.stubGlobal('localStorage',memoryStorage());host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.unstubAllEnvs();});
const ids=['relevance','verifiability','novelty','freshness','explanatory_depth','actionability','corroboration','attention_return'];
const artifact=(values=[3,2,2,3,2,1,2,3],extra={})=>({summary:'一句话摘要',model:'deepseek-flash',source_completeness:'partial',conclusion:'read',topics:['推理成本','个人知识库'],next_actions:['对照自己的笔记工作流'],claims:[],dimensions:ids.map((id,i)=>({id,value:values[i],reason:`理由${i}`,evidence:{kind:'metadata',basis:'元数据'}})),...extra});
const analysis=(over={})=>({enabled:true,current:{job:{id:'j',state:'published'},feedback:null},artifact:artifact(),held:false,busy:false,error:'',originalAvailable:true,pendingValue:null,enqueue:vi.fn(),revoke:vi.fn(),feedback:vi.fn(),refresh:vi.fn(),...over});
const render=el=>act(async()=>root.render(el));
const button=name=>[...host.querySelectorAll('button')].find(b=>b.textContent.trim()===name||b.getAttribute('aria-label')===name);

describe('VerdictStrip',()=>{
 it('shows the overall score, reading verdict and summary of a published analysis',async()=>{
  await render(<VerdictStrip analysis={analysis()}/>);
  const strip=host.querySelector('[aria-label="阅读建议"]');
  expect(strip.textContent).toContain('75');
  expect(strip.querySelector('[data-verdict]').textContent).toBe('值得精读');
  expect(strip.textContent).toContain('一句话摘要');
 });
 it('says analysis is in progress for a queued job, and shows nothing otherwise',async()=>{
  await render(<VerdictStrip analysis={analysis({artifact:null,current:{job:{id:'j',state:'pending'}}})}/>);
  expect(host.textContent).toContain('云分析进行中');
  await render(<VerdictStrip analysis={analysis({artifact:null,current:{job:null}})}/>);
  expect(host.textContent).toBe('');
  await render(<VerdictStrip analysis={analysis({enabled:false})}/>);
  expect(host.textContent).toBe('');
 });
});

describe('MachineAnalysis sidebar section',()=>{
 it('shows cloud keywords, the eight bars and next actions, with the summary left to the strip',async()=>{
  await render(<MachineAnalysis analysis={analysis()}/>);
  expect([...host.querySelectorAll('[aria-label="云分析关键词"] li')].map(li=>li.textContent)).toEqual(['推理成本','个人知识库']);
  expect(host.querySelectorAll('[aria-label="八维评分"] li')).toHaveLength(8);
  expect(host.textContent).toContain('对照自己的笔记工作流');
  expect(host.textContent).not.toContain('一句话摘要');
 });
 it('sends one-tap feedback',async()=>{
  const a=analysis();await render(<MachineAnalysis analysis={a}/>);
  await act(async()=>button('有帮助').click());
  expect(a.feedback).toHaveBeenCalledWith('useful');
 });
});

describe('ReadingPanel layout',()=>{
 const props={article:{id:'A',title:'Title',read_at:null,url:'https://example.com/a'},content:'Body',ttsState:'idle',onToggleRead:()=>{},onToggleStar:()=>{},onArchive:()=>{},onClose:()=>{}};
 it('collapses the record sidebar without unmounting it, and focus hides both columns',async()=>{
  const onToggleList=vi.fn();
  await render(<ReadingPanel {...props} listOpen onToggleList={onToggleList}/>);
  const aside=host.querySelector('aside[aria-label="我的记录"]');
  expect(aside.hidden).toBe(false);
  await act(async()=>button('显示或隐藏我的记录').click());
  expect(host.querySelector('aside[aria-label="我的记录"]')).toBe(aside);
  expect(aside.hidden).toBe(true);
  expect(localStorage.getItem('pa.reader.sidebar')).toBe('closed');
  await act(async()=>button('显示或隐藏我的记录').click());
  expect(aside.hidden).toBe(false);
  await act(async()=>button('专注阅读：隐藏两侧').click());
  expect(aside.hidden).toBe(true);
  expect(onToggleList).toHaveBeenLastCalledWith(false);
  await act(async()=>button('显示或隐藏文章列表').click());
  expect(onToggleList).toHaveBeenLastCalledWith(false);
 });
 it('keeps every article action in the top bar, wrapping in a narrow pane',async()=>{
  await render(<ReadingPanel {...props}/>);
  expect(host.querySelector('header').style.flexWrap).toBe('wrap');
  for(const name of ['关闭文章','✓ 标为已读','归档','在浏览器打开原文'])expect(button(name)||host.querySelector(`[aria-label="${name}"]`)).toBeTruthy();
  expect(host.querySelector('header').textContent).toContain('归档');
 });
});

describe('PersonalArticleNotes keywords',()=>{
 it('adds a keyword in one step and saves it, keeping the stored judgment',async()=>{
  const requests=[];
  vi.stubGlobal('fetch',vi.fn((url,options)=>new Promise(resolve=>requests.push({url,options,resolve}))));
  await render(<PersonalArticleNotes savedId="A" accountKey="owner"/>);
  await act(async()=>requests[0].resolve(Response.json({ok:true,saved_id:'A',revision:1,keywords:['旧词'],note:'',judgment:'verify'})));
  expect(host.querySelector('textarea')).toBeTruthy();
  expect(host.querySelector('details').open).toBe(false);
  await act(async()=>button('+ 添加').click());
  const input=host.querySelector('input[aria-label="我的关键词"]');
  await act(async()=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(input,'新词');input.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
  const command=JSON.parse(requests[1].options.body);
  expect(requests[1].options.method).toBe('PUT');
  expect(command).toMatchObject({keywords:['旧词','新词'],judgment:'verify',note:'',expected_revision:1});
 });

 const load=async(keywords,requests)=>{
  vi.stubGlobal('fetch',vi.fn((url,options)=>new Promise(resolve=>requests.push({url,options,resolve}))));
  await render(<PersonalArticleNotes savedId="A" accountKey="owner"/>);
  await act(async()=>requests[0].resolve(Response.json({ok:true,saved_id:'A',revision:1,keywords,note:'',judgment:'unrated'})));
 };
 it('removes a keyword and saves the rest',async()=>{
  const requests=[];await load(['保留','删除'],requests);
  await act(async()=>button('删除关键词 删除').click());
  expect(JSON.parse(requests[1].options.body)).toMatchObject({keywords:['保留'],expected_revision:1});
 });
 it('ignores Enter while an IME composition is being confirmed',async()=>{
  const requests=[];await load([],requests);
  await act(async()=>button('+ 添加').click());
  const input=host.querySelector('input[aria-label="我的关键词"]');
  await act(async()=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(input,'zhong');input.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true})));
  await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true})));
  expect(requests).toHaveLength(1);
  expect(host.querySelector('input[aria-label="我的关键词"]')).toBe(input);
 });
 it('rejects a thirteenth keyword without touching the draft',async()=>{
  const requests=[];await load(Array.from({length:12},(_,i)=>`词${i}`),requests);
  await act(async()=>button('+ 添加').click());
  const input=host.querySelector('input[aria-label="我的关键词"]');
  await act(async()=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(input,'第十三');input.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
  expect(requests).toHaveLength(1);
  expect(host.textContent).toContain('最多 12 个关键词');
  expect(host.textContent).not.toContain('第十三×');
 });
});

describe('ReadingPanel on phones',()=>{
 it('places the record sheet below the playback bar instead of over it',async()=>{
  const tts={progress:0,speed:1,voice:'v',seekTo:()=>{},skipForward:()=>{},cycleSpeed:()=>{},changeVoice:()=>{}};
  await render(<ReadingPanel article={{id:'A',title:'T',read_at:null}} content="Body" ttsState="playing" ttsProps={tts} onToggleRead={()=>{}} onToggleStar={()=>{}} onArchive={()=>{}} onClose={()=>{}} onTtsToggle={()=>{}} onTtsStop={()=>{}} isMobile/>);
  const sheet=host.querySelector('section[aria-label="我的记录"]');
  expect(sheet.style.position).not.toBe('fixed');
  const player=sheet.previousElementSibling;
  expect(player).toBeTruthy();
  expect(player.textContent).not.toBe('');
  expect(sheet.querySelector('button[aria-expanded="false"]').textContent).toContain('我的记录');
 });
});


it('presents a structured DeepSeek digest with all reading layers and preserves historical summaries',async()=>{
 const summary='技术质量不能单独决定商业回报。\n\n### 内容摘要\n\n早期规则系统转向概率学习，后续生成模型降低成本，但授权仍有约束。\n\n### 核心观点\n\n- 规则系统依赖预设知识。\n- 扩散模型改变了生成方式。\n- 授权成本影响商业回报。\n\n### 文章脉络\n\n规则系统 → 概率学习 → 扩散模型 → 商业约束\n\n### 阅读收获\n\n评价生成产品需要同时考虑质量、成本与授权。';
 await render(<VerdictStrip analysis={analysis({artifact:artifact(undefined,{summary})})}/>);
 for(const label of ['内容摘要','核心观点','文章脉络','阅读收获'])expect(Array.from(host.querySelectorAll('h3')).some(h=>h.textContent===label)).toBe(true);
 expect(host.querySelectorAll('[aria-label="AI 阅读梗概"] li')).toHaveLength(3);
 expect(host.textContent).toContain('技术质量不能单独决定商业回报。');
 expect(host.textContent).not.toContain('###');
 await render(<VerdictStrip analysis={analysis({artifact:artifact(undefined,{summary:'历史摘要原样保留。'})})}/>);
 expect(host.textContent).toContain('历史摘要原样保留。');
});
it('keeps malformed digest text readable and never executes generated HTML',async()=>{
 const summary='<img src=x onerror=alert(1)>\n\n### 内容摘要\n\n只有一个章节';
 await render(<VerdictStrip analysis={analysis({artifact:artifact(undefined,{summary})})}/>);
 expect(host.querySelector('img')).toBeNull();
 expect(host.textContent).toContain(summary);
});
