// /api/brain-policy-admin — admin-session route for Brain policy-pack status / activate / rollback on any target
// tenant (docs/superpowers/specs/2026-10-22-brain-policy-admin-design.md). The handler is a factory like the
// scheduler-bearer one: the admin gate and the policy-control service are injected; the SQL matrix stays the authority.
import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createAdminControlHandler} from '../app/api/lib/brain-reading/control.js';
import {POST} from '../app/api/brain-policy-admin/route.js';

const [OWNER,ADMIN2,B,C]=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
const env=()=>({OWNER_USER_ID:OWNER,BRAIN_POLICY_CONTROL_ENABLED:'allowlist',BRAIN_POLICY_CONTROL_ENABLED_ALLOWLIST:`${OWNER},${B}`});
const gateFor=who=>async()=>who==null?{ok:false,status:401,code:'SESSION_REQUIRED'}:who==='nonadmin'?{ok:false,status:403,code:'ADMIN_REQUIRED'}:{ok:true,userId:who};
const req=(body,headers={},url='https://pa.test/api/brain-policy-admin')=>new Request(url,{method:'POST',headers:{'content-type':'application/json',origin:'https://pa.test',...headers},body:JSON.stringify(body)});
const activate=(extra={})=>({action:'activate',user_id:B,request_id:randomUUID(),reason:'owner_reviewed',generation:3,runtime_generation:2,target:'a'.repeat(64),...extra});
const rollback=(extra={})=>({action:'rollback',user_id:B,request_id:randomUUID(),reason:'baseline_recovery',generation:3,runtime_generation:2,...extra});
const recording=()=>{const seen=[];return {seen,service:()=>async(u,v,kind,actor)=>{seen.push([u,v,kind,actor]);return {ok:true,generation:4};}};};
const handler=(gate,svc,e=env)=>createAdminControlHandler({env:e,adminGate:gate,service:svc.service||svc});
const code=async r=>[r.status,(await r.json()).code];

it('cross-origin and cross-site requests are refused before the gate and the service',async()=>{
 let gateCalls=0;const rec=recording();const h=createAdminControlHandler({env,adminGate:async()=>{gateCalls++;return {ok:true,userId:OWNER};},service:rec.service});
 expect(await code(await h(req({action:'status',user_id:B},{origin:'https://evil.test'})))).toEqual([403,'ORIGIN_REJECTED']);
 expect(await code(await h(req({action:'status',user_id:B},{'sec-fetch-site':'cross-site'})))).toEqual([403,'ORIGIN_REJECTED']);
 expect(await code(await h(new Request('https://pa.test/api/brain-policy-admin',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})))).toEqual([403,'ORIGIN_REJECTED']);
 expect([gateCalls,rec.seen.length]).toEqual([0,0]);
});

it('no session is 401, a non-admin session (or any non-session principal) is 403, and neither reaches the service',async()=>{
 const rec=recording();
 expect(await code(await handler(gateFor(null),rec)(req(activate())))).toEqual([401,'SESSION_REQUIRED']);
 expect(await code(await handler(gateFor('nonadmin'),rec)(req(activate())))).toEqual([403,'ADMIN_REQUIRED']);
 expect(await code(await handler(async()=>{throw new Error('gate blew up');},rec)(req(activate())))).toEqual([503,'CONTROL_UNAVAILABLE']);
 expect(rec.seen).toEqual([]);
});

it('an admin session still gets strict input validation; only status, activate and rollback are accepted',async()=>{
 const rec=recording();const h=handler(gateFor(OWNER),rec);
 for(const body of [
  {action:'status'},                                            // missing target user
  {action:'status',user_id:'not-a-uuid'},
  {action:'status',user_id:B,extra:1},
  {action:'pause',user_id:B,request_id:randomUUID(),reason:'owner_emergency'},
  {action:'shadow',user_id:B,request_id:randomUUID(),epoch:1,generation:1,runtime_generation:1,budget_minutes:90},
  {action:'learning_configure',user_id:B,request_id:randomUUID(),generation:1,runtime_generation:1,enabled:true},
  {action:'learning_evaluate',user_id:B,request_id:randomUUID(),generation:1,runtime_generation:1},
  {action:'nonsense',user_id:B},
  activate({target:undefined}),
  activate({target:'short'}),
  activate({reason:'baseline_recovery'}),
  rollback({reason:'owner_reviewed'}),
  rollback({generation:0}),
  rollback({request_id:'nope'}),
 ]){const r=await h(req(body));expect([body.action,r.status]).toEqual([body.action,422]);}
 expect((await h(new Request('https://pa.test/api/brain-policy-admin',{method:'POST',headers:{origin:'https://pa.test','content-type':'text/plain'},body:'x'}))).status).toBe(415);
 expect(rec.seen).toEqual([]);
});

