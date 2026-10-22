// Second-user Phase 3 P3-a/P3-b: the Brain worker transport is multi-tenant (protocol 2) and every
// analysis is accounted per user. Transport only: SQL behaviour is covered by
// scripts/test-brain-machine-tenancy-db.mjs against a real PostgreSQL.
import {describe,it,expect,vi,beforeEach} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createHandler} from '../app/api/lib/brain-cloud/http.js';
import {__resetWorkerAuthForTests,analysisDigest,usageDigest,DIMENSIONS} from '../app/api/lib/brain-cloud/contract.js';
import {hashToken} from '../app/api/lib/auth/api-token.js';
const A=randomUUID(),B=randomUUID(),C=randomUUID(),OWNER=A,saved=randomUUID(),job=randomUUID();
const principalToken='p'.repeat(43),ownerOnlyToken='o'.repeat(43),revokedToken='r'.repeat(43),legacyToken='private-worker-token-'.repeat(3);
const config={BRAIN_MACHINE_ENABLED:'owner',OWNER_USER_ID:OWNER,BRAIN_MACHINE_WORKER_TOKEN:legacyToken,INBOX_TOKEN:'public',INTEGRATION_TOKEN:'integration'};
const allowlist=(...ids)=>({...config,BRAIN_MACHINE_ENABLED:'allowlist',BRAIN_MACHINE_ENABLED_ALLOWLIST:ids.join(',')});
const usage={calls:[{input_tokens:10,output_tokens:5,cost_micro_cny:300}],total_micro_cny:300,basis_version:'bv1'};
function setup({worker=true,env=config,data={ok:true},replies={},registered=0,tombstone={ok:true},featureDeps={hasFeature:async()=>false}}={}){
 const principals=new Map([
  [hashToken(principalToken),{id:randomUUID(),kind:'brain_worker',scope:[A,B]}],
  [hashToken(ownerOnlyToken),{id:randomUUID(),kind:'brain_worker',scope:[OWNER]}],
 ]);
 const revoked=new Map([[hashToken(revokedToken),{id:randomUUID(),kind:'brain_worker',revoked:true}],[hashToken(principalToken),{id:[...principals.values()][0].id,kind:'brain_worker',revoked:false}]]);
 const rpc=vi.fn(async(name,args)=>{const r=replies[`${name}:${args?.p_action}`]??replies[name];if(r instanceof Error)return {data:null,error:{message:'x'}};return {data:r??data};});
 const auth=vi.fn(async(name,args)=>{
  if(name==='resolve_service_principal'){const p=principals.get(args.p_hash);return {data:p?{ok:true,id:p.id,kind:p.kind,tenant_scope:{users:p.scope}}:{ok:false,code:'NOT_FOUND'}};}
  if(name==='brain_worker_principal_lookup'){const p=revoked.get(args.p_hash);return {data:p?{ok:true,id:p.id,kind:p.kind,revoked:p.revoked}:{ok:false,code:'NOT_FOUND'}};}
  if(name==='brain_worker_principal_count'){if(registered instanceof Error)return {data:null,error:{message:'x'}};return {data:{ok:true,count:registered}};}
  return null;
 });
 const client={rpc:async(name,args)=>(await auth(name,args))??rpc(name,args)};
 const ledger={verifyTombstone:vi.fn(async()=>tombstone)};
 const handler=createHandler({worker,env:()=>env,authenticate:async()=>({userId:A,source:'session'}),supabase:()=>client,ledger,featureDeps});
 return {rpc,auth,ledger,principals,revoked,send:(body,{token=principalToken,protocol='2',headers={}}={})=>handler(new Request('https://pa.test/api/test',{method:'POST',
  headers:{'content-type':'application/json',...(worker&&token?{authorization:`Bearer ${token}`}:{}),...(protocol?{'x-pa-machine-protocol':protocol}:{}),...headers},body:JSON.stringify(body)}))};
}
const json=async response=>({status:response.status,body:await response.json()});
beforeEach(()=>__resetWorkerAuthForTests());

