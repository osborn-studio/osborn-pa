import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createPersonalHandler,validNote} from '../app/api/lib/knowledge/personal-notes.js';
const user=randomUUID(),id=randomUUID();
const body=()=>({event_id:randomUUID(),expected_revision:0,keywords:['合成'],note:'自己的判断',judgment:'verify'});
const req=(v,origin='https://pa.test')=>new Request(`https://pa.test/api/knowledge-personal?id=${id}`,{method:v?'PUT':'GET',headers:{origin,'Content-Type':'application/json'},body:v?JSON.stringify(v):undefined});
it('requires session, same origin and exact owner-bound fields',async()=>{
 const rpc=vi.fn(async()=>({data:{ok:true}}));
 const h=opts=>createPersonalHandler({authenticate:async()=>({userId:user,source:'session'}),database:()=>({rpc}),...opts});
 expect((await h({authenticate:async()=>({userId:user,source:'integration_token'})})(req())).status).toBe(401);
 expect((await h()(req(body(),'https://evil.test'))).status).toBe(403);
 expect((await h()(req({...body(),user_id:randomUUID()}))).status).toBe(400);
 expect(rpc).not.toHaveBeenCalled();const b=body();expect((await h()(req(b))).status).toBe(200);
 expect(rpc.mock.calls[0][1]).toEqual({p_user:user,p_saved:id,p_command:b});
});
it('bounds and validates inputs without conflating missing judgment with useful',()=>{
 expect(validNote(body())).toBe(true);
 for(const patch of [{note:'\u0000'},{note:'\ud800'},{keywords:['\udfff']},{note:'x'.repeat(4001)},{keywords:['a','a']},{keywords:[' ']},{keywords:Array(13).fill('a')},{judgment:true},{expected_revision:'0'},{event_id:null}])expect(validNote({...body(),...patch})).toBe(false);
});
it('reports concurrency and unavailable schema without leaking database errors',async()=>{
 for(const [message,status,code] of [['VERSION_CONFLICT',409,'VERSION_CONFLICT'],['NOT_FOUND',404,'NOT_FOUND'],['secret SQL',503,'NOTES_UNAVAILABLE']]){
  const h=createPersonalHandler({authenticate:async()=>({userId:user,source:'session'}),database:()=>({rpc:async()=>({error:{message}})})});
  const r=await h(req(body()));expect(r.status).toBe(status);expect(await r.json()).toEqual({ok:false,code});expect(r.headers.get('cache-control')).toContain('no-store');
 }
});
