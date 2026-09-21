import { beforeEach, afterEach, expect, it, vi } from 'vitest';
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: vi.fn() }));
import { resolveAuthorizedUser } from '../app/api/lib/auth/resolve-user.js';
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';
import { POST } from '../app/api/knowledge-digest-article/route.js';
import { CONTRACT, RECIPE, PROVENANCE, metadata, validateDigest, boundedJSON, generateDigest } from '../app/api/lib/knowledge/digest-artifacts.js';
const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const pins={item_id:id,revision_id:user,body_hash:'a'.repeat(64),capture_epoch:1};
const raw={oneLiner:'Core',summary:'Summary',keyPoints:['a','b','c'],outline:['a'],takeaway:'Takeaway',oneLinerCn:'核心',summaryCn:'概要',keyPointsCn:['甲','乙','丙'],outlineCn:['甲'],takeawayCn:'收获'};
const source={ok:true,body:'Authoritative original',pins,artifact:null};
let rpc, provider;
const request = (data) => new Request('http://localhost/api/knowledge-digest-article',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
const run = async data => {const response=await POST(request(data));return {status:response.status,...await response.json(),headers:response.headers};};
beforeEach(()=>{
 vi.stubEnv('OWNER_USER_ID',user);vi.stubEnv('KNOWLEDGE_DIGEST_V2','owner');vi.stubEnv('OPENAI_API_KEY','synthetic');
 resolveAuthorizedUser.mockResolvedValue({userId:user});rpc=vi.fn().mockResolvedValue({data:source});getServiceSupabase.mockReturnValue({rpc});getServiceSupabase.mockClear();
 provider=vi.fn().mockImplementation(async()=>Response.json({model:CONTRACT.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw)}}]}));vi.stubGlobal('fetch',provider);
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it('requires concrete owner, never owner fallback, before database or provider',async()=>{
 for(const userId of [null,'cccccccc-cccc-4ccc-8ccc-cccccccccccc','not-uuid']) {resolveAuthorizedUser.mockResolvedValue({userId});expect((await run({id})).status).toBe(401);}
 expect(getServiceSupabase).not.toHaveBeenCalled();expect(provider).not.toHaveBeenCalled();
});
it('rejects force, malformed UUID and oversized chunked JSON before preflight',async()=>{
 expect((await run({id,force:true})).error).toBe('DIGEST_FORCE_UNSUPPORTED');expect((await run({id:'x'})).status).toBe(400);
 const stream=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"id":"'+id+'","pad":"'));c.enqueue(new Uint8Array(5000));c.close();}});
 expect((await POST(new Request('http://local',{method:'POST',headers:{'Content-Type':'application/json'},body:stream,duplex:'half'}))).status).toBe(413);
 expect(rpc).not.toHaveBeenCalled();expect(provider).not.toHaveBeenCalled();
});
it('default-off gate prevents all repeated manual calls before DB; load is cache-only',async()=>{
 vi.stubEnv('KNOWLEDGE_DIGEST_V2','');for(let n=0;n<3;n++)expect((await run({id})).error).toBe('DIGEST_DISABLED');
 expect(rpc).not.toHaveBeenCalled();expect(provider).not.toHaveBeenCalled();
 expect((await run({id,action:'load'})).state).toBe('unavailable');expect(provider).not.toHaveBeenCalled();
});
it('schema failure, foreign account, no body, oversize and busy never call provider',async()=>{
 for(const result of [{error:{code:'42883'}},{data:{ok:false,code:'DIGEST_NOT_FOUND'}},{data:{...source,pins:null}},{data:{...source,body:''}},{data:{...source,body:'x'.repeat(65537)}}]) {
  rpc.mockResolvedValue(result);expect((await run({id})).ok).toBe(false);
 }
 rpc.mockResolvedValueOnce({data:source}).mockResolvedValueOnce({data:{ok:false,code:'DIGEST_BUSY'}});
 expect((await run({id})).error).toBe('DIGEST_BUSY');expect(provider).not.toHaveBeenCalled();
});
it('cache hit and lost publication retry do no paid work and are no-store',async()=>{
 const artifact={id,user_id:user,...pins,recipe:PROVENANCE,digest:raw};rpc.mockResolvedValue({data:{...source,artifact}});
 const result=await run({id});expect(result.cached).toBe(true);expect(result.artifact).toEqual(artifact);expect(result.headers.get('cache-control')).toContain('no-store');expect(provider).not.toHaveBeenCalled();
});
it('uses body-only fixed provider contract, claims first, then publishes exact pins/token',async()=>{
 const token=user;rpc.mockResolvedValueOnce({data:source}).mockResolvedValueOnce({data:{ok:true,token,pins}}).mockResolvedValueOnce({data:{ok:true,pins,artifact:{id,user_id:user,...pins,recipe:PROVENANCE,digest:{...raw,...metadata(source.body)}}}});
 expect((await run({id})).state).toBe('current');expect(rpc.mock.calls.map(c=>c[1].p_action)).toEqual(['load','claim','publish']);
 expect(rpc.mock.calls[2][1]).toMatchObject({p_pins:pins,p_token:token,p_digest:{...raw,...metadata(source.body)}});
 const [url,options]=provider.mock.calls[0];expect(url).toBe('https://api.openai.com/v1/chat/completions');const payload=JSON.parse(options.body);
 expect(payload.model).toBe(CONTRACT.model);expect(payload.messages[1].content).toBe(source.body);expect(RECIPE).toContain('digest-v2:');
});
it('rejects malformed/blank/oversized/extra/missing/bilingual mismatched output',async()=>{
 for(const value of [null,[],{...raw,summary:' '},{...raw,oneLiner:'x'.repeat(401)},{...raw,extra:'x'},{...raw,keyPointsCn:['a']},{...raw,summaryCn:undefined}]) expect(()=>validateDigest(value,'en')).toThrow();
 rpc.mockResolvedValueOnce({data:source}).mockResolvedValueOnce({data:{ok:true,token:user,pins}});
 provider.mockResolvedValue(Response.json({model:CONTRACT.model,choices:[{finish_reason:'stop',message:{content:'{}'}}]}));
 expect((await run({id})).status).toBe(502);expect(rpc).toHaveBeenCalledTimes(2);
});
it('timeout/abort covers a stalled body, and chunked provider envelope is bounded',async()=>{
 const controller=new AbortController();const stream=new ReadableStream({start(){}});
 const pending=boundedJSON(stream,100,controller.signal);controller.abort();await expect(pending).rejects.toThrow('DIGEST_CANCELLED');
 vi.useFakeTimers();const stalled=generateDigest('original',null,async()=>new Response(new ReadableStream({start(){}})));
 const assertion=expect(stalled).rejects.toMatchObject({status:504});await vi.advanceTimersByTimeAsync(45001);await assertion;vi.useRealTimers();
 const chunks=new ReadableStream({start(c){c.enqueue(new Uint8Array(70000));c.enqueue(new Uint8Array(70000));c.close();}});
 await expect(generateDigest('original',null,async()=>new Response(chunks))).rejects.toThrow('DIGEST_TOO_LARGE');
});
it('rejects actual model drift and truncated provider completion',async()=>{
 for(const patch of [{model:'different'},{choices:[{finish_reason:'length',message:{content:JSON.stringify(raw)}}]}]) {
 await expect(generateDigest('original',null,async()=>Response.json({model:CONTRACT.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw)}}],...patch}))).rejects.toThrow();
 }
});

