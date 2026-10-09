// @vitest-environment jsdom
// Reader list: each article shows its overall score and reading verdict from the cloud analysis.
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import ListItem from '../components/knowledge/ListItem.jsx';
let host,root;
const render=article=>act(async()=>root.render(<ListItem article={{id:'a',title:'T',created_at:'2026-09-27T00:00:00Z',...article}} active={false} onClick={()=>{}} onToggleRead={()=>{}} onToggleStar={()=>{}}/>));
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
it('shows the overall score and verdict of a published analysis',async()=>{
 await render({machine:{state:'published',score:75,verdict:'read',label:'值得精读'}});
 const badge=host.querySelector('[data-verdict]');
 expect(badge.getAttribute('data-verdict')).toBe('read');
 expect(badge.textContent).toContain('75');
 expect(badge.textContent).toContain('值得精读');
 expect(badge.getAttribute('aria-label')).toBe('总分 75，值得精读');
});
it('shows analysis in progress without a score, and nothing without an analysis',async()=>{
 await render({machine:{state:'pending',score:null,verdict:'pending',label:'分析中'}});
 expect(host.querySelector('[data-verdict="pending"]').textContent).toContain('分析中');
 expect(host.querySelector('[data-verdict="pending"]').textContent).not.toMatch(/\d/);
 await render({});
 expect(host.querySelector('[data-verdict]')).toBeNull();
});
it('search results show which fields matched and a snippet (knowledge loop item 5)',async()=>{
 await render({search:{fields:['analysis','body'],snippet:'……讨论了大模型推理的成本结构……'}});
 const match=host.querySelector('[data-search-match]');
 expect(match.textContent).toContain('命中：Brain 分析、正文');
 expect(match.textContent).toContain('讨论了大模型推理的成本结构');
 await render({search:{fields:['title'],snippet:null}});
 expect(host.querySelector('[data-search-match]').textContent).toBe('命中：标题');
 await render({});
 expect(host.querySelector('[data-search-match]')).toBeNull();
});
it('VerdictBadge is exported for the daily plan',async()=>{
 const {VerdictBadge}=await import('../components/knowledge/ListItem.jsx');
 await act(async()=>root.render(<VerdictBadge machine={{state:'published',score:60,verdict:'skim',label:'可略读'}}/>));
 expect(host.querySelector('[data-verdict="skim"]').textContent).toContain('可略读');
});
