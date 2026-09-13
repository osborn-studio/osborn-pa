import { describe, it, expect, vi } from 'vitest';
import { createReaderCommandHandler } from '../app/api/lib/knowledge/reader-api.js';
const item='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const event='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const body=()=>({event_uuid:event,expected_version:0,phase:'after_read',value:0});
const request=(payload=body(),origin='https://pa.example')=>new Request(`https://pa.example/api/knowledge/items/${item}/value`,{method:'PUT',headers:{'content-type':'application/json',origin},body:JSON.stringify(payload)});
const setup=(overrides={})=>{
  const rpc=vi.fn(async()=>({data:{value:0,row_version:1},error:null}));
  const handler=createReaderCommandHandler('value',{enabled:()=>true,resolveUser:async()=>({userId:'owner',source:'session'}),getDatabase:()=>({rpc}),...overrides});
  return {handler,rpc};
};
describe('scoped reader command APIs',()=>{
  it('is dark by default and rejects anonymous or cross-origin requests',async()=>{
    expect((await setup({enabled:()=>false}).handler(request(),item)).status).toBe(404);
    expect((await setup({resolveUser:async()=>({userId:null})}).handler(request(),item)).status).toBe(401);
    const {handler,rpc}=setup(); expect((await handler(request(body(),'https://evil.example'),item)).status).toBe(403); expect(rpc).not.toHaveBeenCalled();
  });
  it('uses authenticated identity even when request tries to supply another user',async()=>{
    const {handler,rpc}=setup(); const response=await handler(request({...body(),user_id:'victim'}),item);
    expect(response.status).toBe(200); expect(rpc.mock.calls[0][1].p_user).toBe('owner');
    expect(rpc.mock.calls[0][1].p_payload).toEqual({phase:'after_read',value:0,reasons:[],based_on_revision_id:null});
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
  it.each([null,-1,101,1.5,'75'])('rejects invalid personal value %s',async(value)=>{
    const {handler,rpc}=setup(); expect((await handler(request({...body(),value}),item)).status).toBe(400); expect(rpc).not.toHaveBeenCalled();
  });
  it('returns safe conflicts without body or database internals',async()=>{
    const {handler,rpc}=setup(); rpc.mockResolvedValue({data:null,error:{code:'P0001',message:'VERSION_CONFLICT',details:'{"current_version":5}'}});
    const response=await handler(request(),item); const json=await response.json();
    expect(response.status).toBe(409); expect(json.error.current_version).toBe(5);
    rpc.mockResolvedValue({error:{message:'password=secret database failure'}});
    const failure=await handler(request(),item); expect(failure.status).toBe(503); expect(JSON.stringify(await failure.json())).not.toContain('secret');
  });
  it('requires explicit complete/reopen and keeps value fields out of reading commands',async()=>{
    const rpc=vi.fn(async()=>({data:{completed_at:'now',row_version:1}}));
    const handler=createReaderCommandHandler('reading',{enabled:()=>true,resolveUser:async()=>({userId:'owner',source:'session'}),getDatabase:()=>({rpc})});
    expect((await handler(request({...body(),action:'complete'}),item)).status).toBe(200);
    expect(rpc.mock.calls[0][1].p_payload).toEqual({});
    expect((await handler(request({...body(),action:'auto_complete'}),item)).status).toBe(400);
  });
});
