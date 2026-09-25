// @vitest-environment jsdom
import React, {act, StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {useReaderSelection} from '../components/knowledge/useReaderSelection.js';
const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
let state,root,host;
function Fixture(){state=useReaderSelection();return <output>{state.selectedId}</output>;}
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
it('strict-mode hydration retains a normalized link and existing browser history state',async()=>{
 history.replaceState({privateRouterState:'preserve'},'',`/knowledge?keep=1&open=${A.toUpperCase()}#anchor`);
 await act(async()=>root.render(<StrictMode><Fixture/></StrictMode>));
 expect(state.selectedId).toBe(A);expect(new URL(location.href).searchParams.get('open')).toBe(A);
 expect(history.state).toEqual({privateRouterState:'preserve'});expect(location.hash).toBe('#anchor');
 await act(async()=>state.setSelectedId(null));expect(state.selectedId).toBeNull();expect(location.search).toBe('?keep=1');
});
it('a late mutation for another selection cannot overwrite current article state',async()=>{
 history.replaceState(null,'',`/knowledge?open=${A}`);await act(async()=>root.render(<Fixture/>));
 await act(async()=>state.patchSelected(A,{read_at:'today'}));expect(state.selectedPatch.read_at).toBe('today');
 await act(async()=>state.setSelectedId(B));expect(state.selectedPatch).toEqual({});
 await act(async()=>state.patchSelected(A,{starred_at:'yesterday'}));expect(state.selectedPatch).toEqual({});
});
it('does not pass malformed URL ids to the content reader',async()=>{
 history.replaceState(null,'','/knowledge?open=wrong&keep=1');await act(async()=>root.render(<Fixture/>));
 expect(state.selectedId).toBeNull();expect(location.search).toBe('?keep=1');
});