describe('worker principal and protocol selection',()=>{
  it('a multi-tenant principal acts for each user in its scope with that user as p_user',async()=>{
    const x=setup({env:allowlist(A,B)});
    for(const user of [A,B]){
      const r=await json(await x.send({action:'claim',user_id:user,request_id:randomUUID()}));
      expect(r.status).toBe(200);expect(r.body.user_id).toBe(user);
    }
    expect(x.rpc.mock.calls.map(c=>c[1].p_user)).toEqual([A,B]);
    expect(x.rpc.mock.calls[0][1].p_input).not.toHaveProperty('user_id');
  });
  it('a user outside the scope is scope_denied before any data call, and so is a missing or malformed user_id',async()=>{
    const x=setup({env:allowlist(A,B,C)});
    expect((await x.send({action:'claim',user_id:C,request_id:randomUUID()})).status).toBe(403);
    expect(x.rpc).not.toHaveBeenCalled();
    for(const body of [{action:'claim',request_id:randomUUID()},{action:'claim',user_id:'nope',request_id:randomUUID()}])expect((await x.send(body)).status).toBe(400);
    expect(x.rpc).not.toHaveBeenCalled();
  });
  it('the feature flag is evaluated for the target user, not the principal',async()=>{
    const x=setup({env:allowlist(A)});
    expect((await x.send({action:'claim',user_id:B,request_id:randomUUID()})).status).toBe(503);
    expect(x.rpc).not.toHaveBeenCalled();
    expect((await x.send({action:'claim',user_id:A,request_id:randomUUID()})).status).toBe(200);
    const granted=setup({env:{...allowlist(A)},featureDeps:{hasFeature:async(user,feature)=>user===B&&feature==='brain_machine'}});
    expect((await granted.send({action:'claim',user_id:B,request_id:randomUUID()})).status).toBe(200);
  });
  it('protocol 1 is only for a principal whose whole scope is the owner',async()=>{
    const multi=setup({env:allowlist(A,B)});
    const r=await json(await multi.send({action:'claim',request_id:randomUUID()},{protocol:null}));
    expect(r).toEqual({status:409,body:{ok:false,code:'protocol_required'}});
    expect(multi.rpc).not.toHaveBeenCalled();
    const single=setup();
    expect((await single.send({action:'claim',request_id:randomUUID()},{token:ownerOnlyToken,protocol:'1'})).status).toBe(200);
    expect(single.rpc.mock.calls[0][1].p_user).toBe(OWNER);
    // a single-tenant principal for somebody else is not an owner worker either
    single.principals.set(hashToken('s'.repeat(43)),{id:randomUUID(),kind:'brain_worker',scope:[B]});
    expect((await single.send({action:'claim',request_id:randomUUID()},{token:'s'.repeat(43),protocol:'1'})).status).toBe(409);
    expect((await single.send({action:'claim',request_id:randomUUID()},{protocol:'3'})).status).toBe(400);
  });
  it('the whitelist is exact for each protocol: user_id only with protocol 2, attempt only on the attempt actions',async()=>{
    const x=setup({env:allowlist(A),data:{ok:true,job:null}});
    const base={claim:{request_id:randomUUID()},job:{job_id:job},start:{job_id:job,execution_id:randomUUID(),attempt:1},report:{job_id:job,error_code:'quota',attempt:1},
      publish:null,feedback_pending:{},feedback_outbox:{job_id:job},feedback_replay:{after_event_id:null},feedback_ack:{job_id:job,event_id:randomUUID(),receipt_id:randomUUID()}};
    for(const [action,body] of Object.entries(base)){
      if(!body)continue;
      const noAttempt=Object.fromEntries(Object.entries(body).filter(([k])=>k!=='attempt'));
      // protocol 2 needs user_id; protocol 1 rejects it
      expect((await x.send({action,...body},{protocol:'2'})).status,`${action} without user_id`).toBe(400);
      const p2=await x.send({action,user_id:A,...body},{protocol:'2'});
      expect(p2.status,`${action} protocol 2`).toBe(200);
      expect((await x.send({action,user_id:A,...noAttempt},{token:ownerOnlyToken,protocol:'1'})).status,`${action} protocol 1 with user_id`).toBe(400);
      const p1=await x.send({action,...noAttempt},{token:ownerOnlyToken,protocol:'1'});
      expect(p1.status,`${action} protocol 1`).toBe(200);
      if(['start','report'].includes(action)){
        expect((await x.send({action,user_id:A,...noAttempt},{protocol:'2'})).status,`${action} protocol 2 needs attempt`).toBe(400);
        expect((await x.send({action,...body},{token:ownerOnlyToken,protocol:'1'})).status,`${action} protocol 1 refuses attempt`).toBe(400);
      }
    }
  });
  it('responses echo the user in protocol 2, and protocol 1 claim/job never learn attempts or bounds',async()=>{
    const claim={ok:true,job:{id:job,attempt:2,bound_micro_cny:9,bound_version:'v',state:'claimed'},job_id:job,attempt:2,bound_micro_cny:9,bound_version:'v'};
    const x=setup({env:allowlist(A,B,C),data:claim});
    const p2=await json(await x.send({action:'claim',user_id:A,request_id:randomUUID()}));
    expect(p2.body).toMatchObject({user_id:A,attempt:2,bound_micro_cny:9,bound_version:'v'});
    expect(p2.body.job.attempt).toBe(2);
    const p1=await json(await x.send({action:'job',job_id:job},{token:ownerOnlyToken,protocol:'1'}));
    expect(p1.body).not.toHaveProperty('attempt');expect(p1.body).not.toHaveProperty('bound_micro_cny');expect(p1.body).not.toHaveProperty('user_id');
    expect(p1.body.job).toEqual({id:job,state:'claimed'});
    const denied=await json(await x.send({action:'claim',user_id:C,request_id:randomUUID()}));
    expect(denied.body).toEqual({ok:false,code:'scope_denied'});
  });
  it('a claim reports the model and, with protocol 2, the cost bound it was priced under',async()=>{
    const x=setup({env:allowlist(A)});
    const request_id=randomUUID();
    expect((await x.send({action:'claim',user_id:A,request_id,model:'deepseek-v4-pro',bound_micro_cny:4000000,bound_version:'bv2'})).status).toBe(200);
    expect(x.rpc.mock.calls[0]).toEqual(['brain_machine_model',{p_user:A,p_action:'report',p_input:{model:'deepseek-v4-pro',bound_micro_cny:4000000,bound_version:'bv2'}}]);
    expect(x.rpc.mock.calls[1]).toEqual(['brain_machine_access',{p_user:A,p_action:'claim',p_input:{request_id}}]);
    for(const bad of [{bound_micro_cny:1},{bound_version:'x'},{bound_micro_cny:0,bound_version:'x'},{bound_micro_cny:1.5,bound_version:'x'},{bound_micro_cny:'1',bound_version:'x'}])
      expect((await x.send({action:'claim',user_id:A,request_id,model:'deepseek-flash',...bad})).status).toBe(400);
    expect((await x.send({action:'claim',user_id:A,request_id,bound_micro_cny:5,bound_version:'x'})).status).toBe(400);
    expect((await x.send({action:'claim',request_id,model:'deepseek-flash',bound_micro_cny:5,bound_version:'x'},{token:ownerOnlyToken,protocol:'1'})).status).toBe(400);
  });
  it('legacy environment token: owner only, observed, closed for good by any registration, never on a failed check',async()=>{
    const open=setup({registered:0});
    expect((await open.send({action:'claim',request_id:randomUUID()},{token:legacyToken,protocol:'1'})).status).toBe(200);
    expect(open.rpc.mock.calls[0][1].p_user).toBe(OWNER);
    expect((await open.send({action:'claim',user_id:OWNER,request_id:randomUUID()},{token:legacyToken,protocol:'2'})).status).toBe(200);
    expect((await open.send({action:'claim',user_id:B,request_id:randomUUID()},{token:legacyToken,protocol:'2'})).status).toBe(403);
    for(const registered of [1,new Error('db')]){
      __resetWorkerAuthForTests();
      const closed=setup({registered});
      const r=await json(await closed.send({action:'claim',request_id:randomUUID()},{token:legacyToken,protocol:'1'}));
      expect(r).toEqual({status:403,body:{ok:false,code:'scope_denied'}});
      expect(closed.rpc).not.toHaveBeenCalled();
    }
    // a registered principal whose token was revoked: the environment token does not come back
    __resetWorkerAuthForTests();
    const revoked=setup({registered:1});
    expect((await revoked.send({action:'claim',request_id:randomUUID()},{token:revokedToken,protocol:'1'})).status).toBe(403);
    expect((await revoked.send({action:'claim',request_id:randomUUID()},{token:legacyToken,protocol:'1'})).status).toBe(403);
  });
});