it('the control flag is evaluated for the TARGET tenant: off for the target is 503 CONTROL_DISABLED, the actor need not be listed',async()=>{
 const rec=recording();
 const offForC=handler(gateFor(OWNER),rec);
 expect(await code(await offForC(req(activate({user_id:C}))))).toEqual([503,'CONTROL_DISABLED']);
 expect(await code(await handler(gateFor(OWNER),rec,()=>({...env(),BRAIN_POLICY_CONTROL_ENABLED:undefined}))(req(activate())))).toEqual([503,'CONTROL_DISABLED']);
 expect(rec.seen).toEqual([]);
 // ADMIN2 is not in the allowlist but B (the target) is: allowed
 expect((await handler(gateFor(ADMIN2),rec)(req({action:'status',user_id:B}))).status).toBe(200);
 expect(rec.seen).toHaveLength(1);
});

it('status, activate and rollback are forwarded with the target as user, the body minus user_id, the session kind and the session user as actor',async()=>{
 const rec=recording();
 const a=activate({user_id:B.toUpperCase()}),r=rollback();
 const h=handler(gateFor(OWNER),rec);
 expect((await h(req({action:'status',user_id:B}))).status).toBe(200);
 const act=await h(req(a));expect(act.status).toBe(200);expect(await act.json()).toEqual({ok:true,generation:4});expect(act.headers.get('cache-control')).toBe('no-store');
 expect((await h(req(r))).status).toBe(200);
 expect((await handler(gateFor(ADMIN2),rec)(req(rollback()))).status).toBe(200);
 const {user_id:_a,...av}=a;const {user_id:_r,...rv}=r;
 expect(rec.seen.slice(0,3)).toEqual([[B,{action:'status'},'owner_session',OWNER],[B,av,'owner_session',OWNER],[B,rv,'owner_session',OWNER]]);
 expect(rec.seen[3].slice(0,1).concat(rec.seen[3].slice(2))).toEqual([B,'user_session',ADMIN2]);
 expect(rec.seen.every(([u])=>u===B)).toBe(true);
});

it('a database FORBIDDEN stays 403, a conflict is 409, and backend failures are 503 without leaking anything',async()=>{
 const forbid=handler(gateFor(OWNER),()=>async()=>{throw Object.assign(new Error('FORBIDDEN'),{code:'FORBIDDEN',status:403});});
 expect(await code(await forbid(req(activate())))).toEqual([403,'FORBIDDEN']);
 const stale=handler(gateFor(OWNER),()=>async()=>({ok:false,code:'RUNTIME_STALE'}));
 expect(await code(await stale(req(activate())))).toEqual([409,'RUNTIME_STALE']);
 const bundled=handler(gateFor(OWNER),()=>async()=>{throw Object.assign(new Error('POLICY_NOT_BUNDLED'),{code:'POLICY_NOT_BUNDLED',status:409});});
 expect(await code(await bundled(req(activate())))).toEqual([409,'POLICY_NOT_BUNDLED']);
 const secret=`very-secret-${randomUUID()}`;
 const boom=handler(gateFor(OWNER),()=>async()=>{throw new Error(secret);});
 const r=await boom(req(activate()));const text=await r.text();
 expect(r.status).toBe(503);expect(text).toContain('CONTROL_UNAVAILABLE');expect(text).not.toContain(secret);
 const weird=handler(gateFor(OWNER),()=>async()=>{throw Object.assign(new Error('x'),{code:'not a code!',status:418});});
 expect(await code(await weird(req(activate())))).toEqual([418,'CONTROL_UNAVAILABLE']);
 const empty=handler(gateFor(OWNER),()=>async()=>null);
 expect(await code(await empty(req(activate())))).toEqual([409,'CONTROL_UNAVAILABLE']);
});

it('the route module exports POST and refuses a cross-origin request without any backend',async()=>{
 expect(typeof POST).toBe('function');
 expect(await code(await POST(req({action:'status',user_id:B},{origin:'https://evil.test'})))).toEqual([403,'ORIGIN_REJECTED']);
});
