// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import BrainReadingToday from '../components/knowledge/BrainReadingToday.jsx';
let host,root,fetcher,state;
const snapshot=()=>({ok:true,policy_enabled:true,daily_loop_enabled:true,runtime_generation:1,state:{profile:{epoch:1,revision:0,questions:[],topics:[],blocked_sources:[]},values:{},presentation:{completed_hashes:[],revision:0}}});
beforeEach(()=>{
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
 host=document.createElement('div');document.body.append(host);root=createRoot(host);state=snapshot();
 fetcher=vi.fn(async(_url,options)=>{
  const {action}=JSON.parse(options.body);
  if(action==='state')return Response.json(state);
  if(action==='daily')return Response.json({ok:true,run:{status:'ready'}});
  if(action==='actions')return Response.json({ok:true,actions:[],unavailable_count:0});
  if(action==='loop_state')return Response.json({ok:true,run:{status:'ready',day:'2026-10-04'},actions:[{id:'execution',title:'Synthetic action',result:'Synthetic result',task_status:'done',revision:1}]});
  if(action==='plan')return Response.json({ok:true,plan:{epoch:1,plan_id:'plan',selected:[{canonical_id:'article',saved_id:'saved',body_hash:'hash',title:'Synthetic article',minutes:5,p:'U',c:'U'}]}});
  throw new Error('Unexpected action '+action);
 });vi.stubGlobal('fetch',fetcher);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('hides a previous recommendation and execution when another device pauses policy',async()=>{
 await act(async()=>root.render(<BrainReadingToday/>));
 expect(host.textContent).toContain('Synthetic article');expect(host.textContent).toContain('Synthetic result');
 state={...state,policy_enabled:false};fetcher.mockClear();
 await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
 expect(host.textContent).not.toContain('Synthetic article');expect(host.textContent).not.toContain('Synthetic result');
 expect(host.textContent).toContain('推荐已暂停');
 expect(fetcher.mock.calls.map(([,o])=>JSON.parse(o.body).action)).toEqual(['state']);
});
it('does not repaint an in-flight plan after remote pause is observed',async()=>{
 const normal=fetcher.getMockImplementation();let finishPlan;
 fetcher.mockImplementation((url,options)=>JSON.parse(options.body).action==='plan'?new Promise(resolve=>{finishPlan=resolve;}):normal(url,options));
 await act(async()=>root.render(<BrainReadingToday/>));
 expect(finishPlan).toBeTypeOf('function');
 state={...state,policy_enabled:false};
 await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
 await act(async()=>finishPlan(Response.json({ok:true,plan:{epoch:1,selected:[{canonical_id:'late',body_hash:'late',title:'Late stale article',minutes:5}]}})));
 expect(host.textContent).not.toContain('Late stale article');
 expect(host.querySelector('[aria-label="每日准备与行动结果"]')).toBeNull();
 expect(host.textContent).toContain('推荐已暂停');
});
it('ignores a late visibility result after a newer local emergency pause',async()=>{
 await act(async()=>root.render(<BrainReadingToday/>));
 let finishState;
 fetcher.mockImplementation((url)=>url==='/api/brain-policy-pause'?Promise.resolve(Response.json({ok:true})):new Promise(resolve=>{finishState=resolve;}));
 await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='紧急暂停推荐').click());
 // A response begun before the pause must not replace the newer snapshot.
 await act(async()=>finishState(Response.json({...snapshot(),runtime_generation:2})));
 expect(host.querySelector('[aria-label="每日准备与行动结果"]')).toBeNull();
 expect(host.textContent).not.toContain('Synthetic article');
 expect(host.textContent).toContain('推荐已暂停');
});
it('reconciles remote resume and reloads the authorized plan',async()=>{
 await act(async()=>root.render(<BrainReadingToday/>));state={...state,policy_enabled:false};
 await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
 state={...state,policy_enabled:true};
 await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
 expect(host.textContent).toContain('Synthetic article');expect(host.textContent).toContain('Synthetic result');
});
it('recovers on fresh state after a failed local pause without assuming pause succeeded',async()=>{
 await act(async()=>root.render(<BrainReadingToday/>));const normal=fetcher.getMockImplementation();
 fetcher.mockImplementation((url,o)=>url==='/api/brain-policy-pause'?Promise.resolve(Response.json({ok:false},{status:503})):normal(url,o));
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='紧急暂停推荐').click());
 // Reconciliation happens without changing tab visibility.

 expect(host.textContent).toContain('Synthetic article');
});
it('hides stale profile data when a late clearing response follows local pause',async()=>{
 state.state.profile.questions=[{id:'q',text:'Synthetic private question',keywords:[],expires_at:'2026-12-01T00:00:00Z'}];
 await act(async()=>root.render(<BrainReadingToday/>));let finishState;
 fetcher.mockImplementation(url=>url==='/api/brain-policy-pause'?Promise.resolve(Response.json({ok:true})):new Promise(resolve=>{finishState=resolve;}));
 await act(async()=>document.dispatchEvent(new Event('visibilitychange')));
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='紧急暂停推荐').click());
 await act(async()=>finishState(Response.json({...state,clearing:{epoch:2},state:null})));
 expect(host.textContent).not.toContain('Synthetic private question');
 expect(host.querySelector('[aria-label="每日准备与行动结果"]')).toBeNull();
});
it('keeps an interrupted feedback request retryable with the same event identity',async()=>{
 await act(async()=>root.render(<BrainReadingToday/>));const normal=fetcher.getMockImplementation();let finishEvent;const events=[];
 fetcher.mockImplementation((url,o)=>{
  if(url==='/api/brain-policy-pause'){state={...state,policy_enabled:false};return Promise.resolve(Response.json({ok:true}));}
  const body=JSON.parse(o.body);
  if(body.action==='event'){events.push(body);if(events.length===1)return new Promise(resolve=>{finishEvent=resolve;});return Promise.resolve(Response.json({ok:false,code:'POLICY_DISABLED'},{status:409}));}
  return normal(url,o);
 });
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='有帮助').click());
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='紧急暂停推荐').click());
 await act(async()=>finishEvent(Response.json({ok:false,code:'READING_UNAVAILABLE'},{status:503})));
 const retry=[...host.querySelectorAll('button')].find(b=>b.textContent==='重试未确认的操作');expect(retry).toBeDefined();
 await act(async()=>retry.click());expect(events).toHaveLength(2);expect(events[1]).toEqual(events[0]);
});
it('broadcasts a confirmed clear even when local pause advanced the UI fence',async()=>{
 const messages=[];vi.stubGlobal('BroadcastChannel',class{postMessage(v){messages.push(v);}close(){}});
 await act(async()=>root.render(<BrainReadingToday/>));const normal=fetcher.getMockImplementation();let finishClear;
 fetcher.mockImplementation((url,o)=>{
  if(url==='/api/brain-policy-pause')return Promise.resolve(Response.json({ok:true}));
  if(JSON.parse(o.body).action==='clear')return new Promise(resolve=>{finishClear=resolve;});
  return normal(url,o);
 });
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='清除画像与推荐记录').click());
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='确认清除').click());
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='紧急暂停推荐').click());
 await act(async()=>finishClear(Response.json({ok:true})));
 expect(messages).toContainEqual({kind:'cleared'});expect(host.textContent).not.toContain('重试未确认的操作');
 expect(host.textContent).not.toContain('Synthetic article');
});
