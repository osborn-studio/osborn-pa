import {readFileSync} from 'node:fs';
import {REGISTRY,MANIFEST_HASH} from '../app/api/lib/brain-reading/policy.js';
import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createControlHandler,validateControlInput,preflight} from '../app/api/lib/brain-reading/control.js';
const token='synthetic-control-bearer-32-characters-long';
const [A,B,C]=[randomUUID(),randomUUID(),randomUUID()],principalId=randomUUID();
const config={OWNER_USER_ID:A,BRAIN_POLICY_CONTROL_ENABLED:'allowlist',BRAIN_POLICY_CONTROL_ENABLED_ALLOWLIST:`${A},${B}`};
// The bearer is a registered service principal: kind scheduler, tenant_scope {A,B}; the database decides the rest.
const principal=async(t,kind='scheduler')=>t===token?{ok:true,id:principalId,kind,tenantScope:{users:[A,B]}}:{ok:false,code:'NOT_FOUND'};
const req=(value,headers={})=>new Request('https://pa.test/api/brain-policy-control',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`,...headers},body:JSON.stringify({user_id:A,...value})});
it('the control bearer is a scheduler principal: target from the body inside its scope, principal id as the actor; cookies/origin/other tokens/other kinds refused',async()=>{
 const seen=[];const h=createControlHandler({env:()=>config,principal,service:()=>async(u,v,kind,actor)=>{seen.push([u,v.action,kind,actor]);return {ok:true};}});
 expect((await h(req({action:'status'}))).status).toBe(200);
 expect((await h(req({action:'status',user_id:B}))).status).toBe(200);
 expect(seen).toEqual([[A,'status','control_bearer',principalId],[B,'status','control_bearer',principalId]]);
 for(const headers of [{cookie:'session=x'},{origin:'https://pa.test'},{authorization:'Bearer wrong-token-long-enough-but-wrong'}])expect((await h(req({action:'status'},headers))).status).toBe(403);
 expect((await createControlHandler({env:()=>config,principal:t=>principal(t,'brain_worker'),service:()=>async()=>({ok:true})})(req({action:'status'}))).status).toBe(403);
 expect(seen).toHaveLength(2);
});
it('a target outside the principal scope, a missing/forged user_id and a user switched off are refused before the service',async()=>{
 let calls=0;const h=createControlHandler({env:()=>config,principal,service:()=>async()=>{calls++;return {ok:true};},pause:async()=>{calls++;return {ok:true};}});
 const outside=await h(req({action:'status',user_id:C}));expect([outside.status,(await outside.json()).code]).toEqual([403,'FORBIDDEN']);
 const forged=new Request('https://pa.test/api/brain-policy-control',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({action:'status'})});
 expect((await h(forged)).status).toBe(422);
 expect((await h(req({action:'pause',request_id:randomUUID(),reason:'owner_emergency',user_id:C}))).status).toBe(403);
 // In scope but BRAIN_POLICY_CONTROL_ENABLED is off for that user: 503 CONTROL_DISABLED.
 const off=createControlHandler({env:()=>({...config,BRAIN_POLICY_CONTROL_ENABLED_ALLOWLIST:`${A}`}),principal,service:()=>async()=>{calls++;return {ok:true};}});
 const disabled=await off(req({action:'status',user_id:B}));expect([disabled.status,(await disabled.json()).code]).toEqual([503,'CONTROL_DISABLED']);
 expect((await createControlHandler({env:()=>({...config,BRAIN_POLICY_CONTROL_ENABLED:undefined}),principal,service:()=>async()=>({ok:true})})(req({action:'status'}))).status).toBe(503);
 expect(calls).toBe(0);
});
it('a database FORBIDDEN stays a 403 and nothing is leaked; pause survives ledger/service outage and carries the principal as actor',async()=>{
 const denied=createControlHandler({env:()=>config,principal,service:()=>async()=>{throw Object.assign(new Error('FORBIDDEN'),{code:'FORBIDDEN',status:403});}});
 const r=await denied(req({action:'learning_evaluate',request_id:randomUUID(),generation:1,runtime_generation:1}));expect([r.status,(await r.json()).code]).toEqual([403,'FORBIDDEN']);
 const pauses=[];
 const h=createControlHandler({env:()=>config,principal,service:()=>{throw new Error('secret');},pause:async(u,v,actor)=>{pauses.push([u,v.actor_kind,actor]);return {ok:true};}});
 expect((await h(req({action:'pause',request_id:randomUUID(),reason:'owner_emergency',user_id:B}))).status).toBe(200);
 expect(pauses).toEqual([[B,'control_bearer',principalId]]);
 expect(await (await h(req({action:'status'}))).text()).not.toContain('secret');
});
it('rejects unknown keys, fake generations, a missing user_id and invalid policy shapes',()=>{
 const u={user_id:A};
 for(const value of [{action:'status',owner:'x',...u},{action:'shadow',request_id:randomUUID(),epoch:1,generation:0,runtime_generation:1,budget_minutes:90,...u},{action:'pause',request_id:randomUUID(),reason:'owner_reviewed',...u},{action:'status'},{action:'status',user_id:'not-a-uuid'}])expect(()=>validateControlInput(value)).toThrow();
 expect(()=>validateControlInput({action:'status',...u})).not.toThrow();
});
it('both isolated artifacts pass compatibility preflight',async()=>{expect(await preflight()).toBe(true);});

it('migration pins match packaged registry',()=>{const text=readFileSync(new URL('../../../supabase/migrations/20260924080000_brain_policy_control.sql',import.meta.url),'utf8');for(const hash of [MANIFEST_HASH,...REGISTRY.map(x=>x.artifact)])expect(text).toContain(hash);});

it('learning evaluation verifies runtime and both artifacts before a trusted RPC',async()=>{
 const {createPolicyControl}=await import('../app/api/lib/brain-reading/control.js');
 const calls=[],policies=[];
 const make=policy=>createPolicyControl({reading:async()=>({ok:true}),control:async()=>({ok:true}),ledger:{latest:async()=>1,generation:1},learning:async(u,a,v)=>{calls.push({u,a,v});return {ok:true};},policy});
 const service=make(async(_,{artifact})=>{policies.push(artifact);return {manifest:{schema_version:1}};});
 await expect(service('owner',{action:'learning_evaluate',runtime_generation:2})).rejects.toThrow();expect(calls).toHaveLength(0);
 await service('owner',{action:'learning_evaluate',runtime_generation:1,bundled_artifacts:['forged'],manifest_hash:'forged'});
 expect(policies).toEqual(REGISTRY.map(p=>p.artifact));expect(calls[0].v.bundled_artifacts).toEqual(REGISTRY.map(p=>p.artifact));expect(calls[0].v.manifest_hash).toBe(MANIFEST_HASH);
 const broken=make(async(_,{artifact})=>({manifest:{schema_version:artifact}}));
 await expect(broken('owner',{action:'learning_evaluate',runtime_generation:1})).rejects.toThrow();expect(calls).toHaveLength(1);
});

it('status shows the learner recommendation only for a bundled target and never depends on it',async()=>{
 const {createPolicyControl}=await import('../app/api/lib/brain-reading/control.js');
 const [baseline,candidate]=REGISTRY.map(p=>p.artifact);
 const make=learning=>createPolicyControl({reading:async()=>({ok:true}),control:async()=>({ok:true,manifest_hash:MANIFEST_HASH,active:baseline}),ledger:{latest:async()=>1,generation:1},learning});
 const rec={decision:'promote',from:baseline,target:candidate,request_id:randomUUID(),created_at:'2026-10-08T00:00:00Z'};
 const seen=[];
 const ok=await make(async(u,a,v)=>{seen.push([a,v]);return {ok:true,learning_enabled:false,learning_recommendation:rec};})('owner',{action:'status'});
 expect(seen).toEqual([['status',{runtime_generation:1}]]);
 expect(ok.learning_recommendation).toEqual(rec);
 expect((await make(async()=>({ok:true,learning_recommendation:{...rec,target:'f'.repeat(64)}}))('owner',{action:'status'})).learning_recommendation).toBeNull();
 const down=await make(async()=>{throw new Error('unavailable');})('owner',{action:'status'});
 expect(down.ok).toBe(true);expect(down.learning_recommendation).toBeNull();
});

it('the learner migration never writes the policy artifact',()=>{
 const text=readFileSync(new URL('../../../supabase/migrations/20261008140000_brain_learning_recommend.sql',import.meta.url),'utf8');
 expect(text).not.toMatch(/set\s+artifact/i);expect(text).toContain("'applied',false");
});

it('the actor reaches the control and learning callbacks as a fourth argument; default is the target itself',async()=>{
 const {createPolicyControl}=await import('../app/api/lib/brain-reading/control.js');
 const seen=[];
 const make=()=>createPolicyControl({reading:async()=>({ok:true}),control:async(u,a,v,ctx)=>{seen.push(['control',u,a,ctx?.actor]);return {ok:true,manifest_hash:MANIFEST_HASH,active:REGISTRY[0].artifact};},ledger:{latest:async()=>1,generation:1},learning:async(u,a,v,ctx)=>{seen.push(['learning',u,a,ctx?.actor]);return {ok:true,generation:5,runtime_generation:1};}});
 const principal=randomUUID(),user=randomUUID();
 await make()(user,{action:'pause',request_id:randomUUID(),reason:'owner_emergency'},'control_bearer',principal);
 await make()(user,{action:'learning_status'},'learning_cron',principal);
 await make()(user,{action:'pause',request_id:randomUUID(),reason:'owner_emergency'},'user_session');
 expect(seen).toEqual([['control',user,'pause',principal],['learning',user,'status',principal],['control',user,'pause',user]]);
});
it('learning_status is a read of the generation only: no restore, and a FORBIDDEN stays a 403',async()=>{
 const {createPolicyControl}=await import('../app/api/lib/brain-reading/control.js');
 const reading=vi.fn(async()=>({ok:true}));
 const service=createPolicyControl({reading,control:async()=>({ok:true}),ledger:{latest:async()=>1,generation:1},learning:async()=>({ok:false,code:'FORBIDDEN'})});
 await expect(service('u',{action:'learning_status'},'learning_cron','p')).rejects.toMatchObject({code:'FORBIDDEN',status:403});
 expect(reading).not.toHaveBeenCalled();
});
