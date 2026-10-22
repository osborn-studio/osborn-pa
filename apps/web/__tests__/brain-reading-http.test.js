import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createHandler} from '../app/api/lib/brain-reading/http.js';
import {deletionLedger} from '../app/api/lib/brain-reading/ledger.js';
const owner=randomUUID(),state=vi.fn(async()=>({ok:true}));
// Admission is per user: the owner holds the brain_reading grant (P0-a bootstrap), nobody else does unless a test says so.
const granted=new Set([owner]);
const hasFeature=async(user,feature)=>granted.has(user);
const handler=(opts={})=>createHandler({env:()=>({BRAIN_READING_ENABLED:'owner',OWNER_USER_ID:owner}),authenticate:async()=>({userId:owner,source:'session'}),service:()=>({state}),hasFeature,...opts});
const req=(body,headers={})=>new Request('https://pa.test/api/brain-reading',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
it('unenrolled dark launch returns honest setup status without touching the ledger; clear still reaches protection',async()=>{
 const service=vi.fn(()=>{throw Object.assign(new Error(),{code:'LEDGER_NOT_VERIFIED',status:503});});
 const h=handler({env:()=>({OWNER_USER_ID:owner}),service});
 expect(await (await h(req({action:'state'}))).json()).toMatchObject({ok:true,state:null,availability:'not_enabled'});expect(service).not.toHaveBeenCalled();
 const enrolled=handler({env:()=>({OWNER_USER_ID:owner,BRAIN_READING_LEDGER_URL:'https://ledger.test'}),service});
 expect((await enrolled(req({action:'state'}))).status).toBe(503);expect(service).toHaveBeenCalled();
});
it('disabled, cross-site, public tokens, other users, forged fields fail before service',async()=>{
 state.mockClear();
 expect((await handler({env:()=>({OWNER_USER_ID:owner})})(req({action:'plan'}))).status).toBe(503);
 expect((await handler()(req({action:'state'},{origin:'https://evil.test'}))).status).toBe(403);
 expect((await handler({authenticate:async()=>({userId:owner,source:'integration_token'})})(req({action:'state'}))).status).toBe(403);
 expect((await handler({authenticate:async()=>({userId:randomUUID(),source:'session'})})(req({action:'state'}))).status).toBe(403);
 expect((await handler()(req({action:'state',user_id:owner}))).status).toBe(422);
 expect(state).not.toHaveBeenCalled();expect((await handler()(req({action:'state'}))).status).toBe(200);
});
it('admission is per user: allowlist/grant holders reach their own service; grant holders switched off reach only state and clear; others are FEATURE_UNAVAILABLE',async()=>{
 const second=randomUUID(),third=randomUUID(),seen=[];
 const service=()=>new Proxy({},{get:(_,action)=>async(user,input)=>{seen.push([action,user]);return {ok:true};}});
 const as=(user,env)=>handler({env:()=>({OWNER_USER_ID:owner,...env}),authenticate:async()=>({userId:user,source:'session'}),service});
 granted.add(second);
 // allowlist mode: the second user's reading is on for them and the service sees THEIR id, never the owner's.
 expect((await as(second,{BRAIN_READING_ENABLED:'allowlist'})(req({action:'state'}))).status).toBe(200);
 expect(seen).toEqual([['state',second]]);
 // owner mode: the second user holds the grant but is switched off: state and clear are reachable, plan is not.
 expect((await as(second,{BRAIN_READING_ENABLED:'owner'})(req({action:'state'}))).status).toBe(200);
 expect((await (await as(second,{BRAIN_READING_ENABLED:'owner'})(req({action:'plan',epoch:1,runtime_generation:1,request_id:randomUUID(),budget_minutes:60,include_completed:false,refresh:false}))).json())).toEqual({ok:false,code:'READING_DISABLED'});
 // no grant, no flag: FEATURE_UNAVAILABLE, the service is never reached.
 const before=seen.length;
 for(const env of [{BRAIN_READING_ENABLED:'owner'},{BRAIN_READING_ENABLED:'allowlist'},{}]){const r=await as(third,env)(req({action:'state'}));expect([r.status,(await r.json()).code]).toEqual([403,'FEATURE_UNAVAILABLE']);}
 expect(seen.length).toBe(before);
 granted.delete(second);
});
it('bounded input and generic failures never expose backend messages',async()=>{
 expect((await handler()(req({action:'state',pad:'x'.repeat(20000)}))).status).toBe(413);
 const r=await handler({service:()=>{throw new Error('private secret postgres');}})(req({action:'state'}));expect(await r.json()).toEqual({ok:false,code:'READING_UNAVAILABLE'});
});
it('independent ledger requires verification, retention, generation and durable identity receipt',async()=>{
 expect(()=>deletionLedger({})).toThrow('LEDGER_NOT_VERIFIED');
 const env={BRAIN_READING_LEDGER_URL:'https://ledger.test/v1',BRAIN_READING_LEDGER_TOKEN:'test-only',BRAIN_READING_LEDGER_INDEX_KEY:'s'.repeat(32),BRAIN_READING_LEDGER_VERIFIED:'on',BRAIN_READING_BACKUP_WINDOW_DAYS:'30',BRAIN_READING_RUNTIME_GENERATION:'1',BRAIN_READING_LEDGER_NAMESPACE:'00000000-0000-4000-8000-000000000001'};
 const fetch=vi.fn(async(url,options)=>{const b=JSON.parse(options.body);return Response.json({protocol:b.protocol,namespace_id:b.namespace_id,subject:b.subject,epoch:b.epoch||1,operation_id:b.operation_id,durable:true,retention_days:30,receipt:'synthetic',runtime_generation:1});});
 const l=deletionLedger(env,fetch);expect(await l.latest(owner)).toBe(1);expect(await l.advance(owner,2,randomUUID())).toBe(2);
 expect(fetch.mock.calls[0][1].body).not.toContain(owner);
 for(const override of [{namespace_id:randomUUID()},{runtime_generation:2},{retention_days:'30'},{durable:false},{epoch:3}]){
  const bad=async(url,options)=>{const r=await fetch(url,options);return Response.json({...await r.json(),...override});};
  await expect(deletionLedger(env,bad).advance(owner,2,randomUUID())).rejects.toThrow('LEDGER_UNAVAILABLE');
 }
 expect(()=>deletionLedger({...env,BRAIN_READING_LEDGER_NAMESPACE:undefined})).toThrow('LEDGER_NOT_VERIFIED');
 expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({runtime_generation:1,namespace_id:env.BRAIN_READING_LEDGER_NAMESPACE});
 await expect(deletionLedger(env,async()=>Response.json({})).latest(owner)).rejects.toThrow('LEDGER_UNAVAILABLE');
 await expect(deletionLedger(env,async()=>{throw new Error('secret');}).latest(owner)).rejects.toThrow('LEDGER_UNAVAILABLE');
});
it('ledger client refuses a foreign subject, a mismatched advance echo, a closed restore gate, oversize bodies and a shared namespace',async()=>{
 const env={BRAIN_READING_LEDGER_URL:'https://ledger.test/v1',BRAIN_READING_LEDGER_TOKEN:'test-only',BRAIN_READING_LEDGER_INDEX_KEY:'s'.repeat(32),BRAIN_READING_LEDGER_VERIFIED:'on',BRAIN_READING_BACKUP_WINDOW_DAYS:'30',BRAIN_READING_RUNTIME_GENERATION:'1',BRAIN_READING_LEDGER_NAMESPACE:'00000000-0000-4000-8000-000000000001'};
 const ok=b=>({protocol:b.protocol,namespace_id:b.namespace_id,subject:b.subject,epoch:b.epoch||1,operation_id:b.operation_id,durable:true,retention_days:30,receipt:'synthetic',runtime_generation:1});
 const respond=mutate=>vi.fn(async(url,options)=>{const b=JSON.parse(options.body);return mutate(ok(b),b);});
 const options=[];const good=vi.fn(async(url,init)=>{options.push(init);return Response.json(ok(JSON.parse(init.body)));});
 await deletionLedger(env,good).latest(owner);
 expect(options[0]).toMatchObject({method:'POST',redirect:'error',cache:'no-store'});expect(options[0].signal).toBeInstanceOf(AbortSignal);
 // Another subject's epoch must never be applied to this user, even from a well-formed reply.
 await expect(deletionLedger(env,respond(r=>Response.json({...r,subject:'0'.repeat(64)}))).latest(owner)).rejects.toThrow('LEDGER_UNAVAILABLE');
 // An advance receipt for a different operation is not proof that this operation persisted.
 await expect(deletionLedger(env,respond(r=>Response.json({...r,operation_id:randomUUID()}))).advance(owner,2,randomUUID())).rejects.toThrow('LEDGER_UNAVAILABLE');
 // Old instance rejection: the ledger's 409 gate never becomes a usable epoch.
 await expect(deletionLedger(env,respond(()=>Response.json({error:'RESTORE_GATE_CLOSED'},{status:409}))).latest(owner)).rejects.toThrow('LEDGER_UNAVAILABLE');
 // A well-formed body behind a non-2xx status is still not a usable epoch.
 await expect(deletionLedger(env,respond(r=>Response.json(r,{status:409}))).latest(owner)).rejects.toThrow('LEDGER_UNAVAILABLE');
 await expect(deletionLedger(env,respond(r=>Response.json({...r,padding:'x'.repeat(5000)}))).latest(owner)).rejects.toThrow('LEDGER_UNAVAILABLE');
 await expect(deletionLedger(env,respond(r=>Response.json({...r,retention_days:29}))).latest(owner)).rejects.toThrow('LEDGER_UNAVAILABLE');
 expect(()=>deletionLedger({...env,LH_LEDGER_NAMESPACE:env.BRAIN_READING_LEDGER_NAMESPACE.toUpperCase()})).toThrow('LEDGER_NAMESPACE_CONFLICT');
 expect(()=>deletionLedger({...env,LH_LEDGER_INDEX_KEY:env.BRAIN_READING_LEDGER_INDEX_KEY})).toThrow('LEDGER_NAMESPACE_CONFLICT');
 expect(()=>deletionLedger({...env,BRAIN_READING_LEDGER_URL:'http://ledger.test/v1'})).toThrow('LEDGER_NOT_VERIFIED');
 expect(()=>deletionLedger({...env,BRAIN_READING_RUNTIME_GENERATION:'0'})).toThrow('RESTORE_GATE_CLOSED');
});
it('exposure has its own strict schema and passes only owner-bound validated values',async()=>{
 const exposure=vi.fn(async()=>({ok:true}));const h=handler({service:()=>({exposure})});
 const input={action:'exposure',epoch:1,runtime_generation:1,plan_id:randomUUID(),body_hash:'a'.repeat(64)};
 expect((await h(req(input))).status).toBe(200);
 expect(exposure.mock.calls[0]).toEqual([owner,{epoch:1,runtime_generation:1,plan_id:input.plan_id,body_hash:input.body_hash}]);
 for(const change of [{epoch:'1'},{body_hash:'bad'},{plan_id:null},{user_id:randomUUID()}])expect((await h(req({...input,...change}))).status).toBe(422);
 expect(exposure).toHaveBeenCalledTimes(1);
});
it('plan responses show each selected article\'s Brain verdict (display only, knowledge loop item 5)',async()=>{
 const planned={ok:true,plan:{plan_id:randomUUID(),selected:[{saved_id:'s1',canonical_id:'c1',minutes:5},{saved_id:'s2',canonical_id:'c2',minutes:7}]}};
 const plan=vi.fn(async()=>structuredClone(planned));
 const body={action:'plan',epoch:1,runtime_generation:1,request_id:randomUUID(),budget_minutes:60,include_completed:false,refresh:false};
 const machineBadges=vi.fn(async(user,items)=>items.map(x=>x.saved_id==='s1'?{...x,machine:{state:'published',score:80,verdict:'read',label:'值得精读'}}:x));
 const out=await (await handler({service:()=>({plan}),machineBadges})(req(body))).json();
 expect(machineBadges).toHaveBeenCalledWith(owner,planned.plan.selected);
 expect(out.plan.selected[0].machine).toEqual({state:'published',score:80,verdict:'read',label:'值得精读'});
 expect(out.plan.selected[1].machine).toBeUndefined();
 expect(out.plan.plan_id).toBe(planned.plan.plan_id);
 // A failed badge read never fails or changes the plan.
 const broken=await (await handler({service:()=>({plan}),machineBadges:async()=>{throw new Error('down');}})(req(body))).json();
 expect(broken).toEqual(planned);
});
it('an authenticated non-owner gets FEATURE_UNAVAILABLE, not a login prompt; no session is a real 401',async()=>{
 state.mockClear();
 for(const env of [{BRAIN_READING_ENABLED:'owner',OWNER_USER_ID:owner},{OWNER_USER_ID:owner},{BRAIN_READING_ENABLED:'allowlist',OWNER_USER_ID:owner}]){
  const r=await handler({env:()=>env,authenticate:async()=>({userId:randomUUID(),source:'session'})})(req({action:'state'}));
  expect(r.status).toBe(403);expect(await r.json()).toEqual({ok:false,code:'FEATURE_UNAVAILABLE'});
 }
 const anon=await handler({authenticate:async()=>({userId:null,source:null,error:{code:'UNAUTHENTICATED',statusCode:401}})})(req({action:'state'}));
 expect(anon.status).toBe(401);expect(await anon.json()).toEqual({ok:false,code:'SESSION_REQUIRED'});
 const token=await handler({authenticate:async()=>({userId:owner,source:'integration_token'})})(req({action:'state'}));
 expect(token.status).toBe(403);expect(await token.json()).toEqual({ok:false,code:'SESSION_REQUIRED'});
 expect(state).not.toHaveBeenCalled();
 expect((await handler()(req({action:'state'}))).status).toBe(200);
});
