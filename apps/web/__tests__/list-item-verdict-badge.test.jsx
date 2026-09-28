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
