import {readFileSync} from 'node:fs';
import {REGISTRY,MANIFEST_HASH} from '../app/api/lib/brain-reading/policy.js';
import {it,expect} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {createControlHandler,validateControlInput,preflight} from '../app/api/lib/brain-reading/control.js';
const token='synthetic-control-bearer-32-characters-long';
const config={OWNER_USER_ID:randomUUID(),BRAIN_POLICY_CONTROL_ENABLED:'owner',BRAIN_POLICY_CONTROL_TOKEN_SHA256:createHash('sha256').update(token).digest('hex')};
const req=(value,headers={})=>new Request('https://pa.test/api/brain-policy-control',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`,...headers},body:JSON.stringify(value)});
it('dedicated control bearer pins owner, rejects cookies/origin/other tokens and defaults off',async()=>{
 let calls=0;const h=createControlHandler({env:()=>config,service:()=>async(u,v)=>{expect(u).toBe(config.OWNER_USER_ID);calls++;return {ok:true};}});
 expect((await h(req({action:'status'}))).status).toBe(200);
 for(const headers of [{cookie:'session=x'},{origin:'https://pa.test'},{authorization:'Bearer wrong-token-long-enough-but-wrong'}])expect((await h(req({action:'status'},headers))).status).toBe(403);
 expect(calls).toBe(1);
 const off=createControlHandler({env:()=>({...config,BRAIN_POLICY_CONTROL_ENABLED:undefined})});expect((await off(req({action:'status'}))).status).toBe(503);
});
it('pause survives ledger/service outage and does not leak errors',async()=>{
 const h=createControlHandler({env:()=>config,service:()=>{throw new Error('secret');},pause:async(u,v)=>{expect(v.actor_kind).toBe('control_bearer');return {ok:true};}});
 expect((await h(req({action:'pause',request_id:randomUUID(),reason:'owner_emergency'}))).status).toBe(200);
 expect(await (await h(req({action:'status'}))).text()).not.toContain('secret');
});
it('rejects unknown keys, fake generations and invalid policy shapes',()=>{
 for(const value of [{action:'status',owner:'x'},{action:'shadow',request_id:randomUUID(),epoch:1,generation:0,runtime_generation:1,budget_minutes:90},{action:'pause',request_id:randomUUID(),reason:'owner_reviewed'}])expect(()=>validateControlInput(value)).toThrow();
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
