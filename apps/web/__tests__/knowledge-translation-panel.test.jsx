// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../components/knowledge/WorkspaceAssign',()=>({default:()=>null}));
import ReadingPanel from '../components/knowledge/ReadingPanel.jsx';
let root,host;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const render=async(content,extra={})=>act(async()=>root.render(<ReadingPanel article={{id:'A',title:'Title',url:'https://example.com/article',read_at:'read'}} content={content} ttsState="idle" onToggleRead={()=>{}} {...extra}/>));
it('escapes foreign HTML, blocks script URLs and defers images for both reading versions',async()=>{
  for(const contentVersion of ['original','translation']) {
    await render('<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>\n\n[bad](javascript:alert%281%29)\n\n![remote](https://example.com/image.png)',{contentVersion});
    expect(host.querySelector('script,img,[onerror]')).toBeNull();expect(host.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(host.textContent).toContain('显示图片：remote');
  }
});
it('preserves Markdown, code, tables and original switch; names mobile translation action',async()=>{
  const switchVersion=vi.fn();
  await render('**Strong**\n\n```js\nconst x = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |',{isMobile:true,translation:{revision_id:'r'},onContentVersion:switchVersion});
  expect(host.querySelector('strong').textContent).toBe('Strong');expect(host.querySelector('pre code').textContent).toContain('const x');expect(host.querySelector('table')).not.toBeNull();
  expect(host.querySelector('button[aria-label="翻译为双语版本"]')).not.toBeNull();
  await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='原文').click());expect(switchVersion).toHaveBeenCalledWith('original');
});
it('maps vault images safely and renders unavailable hint',async()=>{
  await render('![local](_attachments/article/image.png)',{translationStatus:'stale'});
  expect([...host.querySelectorAll('[role="status"]')].some(node=>node.textContent.includes('译文暂不可用，请重新加载'))).toBe(true);
  await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='显示图片：local').click());
  expect(host.querySelector('img').getAttribute('src')).toBe('/api/vault-image?path=_attachments%2Farticle%2Fimage.png');
  await render('![unsafe](_attachments/../secret.png)');expect(host.querySelector('img')).toBeNull();
});
