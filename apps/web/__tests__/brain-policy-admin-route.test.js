// /api/brain-policy-admin through the REAL gate (inviteAdminGate → ownerAdmin → profiles.role) and the REAL
// policy-control service, over mocked session resolution, database client and deletion ledger (audit r1 P3):
// the session admin must reach the SQL as p_actor and the body's tenant as p_user, and every refusal must happen
// before the ledger is touched.
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {randomUUID} from 'node:crypto';
import {MANIFEST_HASH} from '../app/api/lib/brain-reading/policy.js';
const m=vi.hoisted(()=>({resolve:vi.fn(),rpc:vi.fn(),role:vi.fn(),latest:vi.fn()}));
vi.mock('../app/api/lib/auth/resolve-user.js',()=>({resolveAuthorizedUser:m.resolve}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:()=>({rpc:m.rpc,from:()=>({select:()=>({eq:()=>({maybeSingle:m.role})})})})}));
vi.mock('../app/api/lib/brain-reading/ledger.js',()=>({deletionLedger:()=>({generation:2,latest:m.latest})}));
import {POST} from '../app/api/brain-policy-admin/route.js';

const [OWNER,ADMIN2,B,PLAIN]=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
const req=(body,headers={})=>new Request('https://pa.test/api/brain-policy-admin',{method:'POST',headers:{'content-type':'application/json',origin:'https://pa.test',...headers},body:JSON.stringify(body)});
const session=who=>m.resolve.mockResolvedValue(who?{userId:who,source:'session'}:{userId:null});
const admins=new Set([OWNER,ADMIN2]);
beforeEach(()=>{
 vi.clearAllMocks();
 vi.stubEnv('OWNER_USER_ID',OWNER);vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED','allowlist');vi.stubEnv('BRAIN_POLICY_CONTROL_ENABLED_ALLOWLIST',`${OWNER},${B}`);vi.stubEnv('INTEGRATION_TOKEN','');
 m.role.mockImplementation(async()=>({data:{role:'user'},error:null}));
 m.resolve.mockImplementation(async(request)=>{const who=request.headers.get('x-test-user');return who?{userId:who,source:'session'}:{userId:null};});
 m.latest.mockResolvedValue(1);
 m.rpc.mockImplementation(async(name,args)=>{
  if(name==='brain_reading_access')return {data:{ok:true,epoch:1},error:null};
  if(name==='brain_policy_access')return {data:{ok:true,generation:3,runtime_generation:2,active:'a'.repeat(64),last_good:'b'.repeat(64),enabled:true,manifest_hash:MANIFEST_HASH,traffic_class:null,shadows:[]},error:null};
  if(name==='brain_learning_access')return {data:{ok:true,learning_recommendation:null},error:null};
  if(name==='has_feature')return {data:false,error:null};
  return {data:null,error:{message:`unexpected ${name}`}};
 });
});
afterEach(()=>vi.unstubAllEnvs());
const asUser=(who,body)=>{m.role.mockImplementation(async()=>({data:{role:admins.has(who)?'admin':'user'},error:null}));return req(body,{'x-test-user':who});};
const calls=name=>m.rpc.mock.calls.filter(([n])=>n===name).map(([,a])=>a);

it('the owner session reads another tenant: ledger synced for the TARGET, p_actor is the session admin, p_user is the body tenant',async()=>{
 const r=await POST(asUser(OWNER,{action:'status',user_id:B}));
 expect(r.status).toBe(200);
 const body=await r.json();expect(body.ok).toBe(true);expect(body.bundled.length).toBeGreaterThan(0);
 expect(m.latest).toHaveBeenCalledWith(B);
 expect(calls('brain_reading_access')[0]).toMatchObject({p_user:B,p_action:'restore',p_input:expect.objectContaining({epoch:1,runtime_generation:2,manifest_hash:MANIFEST_HASH})});
 expect(calls('brain_policy_access')).toEqual([{p_actor:OWNER,p_user:B,p_action:'status',p_input:{runtime_generation:2}}]);
 expect(calls('brain_learning_access')).toEqual([{p_actor:OWNER,p_user:B,p_action:'status',p_input:{runtime_generation:2}}]);
 expect(JSON.stringify(body)).not.toContain(OWNER);
});