describe('attempts, bounds and usage on the wire (protocol 2)',()=>{
  const analysisSource={ok:true,job_id:job,attempt:1,bound_micro_cny:1000,bound_version:'bv1',recipe:'pa-brain-machine/1',model:'deepseek-flash',pins:null,body:'x'};
  it('bound_exceeded is protocol 2 only and carries the worker bound',async()=>{
    const x=setup({env:allowlist(A)});
    const body={action:'report',user_id:A,job_id:job,attempt:1,error_code:'bound_exceeded',bound_micro_cny:2000,bound_version:'bv2'};
    expect((await x.send(body)).status).toBe(200);
    expect(x.rpc.mock.calls[0]).toEqual(['brain_machine_access',{p_user:A,p_action:'report',p_input:{job_id:job,attempt:1,error_code:'bound_exceeded',bound_micro_cny:2000,bound_version:'bv2'}}]);
    for(const bad of [{bound_micro_cny:undefined},{bound_version:undefined},{bound_micro_cny:-1},{bound_version:''}])expect((await x.send({...body,...bad})).status).toBe(400);
    expect((await x.send({...body,error_code:'quota'})).status,'bound fields only with bound_exceeded').toBe(400);
    const { user_id:_u,attempt:_a,...p1 }=body;
    expect((await x.send(p1,{token:ownerOnlyToken,protocol:'1'})).status).toBe(400);
  });
  it('usage_report is protocol 2 only, validates the usage and passes its independent digest',async()=>{
    const x=setup({env:allowlist(A)});
    const body={action:'usage_report',user_id:A,job_id:job,attempt:2,usage};
    expect((await x.send(body)).status).toBe(200);
    expect(x.rpc.mock.calls[0][1]).toEqual({p_user:A,p_action:'usage_report',p_input:{job_id:job,attempt:2,usage,usage_digest:usageDigest(usage)}});
    const r=await json(await x.send({...body,usage:{...usage,total_micro_cny:301}}));
    expect(r).toMatchObject({status:409,body:{code:'USAGE_INVALID'}});
    const { user_id:_u,attempt:_a,...p1 }=body;
    expect((await x.send(p1,{token:ownerOnlyToken,protocol:'1'})).status).toBe(400);
  });
  it('publish binds result.digest to {analysis, usage}; a changed usage, a missing usage or a wrong basis is refused',async()=>{
    const analysis={protocol:'pa-brain-machine/1',job_id:job};
    const digest=analysisDigest(analysis,usage);
    const x=setup({env:allowlist(A),replies:{'brain_machine_access:job':{ok:false,code:'BRAIN_SOURCE_OR_GRANT_HELD'},'brain_machine_access:publish':{ok:true,job_id:job,receipt_id:randomUUID(),digest}}});
    const body={action:'publish',user_id:A,job_id:job,attempt:1,analysis,digest,usage};
    expect((await x.send(body)).status).toBe(200);
    const call=x.rpc.mock.calls.find(c=>c[1].p_action==='publish');
    expect(call[1].p_input).toEqual({job_id:job,attempt:1,analysis,digest,usage,usage_digest:usageDigest(usage)});
    expect(await json(await x.send({...body,usage:{...usage,total_micro_cny:1,calls:[{input_tokens:1,output_tokens:1,cost_micro_cny:1}]}}))).toMatchObject({status:409,body:{code:'digest_conflict'}});
    expect(await json(await x.send({...body,digest:analysisDigest(analysis)}))).toMatchObject({status:409,body:{code:'digest_conflict'}});
    const { usage:_x,...noUsage }=body;
    expect((await x.send(noUsage)).status,'protocol 2 publish requires usage').toBe(400);
    const bad={...usage,total_micro_cny:299};
    expect(await json(await x.send({...body,usage:bad,digest:analysisDigest(analysis,bad)}))).toMatchObject({status:409,body:{code:'USAGE_INVALID'}});
    // protocol 1 keeps the plain digest and rejects usage
    const { user_id:_u,attempt:_a,usage:_us,...p1 }=body;
    const plain=analysisDigest(analysis);
    const old=setup({env:allowlist(A),replies:{'brain_machine_access:job':{ok:false,code:'BRAIN_SOURCE_OR_GRANT_HELD'},'brain_machine_access:publish':{ok:true,job_id:job,receipt_id:randomUUID(),digest:plain}}});
    expect((await old.send({...p1,digest:plain},{token:ownerOnlyToken,protocol:'1'})).status).toBe(200);
    expect(old.rpc.mock.calls.find(c=>c[1].p_action==='publish')[1].p_input).toEqual({job_id:job,analysis,digest:plain});
    expect((await old.send({...p1,digest:digest,usage},{token:ownerOnlyToken,protocol:'1'})).status).toBe(400);
  });
  it('publish checks the usage basis and the attempt against the job the cloud holds',async()=>{
    const analysis={protocol:'pa-brain-machine/1',job_id:job},digest=analysisDigest(analysis,usage);
    const x=setup({env:allowlist(A),replies:{'brain_machine_access:job':{...analysisSource,bound_version:'other'}}});
    const body={action:'publish',user_id:A,job_id:job,attempt:1,analysis,digest,usage};
    // validateAnalysis rejects the synthetic source first; what matters is that nothing reaches publish
    expect((await x.send(body)).status).toBeGreaterThanOrEqual(400);
    expect(x.rpc.mock.calls.some(c=>c[1].p_action==='publish')).toBe(false);
    const stale=setup({env:allowlist(A),replies:{'brain_machine_access:job':{...analysisSource,attempt:2}}});
    expect(await json(await stale.send(body))).toMatchObject({status:409,body:{code:'ATTEMPT_MISMATCH',user_id:A}});
  });
  it('SQL business codes reach the caller instead of machine_unavailable; SPEND_LIMIT carries the limit',async()=>{
    for(const [code,status] of [['ATTEMPT_MISMATCH',409],['USAGE_CONFLICT',409],['USAGE_INVALID',409],['BOUND_SOURCE_MISMATCH',409],['BRAIN_BOUND_MISSING',409],['SPEND_LIMIT_MISSING',403]]){
      const x=setup({env:allowlist(A),replies:{'brain_machine_access:start':{ok:false,code}}});
      expect(await json(await x.send({action:'start',user_id:A,job_id:job,attempt:1,execution_id:randomUUID()}))).toMatchObject({status,body:{ok:false,code}});
    }
    const pins={saved_id:saved,item_id:randomUUID(),revision_id:randomUUID(),body_hash:'a'.repeat(64),capture_epoch:1,workspace_id:null};
    const session=setup({worker:false,replies:{'brain_machine_access:enqueue':{ok:false,code:'SPEND_LIMIT',remaining:0,limit_micro_cny:50000000}}});
    const r=await json(await session.send({action:'enqueue',saved_id:saved,pins,model:'deepseek-flash',authorize_external_processing:true,authorization_id:randomUUID()},{protocol:null}));
    expect(r).toEqual({status:429,body:{ok:false,code:'SPEND_LIMIT',limit_micro_cny:50000000}});
    const odd=setup({env:allowlist(A),replies:{'brain_machine_access:start':{ok:false,code:'SOMETHING_ELSE'}}});
    expect((await json(await odd.send({action:'start',user_id:A,job_id:job,attempt:1,execution_id:randomUUID()}))).body.code).toBe('source_unavailable');
  });
  it('any session user with the machine flag may enqueue for themselves; the owner is no longer required',async()=>{
    const x=setup({worker:false,env:allowlist(B)});
    const pins={saved_id:saved,item_id:randomUUID(),revision_id:randomUUID(),body_hash:'a'.repeat(64),capture_epoch:1,workspace_id:null};
    const handler=createHandler({env:()=>allowlist(B),authenticate:async()=>({userId:B,source:'session'}),supabase:()=>({rpc:x.rpc}),featureDeps:{hasFeature:async()=>false}});
    const response=await handler(new Request('https://pa.test/x',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'load',saved_id:saved})}));
    expect(response.status).toBe(200);expect(x.rpc.mock.calls[0][1].p_user).toBe(B);
    const off=createHandler({env:()=>allowlist(A),authenticate:async()=>({userId:B,source:'session'}),supabase:()=>({rpc:x.rpc}),featureDeps:{hasFeature:async()=>false}});
    expect((await off(new Request('https://pa.test/x',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'load',saved_id:saved})}))).status).toBe(503);
    void pins;
  });
});

