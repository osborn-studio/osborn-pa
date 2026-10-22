import {describe,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createHandler} from '../app/api/lib/brain-cloud/http.js';
import {__resetWorkerAuthForTests} from '../app/api/lib/brain-cloud/contract.js';
import {beforeEach} from 'vitest';
beforeEach(()=>__resetWorkerAuthForTests());
const owner=randomUUID(),saved=randomUUID(),job=randomUUID(),token='private-worker-token-'.repeat(3);
const config={BRAIN_MACHINE_ENABLED:'owner',OWNER_USER_ID:owner,BRAIN_MACHINE_WORKER_TOKEN:token,INBOX_TOKEN:'public',INTEGRATION_TOKEN:'integration'};
// Authentication lookups (principal registration check) are answered apart so `rpc` records only data calls.
function setup({worker=false,source='session',env=config,data={ok:true,artifact:null}}={}){
 const rpc=vi.fn(async()=>({data}));
 const client={rpc:async(name,args)=>name==='brain_worker_principal_count'?{data:{ok:true,count:0}}:rpc(name,args)};
 const handler=createHandler({worker,env:()=>env,authenticate:async()=>({userId:owner,source}),supabase:()=>client});
 return {rpc,send:(body,headers={})=>handler(new Request('https://pa.test/api/test',{method:'POST',headers:{'content-type':'application/json',...(worker?{authorization:`Bearer ${token}`} :{}),...headers},body:typeof body==='string'?body:JSON.stringify(body)}))};
}
describe('machine routes have separate control and worker authority',()=>{
 it('ships disabled and does not touch the DB',async()=>{const x=setup({env:{...config,BRAIN_MACHINE_ENABLED:undefined}});expect((await x.send({action:'load',saved_id:saved})).status).toBe(503);expect(x.rpc).not.toHaveBeenCalled();});
 it('loads only the resolved owner and rejects supplied user identities',async()=>{const x=setup();expect((await x.send({action:'load',saved_id:saved})).status).toBe(200);expect(x.rpc.mock.calls[0][1].p_user).toBe(owner);expect((await x.send({action:'load',saved_id:saved,user_id:randomUUID()})).status).toBe(400);});
 it('rejects a public-inbox identity even if an authenticator accidentally maps it to the owner',async()=>{const x=setup({source:'inbox_token'});expect((await x.send({action:'source',saved_id:saved})).status).toBe(403);expect(x.rpc).not.toHaveBeenCalled();});
 it('worker cannot create grants, revoke them or fabricate feedback',async()=>{const x=setup({worker:true});for(const action of ['enqueue','revoke','feedback','load'])expect((await x.send({action,job_id:job})).status).toBe(400);expect(x.rpc).not.toHaveBeenCalled();});
 it('owner route cannot issue worker commands',async()=>{const x=setup();expect((await x.send({action:'claim',request_id:randomUUID()})).status).toBe(400);expect(x.rpc).not.toHaveBeenCalled();});
 it('integration authorization is insufficient for human feedback',async()=>{const x=setup({source:'integration_token'});expect((await x.send({action:'feedback',job_id:job,event_id:randomUUID(),expected_revision:0,value:'useful'})).status).toBe(403);expect(x.rpc).not.toHaveBeenCalled();});
 it('actual session feedback passes the CAS revision',async()=>{const x=setup();expect((await x.send({action:'feedback',job_id:job,event_id:randomUUID(),expected_revision:2,value:'needs_correction'})).status).toBe(200);expect(x.rpc.mock.calls[0][1].p_input.expected_revision).toBe(2);});
 it('rejects cross-origin requests before auth/DB work',async()=>{const x=setup();expect((await x.send({action:'load',saved_id:saved},{origin:'https://evil.test'})).status).toBe(403);expect(x.rpc).not.toHaveBeenCalled();});
 it('rejects duplicate JSON fields',async()=>{const x=setup();expect((await x.send(`{"action":"load","action":"revoke","saved_id":"${saved}"}`)).status).toBe(400);expect(x.rpc).not.toHaveBeenCalled();});
 it('rejects the public inbox credential on the worker endpoint',async()=>{const x=setup({worker:true});expect((await x.send({action:'claim',request_id:randomUUID()},{authorization:'Bearer public'})).status).toBe(403);expect(x.rpc).not.toHaveBeenCalled();});
 it('retains a stable caller claim ID',async()=>{const x=setup({worker:true}),request_id=randomUUID();await x.send({action:'claim',request_id});expect(x.rpc.mock.calls[0][1].p_input).toEqual({request_id});});
});