it('activate and rollback by a non-owner admin carry user_session, the manifest hash and the session user as actor; FORBIDDEN from SQL is 403',async()=>{
 const rid=randomUUID();
 const r=await POST(asUser(ADMIN2,{action:'rollback',user_id:B,request_id:rid,reason:'baseline_recovery',generation:3,runtime_generation:2}));
 expect(r.status).toBe(200);
 expect(calls('brain_policy_access').at(-1)).toEqual({p_actor:ADMIN2,p_user:B,p_action:'rollback',p_input:{action:'rollback',request_id:rid,reason:'baseline_recovery',generation:3,runtime_generation:2,actor_kind:'user_session',manifest_hash:MANIFEST_HASH}});
 const act=await POST(asUser(OWNER,{action:'activate',user_id:B,request_id:rid,reason:'owner_reviewed',generation:3,runtime_generation:2,target:'a'.repeat(64)}));
 expect(act.status).toBe(409);expect((await act.json()).code).toBe('POLICY_NOT_BUNDLED');   // not a bundled artifact: refused before the database
 const before=calls('brain_policy_access').length;
 m.rpc.mockImplementation(async(name)=>name==='brain_policy_access'?{data:{ok:false,code:'FORBIDDEN'},error:null}:{data:{ok:true,epoch:1},error:null});
 const denied=await POST(asUser(ADMIN2,{action:'rollback',user_id:B,request_id:rid,reason:'baseline_recovery',generation:3,runtime_generation:2}));
 expect([denied.status,(await denied.json()).code]).toEqual([403,'FORBIDDEN']);
 expect(calls('brain_policy_access').length).toBe(before+1);
 const stale=await POST(asUser(ADMIN2,{action:'rollback',user_id:B,request_id:rid,reason:'baseline_recovery',generation:3,runtime_generation:7}));
 expect([stale.status,(await stale.json()).code]).toEqual([409,'RUNTIME_STALE']);
});

it('a plain session, no session, an integration token and a disabled target are refused before the ledger and before any policy RPC',async()=>{
 const body={action:'rollback',user_id:B,request_id:randomUUID(),reason:'baseline_recovery',generation:3,runtime_generation:2};
 let r=await POST(asUser(PLAIN,body));expect([r.status,(await r.json()).code]).toEqual([403,'ADMIN_REQUIRED']);
 r=await POST(req(body));expect([r.status,(await r.json()).code]).toEqual([401,'SESSION_REQUIRED']);
 vi.stubEnv('INTEGRATION_TOKEN','integration-token-for-server-to-server-use');
 r=await POST(req(body,{authorization:'Bearer integration-token-for-server-to-server-use'}));expect([r.status,(await r.json()).code]).toEqual([403,'ADMIN_REQUIRED']);
 vi.stubEnv('INTEGRATION_TOKEN','');
 r=await POST(asUser(OWNER,{...body,user_id:PLAIN}));expect([r.status,(await r.json()).code]).toEqual([503,'CONTROL_DISABLED']);
 // the body cannot promote itself: a forged actor-ish key is an unknown key
 r=await POST(asUser(OWNER,{...body,p_actor:OWNER}));expect(r.status).toBe(422);
 expect(m.latest).not.toHaveBeenCalled();
 expect(calls('brain_policy_access')).toEqual([]);expect(calls('brain_learning_access')).toEqual([]);expect(calls('brain_reading_access')).toEqual([]);
});

it('a failing profiles lookup or database client is a refusal, never a 2xx, and leaks nothing',async()=>{
 m.role.mockRejectedValue(new Error(`profiles-secret-${OWNER}`));
 let r=await POST(req({action:'status',user_id:B},{'x-test-user':OWNER}));
 expect(r.status).toBe(403);expect(await r.text()).not.toContain('profiles-secret');
 m.role.mockImplementation(async()=>({data:{role:'admin'},error:null}));
 m.rpc.mockImplementation(async()=>{throw new Error('db-secret');});
 r=await POST(req({action:'status',user_id:B},{'x-test-user':OWNER}));
 expect(r.status).toBe(503);const text=await r.text();expect(text).toContain('CONTROL_UNAVAILABLE');expect(text).not.toContain('db-secret');
});
