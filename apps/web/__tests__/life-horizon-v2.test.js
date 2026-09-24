import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {validate,readJSON,digest} from '../app/api/lib/life-horizon-v2/protocol.js';
import {createLifeHorizonService} from '../app/api/lib/life-horizon-v2/service.js';
import {createFeedbackClient} from '../lib/life-horizon-feedback-client.js';
const target={kind:'daily',date:'2026-09-24',timezone:'UTC'};
const event={schemaVersion:2,action:'feedback',epoch:1,eventId:randomUUID(),expectedRevision:0,target,choice:'useful'};
it('strict v2 rejects impersonation, mixed targets, numeric strings and invalid dates',()=>{
 expect(validate(event,Date.parse(target.date))).toEqual(event);
 for(const v of [{...event,user_id:randomUUID()},{...event,expectedRevision:'0'},{...event,verdict:'helpful'},{...event,target:{...target,date:'2026-02-30'}},{...event,target:{...target,timezone:'invalid/timezone'}}])expect(()=>validate(v,Date.parse(target.date))).toThrow();
});
it('generation expiry prevents replay after retention removal',()=>{
 expect(()=>validate({schemaVersion:2,action:'generate',epoch:1,generationId:randomUUID(),issuedAt:'2020-01-01T00:00:00Z',date:target.date,timezone:'UTC'})).toThrow('expired_request');
});
it('stream limit is enforced independently of content length',async()=>{
 await expect(readJSON(new Request('https://pa.test',{method:'POST',headers:{'content-type':'application/json','content-length':'1'},body:JSON.stringify({x:'x'.repeat(33000)})}))).rejects.toMatchObject({status:413});
});
it('HMAC is stable for object ordering and key scoped',()=>{
 expect(digest({a:1,b:2},'secret')).toBe(digest({b:2,a:1},'secret'));
 expect(digest({a:1},'secret')).not.toBe(digest({a:1},'other'));
});
it('ledger failure prevents every database write',async()=>{
 const rpc=vi.fn(),ledger={generation:1,latest:vi.fn().mockRejectedValue(Error('offline'))};
 await expect(createLifeHorizonService({rpc,ledger})('owner',event)).rejects.toThrow('offline');expect(rpc).not.toHaveBeenCalled();
});
it('clear does not complete when independent ledger advance fails',async()=>{
 const rpc=vi.fn().mockResolvedValue({ok:true}),ledger={generation:1,latest:async()=>1,advance:async()=>{throw Error('offline');}};
 await expect(createLifeHorizonService({rpc,ledger})('owner',{action:'clear',epoch:1,eventId:randomUUID()})).rejects.toThrow('offline');
 expect(rpc.mock.calls.at(-1)[1]).toBe('clear_begin');
});
it('lost response retry keeps same event id and revision; echo success is not durable',async()=>{
 const writes=[];let first=true;
 const f=async(url,options)=>{const b=JSON.parse(options.body);
  if(b.action==='state')return Response.json({available:true,ownerScope:'owner',epoch:1});
  if(b.action==='read')return Response.json({targetRevision:0});
  writes.push(b);if(first){first=false;throw Error('response lost');}return Response.json({status:'persisted',eventId:b.eventId,targetRevision:1});};
 const c=createFeedbackClient(f);await c.state();await expect(c.submit(target,'useful')).rejects.toThrow();
 await expect(c.submit(target,'not_useful')).rejects.toThrow('retry_pending');
 expect((await c.submit(target,'useful')).status).toBe('persisted');expect(writes[0]).toEqual(writes[1]);
 const echo=createFeedbackClient(async(_,o)=>Response.json(JSON.parse(o.body).action==='state'?{available:true,epoch:1,ownerScope:'x'}:{ok:true,targetRevision:0}));
 await echo.state();await expect(echo.submit(target,'useful')).rejects.toThrow('feedback_unavailable');
});
it('changed owner clears old retries and sends current owner scope',async()=>{
 let owner='a';const writes=[];
 const c=createFeedbackClient(async(_,o)=>{const b=JSON.parse(o.body);if(b.action==='state')return Response.json({available:true,ownerScope:owner,epoch:1});if(b.action==='read')return Response.json({targetRevision:0});writes.push([b,o.headers]);throw Error('offline');});
 await c.state();await c.submit(target,'useful').catch(()=>{});owner='b';await c.state();await c.submit(target,'not_useful').catch(()=>{});
 expect(writes[0][0].eventId).not.toBe(writes[1][0].eventId);expect(writes[1][1]['X-LH-Owner']).toBe('b');
});
it('an account change while reading prior revision cannot dispatch the old action as the new owner',async()=>{
 let owner='a',release;const writes=[];
 const c=createFeedbackClient(async(_,o)=>{const b=JSON.parse(o.body);if(b.action==='state')return Response.json({available:true,ownerScope:owner,epoch:1});if(b.action==='read'){await new Promise(r=>release=r);return Response.json({targetRevision:0});}writes.push(b);return Response.json({status:'persisted'});});
 await c.state();const old=c.submit(target,'useful');owner='b';await c.state();release();
 await expect(old).rejects.toThrow('owner_changed');expect(writes).toEqual([]);
});
it('concurrent same-target submissions share one read and one event',async()=>{
 const writes=[];
 const c=createFeedbackClient(async(_,o)=>{const b=JSON.parse(o.body);if(b.action==='state')return Response.json({available:true,ownerScope:'a',epoch:1});if(b.action==='read')return Response.json({targetRevision:0});writes.push(b);return Response.json({status:'persisted'});});
 await c.state();await Promise.all([c.submit(target,'useful'),c.submit(target,'useful')]);expect(writes).toHaveLength(1);
});