it('execution start is worker-only and preserves the exact execution identity',async()=>{const execution_id=randomUUID(),body={action:'start',job_id:job,execution_id};const x=setup({worker:true});expect((await x.send(body)).status).toBe(200);expect(x.rpc.mock.calls[0][1]).toMatchObject({p_action:'start',p_input:{job_id:job,execution_id}});expect((await setup().send(body)).status).toBe(400);expect((await x.send({...body,execution_id:'invalid'})).status).toBe(400);});

it('Jev consent is opt-in and session-only; worker only checks exact grant IDs',async()=>{
 const grant_id=randomUUID(),pins={saved_id:saved,item_id:randomUUID(),revision_id:randomUUID(),body_hash:'a'.repeat(64),capture_epoch:1,workspace_id:null};
 const body={action:'shadow_authorize',grant_id,job_id:job,pins,authorize_typesafe:true};
 const disabled=setup();expect((await disabled.send(body)).status).toBe(503);expect(disabled.rpc).not.toHaveBeenCalled();
 const env={...config,BRAIN_JEV_GRANTS_ENABLED:'owner'};
 const integration=setup({source:'integration_token',env});expect((await integration.send(body)).status).toBe(403);
 const worker=setup({worker:true,env});expect((await worker.send(body)).status).toBe(400);
 expect((await worker.send({action:'shadow_check',grant_id,job_id:job})).status).toBe(200);
 expect(worker.rpc.mock.calls[0]).toEqual(['brain_jev_access',{p_user:owner,p_action:'shadow_check',p_input:{grant_id,job_id:job}}]);
 const session=setup({env});expect((await session.send(body)).status).toBe(200);
 expect((await session.send({...body,authorize_typesafe:false})).status).toBe(400);
 expect((await session.send({action:'shadow_check',grant_id,job_id:job})).status).toBe(400);
 expect((await session.send({action:'shadow_revoke',grant_id,job_id:job})).status).toBe(200);
});

it('owner may revoke Jev while its rollout flag is off',async()=>{
 const x=setup();expect((await x.send({action:'shadow_revoke',grant_id:randomUUID(),job_id:job})).status).toBe(200);
 expect(x.rpc.mock.calls[0][0]).toBe('brain_jev_access');
 const denied=setup({source:'integration_token'});expect((await denied.send({action:'shadow_revoke',grant_id:randomUUID(),job_id:job})).status).toBe(403);
});

it('pending feedback is worker-only and cannot accept caller owner or cursor',async()=>{
 const x=setup({worker:true,data:{ok:true,events:[]}});
 expect((await x.send({action:'feedback_pending'})).status).toBe(200);
 expect(x.rpc.mock.calls[0]).toEqual(['brain_machine_feedback_pending',{p_user:owner,p_action:'feedback_pending',p_input:{}}]);
 for(const extra of [{user_id:owner},{cursor:'fake'},{job_id:job}])expect((await x.send({action:'feedback_pending',...extra})).status).toBe(400);
 expect((await setup().send({action:'feedback_pending'})).status).toBe(400);
});

it('feedback replay only accepts a nullable UUID cursor and worker identity',async()=>{
 const x=setup({worker:true});expect((await x.send({action:'feedback_replay',after_event_id:null})).status).toBe(200);
 expect(x.rpc.mock.calls[0][0]).toBe('brain_machine_feedback_pending');
 expect((await x.send({action:'feedback_replay',after_event_id:12})).status).toBe(400);
 expect((await setup().send({action:'feedback_replay',after_event_id:null})).status).toBe(400);
});
