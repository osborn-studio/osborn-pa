// Brain model reporting (knowledge loop item 10): the cloud worker reports its configured model on
// claim, and PA's new analysis jobs use the reported model. Switching the model is an operator step
// on the Brain host; PA never chooses it.
import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createHandler} from '../app/api/lib/brain-cloud/http.js';
import {currentBrainModel} from '../app/api/lib/brain-cloud/model.js';
import {autoAnalyzeSaved} from '../app/api/lib/brain-cloud/auto-analysis.js';
const owner=randomUUID(),saved=randomUUID(),token='private-worker-token-'.repeat(3);
const config={BRAIN_MACHINE_ENABLED:'owner',OWNER_USER_ID:owner,BRAIN_MACHINE_WORKER_TOKEN:token,INBOX_TOKEN:'public',INTEGRATION_TOKEN:'integration'};
const pins={saved_id:saved,item_id:randomUUID(),revision_id:randomUUID(),body_hash:'a'.repeat(64),capture_epoch:1,workspace_id:null};
function setup({worker=false,replies={}}={}){
 const rpc=vi.fn(async(name,{p_action})=>{const r=replies[`${name}:${p_action}`];if(r instanceof Error)return {data:null,error:{message:'x'}};return {data:r??{ok:true}};});
 const client={rpc:async(name,args)=>name==='brain_worker_principal_count'?{data:{ok:true,count:0}}:rpc(name,args)};
 const handler=createHandler({worker,env:()=>config,authenticate:async()=>({userId:owner,source:'session'}),supabase:()=>client});
 return {rpc,send:body=>handler(new Request('https://pa.test/api/test',{method:'POST',headers:{'content-type':'application/json',...(worker?{authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)}))};
}

it('records the model a worker reports on claim and claims without it',async()=>{
 const x=setup({worker:true}),request_id=randomUUID();
 expect((await x.send({action:'claim',request_id,model:'deepseek-v4-pro'})).status).toBe(200);
 expect(x.rpc.mock.calls).toEqual([
  ['brain_machine_model',{p_user:owner,p_action:'report',p_input:{model:'deepseek-v4-pro'}}],
  ['brain_machine_access',{p_user:owner,p_action:'claim',p_input:{request_id}}],
 ]);
});

it('still accepts a claim without a model (older workers) and rejects unknown models',async()=>{
 const x=setup({worker:true}),request_id=randomUUID();
 expect((await x.send({action:'claim',request_id})).status).toBe(200);
 expect(x.rpc.mock.calls.map(c=>c[0])).toEqual(['brain_machine_access']);
 const y=setup({worker:true});
 for(const model of ['gpt-x',null,1])expect((await y.send({action:'claim',request_id,model})).status).toBe(400);
 expect(y.rpc).not.toHaveBeenCalled();
});

it('a failed model report never blocks the claim',async()=>{
 const x=setup({worker:true,replies:{'brain_machine_model:report':new Error()}});
 expect((await x.send({action:'claim',request_id:randomUUID(),model:'deepseek-flash'})).status).toBe(200);
 expect(x.rpc.mock.calls.at(-1)[1].p_action).toBe('claim');
});

it('a Reader enqueue with model "auto" uses the model Brain reported',async()=>{
 const x=setup({replies:{'brain_machine_model:get':{ok:true,model:'deepseek-v4-pro',reported:true}}});
 const body={action:'enqueue',saved_id:saved,pins,model:'auto',authorize_external_processing:true,authorization_id:randomUUID()};
 expect((await x.send(body)).status).toBe(200);
 const {action:_,...input}=body;
 expect(x.rpc.mock.calls.at(-1)).toEqual(['brain_machine_access',{p_user:owner,p_action:'enqueue',p_input:{...input,model:'deepseek-v4-pro'}}]);
 // An explicit allow-listed model passes through unchanged.
 const y=setup();await y.send({...body,model:'deepseek-flash'});
 expect(y.rpc.mock.calls.map(c=>c[0])).toEqual(['brain_machine_access']);expect(y.rpc.mock.calls[0][1].p_input.model).toBe('deepseek-flash');
});

it('currentBrainModel falls back to deepseek-flash when the report is unavailable',async()=>{
 expect(await currentBrainModel({rpc:async()=>({data:{ok:true,model:'deepseek-v4-pro',reported:true}})},owner)).toBe('deepseek-v4-pro');
 expect(await currentBrainModel({rpc:async()=>({data:null,error:{}})},owner)).toBe('deepseek-flash');
 expect(await currentBrainModel({rpc:async()=>({data:{ok:true,model:'gpt-x'}})},owner)).toBe('deepseek-flash');
 expect(await currentBrainModel({rpc:async()=>{throw new Error();}},owner)).toBe('deepseek-flash');
});

it('auto-analysis enqueues with the model Brain reported',async()=>{
 const rpc=vi.fn(async(name,{p_action})=>({data:name==='brain_machine_model'?{ok:true,model:'deepseek-v4-pro',reported:true}:p_action==='source'?{ok:true,pins}:{ok:true,job:{id:'j'}},error:null}));
 expect(await autoAnalyzeSaved({db:{rpc},userId:owner,savedId:saved})).toEqual({state:'queued',job_id:'j'});
 expect(rpc.mock.calls.find(c=>c[1].p_action==='enqueue')[1].p_input.model).toBe('deepseek-v4-pro');
});

it('a retried "auto" enqueue keeps the model of its existing authorization after a switch',async()=>{
 const authorization_id=randomUUID();
 const rpc=vi.fn(async(name,{p_action,p_input})=>({data:name==='brain_machine_model'?{ok:true,model:p_input.authorization_id===authorization_id?'deepseek-flash':'deepseek-v4-pro',reported:true}:{ok:true}}));
 const handler=createHandler({worker:false,env:()=>config,authenticate:async()=>({userId:owner,source:'session'}),supabase:()=>({rpc})});
 const body={action:'enqueue',saved_id:saved,pins,model:'auto',authorize_external_processing:true,authorization_id};
 await handler(new Request('https://pa.test/api/test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
 expect(rpc.mock.calls[0]).toEqual(['brain_machine_model',{p_user:owner,p_action:'get',p_input:{authorization_id}}]);
 expect(rpc.mock.calls.at(-1)[1].p_input.model).toBe('deepseek-flash');
});
