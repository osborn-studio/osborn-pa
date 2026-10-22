import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {validateAction} from '../app/api/lib/brain-reading/actions.js';
import {createHandler} from '../app/api/lib/brain-reading/http.js';
const owner=randomUUID();
const input=()=>({operation:'save',epoch:1,runtime_generation:1,action_id:randomUUID(),request_id:randomUUID(),expected_revision:0,plan_id:randomUUID(),canonical_id:randomUUID(),text:'查阅公司财报',status:'draft'});
it('accepts explicit actions only, strict bounded text, pinned identities and CAS',()=>{
 for(const value of [null,undefined,[],0])expect(()=>validateAction(value)).toThrow('INVALID_INPUT');
 expect(()=>validateAction(input())).not.toThrow();
 expect(()=>validateAction({operation:'list',epoch:1,runtime_generation:1})).not.toThrow();
 const deletion={operation:'delete',epoch:1,runtime_generation:1,action_id:randomUUID(),request_id:randomUUID(),expected_revision:1};
 expect(()=>validateAction(deletion)).not.toThrow();
 expect(()=>validateAction({...deletion,expected_revision:0})).toThrow('INVALID_INPUT');
 expect(()=>validateAction({...deletion,text:'must not retain text in tombstone'})).toThrow('INVALID_INPUT');
 for(const patch of [{text:'a\0b'},{text:''},{text:'  '},{text:'x'.repeat(2001)},{text:'\ud800'},{status:'done'},{operation:'execute'},{expected_revision:-1},{expected_revision:0.5},{epoch:0},{plan_id:null},{canonical_id:'foreign'},{user_id:owner},{accepted_at:'2026-09-25'}])expect(()=>validateAction({...input(),...patch})).toThrow('INVALID_INPUT');
});
it('actions require owner session, same origin and enabled reading',async()=>{
 let source='session',enabled='owner',called=0,seen;
 const handler=createHandler({env:()=>({OWNER_USER_ID:owner,BRAIN_READING_ENABLED:enabled}),authenticate:async()=>({userId:owner,source}),hasFeature:async()=>true,service:()=>({actions:async(user,value)=>{called++;seen={user,value};return {ok:true,revision:1};}})});
 const body={action:'actions',input:input()};
 const req=(origin='https://pa.test')=>new Request('https://pa.test/api/brain-reading',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)});
 expect((await handler(req())).status).toBe(200);expect(seen).toEqual({user:owner,value:body.input});
 source='integration';expect((await handler(req())).status).toBe(403);
 source='session';enabled='off';expect((await handler(req())).status).toBe(503);
 enabled='owner';expect((await handler(req('https://hostile.test'))).status).toBe(403);
 expect(called).toBe(1);
});