it('bounds full source input and metadata in code points, including Chinese and emoji',()=>{
 expect(metadata('中文　正文')).toEqual({lang:'zh',charCount:4,readMinutes:1});
 expect(metadata('a😀 b')).toEqual({lang:'en',charCount:3,readMinutes:1});
 const zh={oneLiner:'核心',summary:'摘要',keyPoints:['甲','乙','丙'],outline:['首段'],takeaway:'收获'};
 expect(validateDigest(zh,'zh')).toEqual(zh);expect(()=>validateDigest({...zh,summary:'\0'},'zh')).toThrow();
});

it('rejects invalid actions and absent provider configuration before a lease or paid work',async()=>{
 for(const action of [null,0,false,'',{},[]]) expect((await run({id,action})).status).toBe(400);
 expect(rpc).not.toHaveBeenCalled();vi.stubEnv('OPENAI_API_KEY','');
 expect((await run({id})).error).toBe('DIGEST_PROVIDER_UNAVAILABLE');expect(rpc.mock.calls.map(c=>c[1].p_action)).toEqual(['load']);expect(provider).not.toHaveBeenCalled();
});
it('rejects stale reader generation pins before a lease or provider dispatch',async()=>{
 expect((await run({id,source_revision:{...pins,revision_id:id}})).error).toBe('DIGEST_SOURCE_CONFLICT');
 expect(rpc.mock.calls.map(c=>c[1].p_action)).toEqual(['load']);expect(provider).not.toHaveBeenCalled();
});

it('rejects cross-site/simple paid requests before database or provider work',async()=>{
 for(const headers of [{'Content-Type':'text/plain'},{'Content-Type':'application/json',Origin:'https://other.test'},{'Content-Type':'application/json','Sec-Fetch-Site':'cross-site'}]) {
 const result=await POST(new Request('http://localhost/api/knowledge-digest-article',{method:'POST',headers,body:JSON.stringify({id})}));expect([403,415]).toContain(result.status);
 }
 expect(rpc).not.toHaveBeenCalled();expect(provider).not.toHaveBeenCalled();
});