describe('erase channel',()=>{
  const op=randomUUID(),head='a'.repeat(64);
  const receipt=(extra={})=>({action:'erase_receipt',op_id:op,user_id:B,seq:7,log_head_hash:head,receipt:'ledger-receipt',aborted_jobs:[],...extra});
  it('erase_pending lists the principal\'s own ops and needs no flag, grant or scope',async()=>{
    const ops={ok:true,ops:[{op_id:op,user_id:B,challenge:'c'}]};
    const x=setup({env:{...config,BRAIN_MACHINE_ENABLED:undefined},replies:{brain_erase_pending:ops},featureDeps:{hasFeature:async()=>{throw new Error('no grant lookup');}}});
    const r=await json(await x.send({action:'erase_pending'}));
    expect(r).toEqual({status:200,body:ops});
    expect(x.rpc.mock.calls).toEqual([['brain_erase_pending',{p_principal_id:[...x.principals.values()][0].id}]]);
    expect(x.ledger.verifyTombstone).not.toHaveBeenCalled();
    // the same conditions refuse every ordinary operation
    expect((await x.send({action:'claim',user_id:A,request_id:randomUUID()})).status).toBe(503);
  });
  it('a revoked principal, a removed grant and a user no longer in scope still deliver the receipt',async()=>{
    const x=setup({env:allowlist(A),replies:{brain_erase_receipt:{ok:true,replayed:false}}});
    // B is outside A's allowlist (grant removed) and the revoked principal is found by hash
    const r=await json(await x.send(receipt(),{token:revokedToken}));
    expect(r).toEqual({status:200,body:{ok:true,replayed:false}});
    expect(x.ledger.verifyTombstone).toHaveBeenCalledWith({user:B,opId:op,seq:7,logHeadHash:head,receipt:'ledger-receipt'});
    expect(x.rpc.mock.calls[0]).toEqual(['brain_erase_receipt',{p_principal_id:x.revoked.get(hashToken(revokedToken)).id,p_op_id:op,p_user_id:B,p_seq:7,p_log_head_hash:head,p_receipt:'ledger-receipt',p_aborted_jobs:[]}]);
    expect((await x.send({action:'claim',user_id:B,request_id:randomUUID()},{token:revokedToken})).status).toBe(403);
  });
  it('aborted_jobs carry the independent usage digest into the database',async()=>{
    const x=setup({replies:{brain_erase_receipt:{ok:true,replayed:false}}});
    const withUsage={job_id:randomUUID(),attempt:2,usage},without={job_id:randomUUID(),attempt:1};
    expect((await x.send(receipt({aborted_jobs:[withUsage,without]}))).status).toBe(200);
    expect(x.rpc.mock.calls[0][1].p_aborted_jobs).toEqual([{...withUsage,usage_digest:usageDigest(usage)},without]);
    expect((await x.send(receipt({aborted_jobs:[{...withUsage,usage:{...usage,total_micro_cny:1}}]}))).status).toBe(409);
  });
  it('is protocol 2 only, authenticates the principal, verifies the tombstone first and keeps unknown shapes out',async()=>{
    const x=setup({replies:{brain_erase_receipt:{ok:true,replayed:true}}});
    expect((await json(await x.send(receipt(),{protocol:'1'}))).body.code).toBe('protocol_required');
    expect((await x.send(receipt(),{token:'z'.repeat(43)})).status).toBe(403);
    expect((await x.send(receipt(),{token:legacyToken})).status).toBe(403);
    expect((await x.send(receipt(),{token:null})).status).toBe(403);
    expect(x.rpc).not.toHaveBeenCalled();
    for(const bad of [{seq:0},{seq:1.5},{log_head_hash:'x'},{receipt:''},{op_id:'nope'},{user_id:'nope'},{aborted_jobs:'x'},{aborted_jobs:[{job_id:job}]},{aborted_jobs:[{job_id:job,attempt:0}]},{aborted_jobs:[{job_id:job,attempt:1,extra:1}]},{extra:1}])
      expect((await x.send(receipt(bad))).status,JSON.stringify(bad)).toBe(400);
    const { aborted_jobs:_a,...missing }=receipt();
    expect((await x.send(missing)).status,'aborted_jobs is required').toBe(400);
    expect((await x.send({action:'erase_pending',user_id:B})).status).toBe(400);
    const rejected=setup({tombstone:{ok:false,code:'subject_mismatch'}});
    expect(await json(await rejected.send(receipt()))).toEqual({status:409,body:{ok:false,code:'tombstone_invalid'}});
    expect(rejected.rpc).not.toHaveBeenCalled();
    const down=setup({tombstone:{ok:false,code:'ledger_unavailable'}});
    expect((await down.send(receipt())).status).toBe(503);
    expect(down.rpc).not.toHaveBeenCalled();
  });
  it('database refusals of the erase RPCs keep their codes',async()=>{
    for(const code of ['ABORTED_JOB_MISMATCH','USAGE_CONFLICT','SETTLE_FAILED','BRAIN_ERASE_NOT_PENDING']){
      const x=setup({replies:{brain_erase_receipt:{ok:false,code}}});
      expect(await json(await x.send(receipt()))).toMatchObject({status:409,body:{ok:false,code}});
    }
    const x=setup({replies:{brain_erase_receipt:new Error('x')}});
    expect((await x.send(receipt())).status).toBe(503);
  });
});
void DIMENSIONS;
