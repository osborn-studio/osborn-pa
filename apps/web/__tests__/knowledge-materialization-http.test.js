import {createHash,randomBytes} from 'node:crypto';
import {beforeEach,expect,it,vi} from 'vitest';
import {createMaterializationHandler} from '../app/api/lib/knowledge/materialization-http.js';
const user='11111111-1111-4111-8111-111111111111',device='22222222-2222-4222-8222-222222222222',item='33333333-3333-4333-8333-333333333333';
const token=randomBytes(32).toString('base64url');
let env,rpc,handler;
const clock=1800000000000;
beforeEach(()=>{
 env={PA_MATERIALIZER_ENABLED:'owner',OWNER_USER_ID:user,PA_MATERIALIZER_DEVICE_ID:device,PA_MATERIALIZER_EPOCH:'1',PA_MATERIALIZER_TOKEN_SHA256:createHash('sha256').update(token).digest('hex'),PA_MATERIALIZER_NOT_BEFORE:String(clock/1000-10),PA_MATERIALIZER_EXPIRES_AT:String(clock/1000+60)};
 rpc=vi.fn(async()=>({data:[item],error:null}));
 handler=createMaterializationHandler({env:()=>env,rpc,now:()=>clock});
});
const payload=(operation='list',params={p_user:user,p_epoch:1,p_after:null,p_limit:25})=>({version:1,operation,params});
const request=(body=payload(),headers={})=>new Request('https://pa.example/api/knowledge-materialization',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`,...headers},body:typeof body==='string'?body:JSON.stringify(body)});
it('lists with a server-owned scope and no-store response',async()=>{
 const response=await handler(request());expect(response.status).toBe(200);expect(await response.json()).toEqual([item]);
 expect(response.headers.get('cache-control')).toContain('no-store');
 expect(rpc).toHaveBeenCalledExactlyOnceWith('knowledge_materialization_device_access',{p_token_hash:env.PA_MATERIALIZER_TOKEN_SHA256,p_operation:'list',p_params:{p_user:user,p_epoch:1,p_after:null,p_limit:25}});
});
it.each(['snapshot','ack'])('dispatches only the allowed %s RPC',async operation=>{
 const params={p_user:user,p_epoch:1,p_item:item,...(operation==='ack'?{p_device:device,p_snapshot_token:'a'.repeat(64),p_document_hash:'b'.repeat(64)}:{})};
 expect((await handler(request(payload(operation,params)))).status).toBe(200);
 expect(rpc).toHaveBeenCalledExactlyOnceWith('knowledge_materialization_device_access',{p_token_hash:env.PA_MATERIALIZER_TOKEN_SHA256,p_operation:operation,p_params:params});
});
it.each([
 ['PA_MATERIALIZER_ENABLED',''],['OWNER_USER_ID','bad'],['PA_MATERIALIZER_DEVICE_ID','bad'],['PA_MATERIALIZER_EPOCH','1.0'],['PA_MATERIALIZER_TOKEN_SHA256','bad'],
 ['PA_MATERIALIZER_NOT_BEFORE',String(clock/1000+1)],['PA_MATERIALIZER_EXPIRES_AT',String(clock/1000)],['PA_MATERIALIZER_EXPIRES_AT',String(clock/1000-10+7776001)],
])('fails closed for %s=%s',async(key,value)=>{
 env[key]=value;expect((await handler(request())).status).toBe(503);expect(rpc).not.toHaveBeenCalled();
});
it.each([{authorization:'Bearer wrong'},{authorization:''},{origin:'https://pa.example'},{origin:'null'}])('rejects untrusted entry before body reading',async headers=>{
 expect((await handler(request('invalid JSON',headers))).status).toBe(401);expect(rpc).not.toHaveBeenCalled();
});
it.each([{p_user:device},{p_epoch:2},{p_epoch:'1'}])('rejects scope substitution %j',async override=>{
 expect((await handler(request(payload('list',{...payload().params,...override})))).status).toBe(403);expect(rpc).not.toHaveBeenCalled();
});
it('rejects a different device on acknowledgment',async()=>{
 expect((await handler(request(payload('ack',{p_user:user,p_epoch:1,p_device:item,p_item:item,p_snapshot_token:'a'.repeat(64),p_document_hash:'b'.repeat(64)})))).status).toBe(403);expect(rpc).not.toHaveBeenCalled();
});
it.each([
 {...payload(),extra:true},{...payload(),version:2},{...payload(),operation:'__proto__'},
 {...payload(),operation:'pa_lh_access'},{...payload(),operation:['list']},{...payload(),operation:['ack']},payload('list',{...payload().params,p_limit:101}),
 payload('list',{...payload().params,p_limit:0}),payload('list',{...payload().params,p_after:'bad'}),
 payload('list',{...payload().params,p_device:device}),payload('snapshot',{p_user:user,p_epoch:1,p_item:'bad'}),
 payload('ack',{p_user:user,p_epoch:1,p_device:device,p_item:item,p_snapshot_token:'bad',p_document_hash:'a'.repeat(64)}),
])('rejects invalid contract %j',async body=>{expect((await handler(request(body))).status).toBe(400);expect(rpc).not.toHaveBeenCalled();});
it('rejects duplicate keys and excessive bodies',async()=>{
 expect((await handler(request(JSON.stringify(payload()).replace('"operation":"list"','"operation":"list","operation":"list"')))).status).toBe(400);
 expect((await handler(request(' '.repeat(32769)))).status).toBe(413);expect(rpc).not.toHaveBeenCalled();
});
it('rechecks expiry after reading a body',async()=>{
 const now=vi.fn().mockReturnValueOnce(clock).mockReturnValue(clock+61000);
 handler=createMaterializationHandler({env:()=>env,rpc,now});
 expect((await handler(request())).status).toBe(401);expect(rpc).not.toHaveBeenCalled();
});
it('preserves only allowlisted database errors',async()=>{
 rpc.mockResolvedValueOnce({error:{message:'MATERIALIZATION_EPOCH_CHANGED'}}).mockResolvedValueOnce({error:{message:'private detail'}});
 expect(await (await handler(request())).json()).toEqual({message:'MATERIALIZATION_EPOCH_CHANGED'});
 expect(await (await handler(request())).json()).toEqual({message:'MATERIALIZATION_TRANSPORT_UNAVAILABLE'});
});

it('does not leak thrown errors or classify transport failures as missing documents',async()=>{
 rpc.mockRejectedValue(new Error('private connection detail'));
 const response=await handler(request());expect(response.status).toBe(503);
 expect(await response.json()).toEqual({message:'MATERIALIZATION_TRANSPORT_UNAVAILABLE'});
});

it('bounds serialized snapshot responses before emitting content',async()=>{
 rpc.mockResolvedValue({data:{markdown:'x'.repeat(4*1024*1024)},error:null});
 const response=await handler(request());expect(response.status).toBe(503);
 expect(await response.json()).toEqual({message:'MATERIALIZATION_RESPONSE_TOO_LARGE'});
});

it('accepts the same lowercase UUID shape as PostgreSQL and Python',async()=>{
 const legacy='12345678-1234-0000-0000-123456789abc';
 expect((await handler(request(payload('snapshot',{p_user:user,p_epoch:1,p_item:legacy})))).status).toBe(200);
 expect(rpc.mock.calls[0][1].p_params.p_item).toBe(legacy);
});

// 2026-10-06: long-lived (<=90 day) device grants, the device-scoped pending scan, list pages of 100.
it('accepts a 90-day window and lists up to 100 ids per page',async()=>{
 env.PA_MATERIALIZER_EXPIRES_AT=String(clock/1000-10+7776000);
 expect((await handler(request(payload('list',{...payload().params,p_limit:100})))).status).toBe(200);
});
it('dispatches the pending scan only for the granted device',async()=>{
 const params={p_user:user,p_epoch:1,p_device:device,p_after:null,p_limit:100};
 expect((await handler(request(payload('list_pending',params)))).status).toBe(200);
 expect(rpc).toHaveBeenCalledExactlyOnceWith('knowledge_materialization_device_access',{p_token_hash:env.PA_MATERIALIZER_TOKEN_SHA256,p_operation:'list_pending',p_params:params});
 rpc.mockClear();
 expect((await handler(request(payload('list_pending',{...params,p_device:item})))).status).toBe(403);
 expect((await handler(request(payload('list_pending',{p_user:user,p_epoch:1,p_after:null,p_limit:10})))).status).toBe(400);
 expect((await handler(request(payload('list_pending',{...params,p_limit:101})))).status).toBe(400);
 expect(rpc).not.toHaveBeenCalled();
});
it('reports a revoked or expired database grant with its fixed code',async()=>{
 rpc.mockResolvedValueOnce({error:{message:'MATERIALIZATION_GRANT_INACTIVE'}});
 expect(await (await handler(request())).json()).toEqual({message:'MATERIALIZATION_GRANT_INACTIVE'});
});
