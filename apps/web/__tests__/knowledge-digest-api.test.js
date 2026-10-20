import { beforeEach, afterEach, expect, it, vi } from 'vitest';
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: vi.fn() }));
// The route's access gate (the `digest` grant) is covered by owner-route-feature-gates.test.js; here
// only the test user holds it, without a has_feature RPC in the digest RPC sequences.
vi.mock('../app/api/lib/auth/feature-flag.js', async (importOriginal) => ({
  ...(await importOriginal()),
  featureGranted: vi.fn(async (feature, userId) => feature === 'digest' && userId === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
}));
import { resolveAuthorizedUser } from '../app/api/lib/auth/resolve-user.js';
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';
import { POST } from '../app/api/knowledge-digest-article/route.js';
import { metadata, validateDigest, boundedJSON, generateDigest } from '../app/api/lib/knowledge/digest-artifacts.js';
import { resolveTask } from '../app/api/lib/llm/client.js';
import { SEED_DIGEST_CONTRACT as CONTRACT, SEED_DIGEST_PROVENANCE as PROVENANCE } from './helpers/seed-contracts.js';
const RECIPE = PROVENANCE.recipe_version;
const digestSnapshot = async (o = {}) => { const s = await resolveTask('digest'); return Object.freeze({ ...s, ...o, attempts: s.attempts.map(a => ({ ...a, ...(o.attempt || {}) })) }); };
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
it('requires a concrete user holding the digest grant, never owner fallback, before database or provider',async()=>{
 for(const userId of [null,'not-uuid']) {resolveAuthorizedUser.mockResolvedValue({userId});expect((await run({id})).status).toBe(401);}
 resolveAuthorizedUser.mockResolvedValue({userId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'});expect(await run({id})).toMatchObject({status:403,error:'DIGEST_FORBIDDEN'});
 expect(getServiceSupabase).not.toHaveBeenCalled();expect(provider).not.toHaveBeenCalled();
});
it('rejects force, malformed UUID and oversized chunked JSON before preflight',async()=>{
 expect((await run({id,force:true})).error).toBe('DIGEST_FORCE_UNSUPPORTED');expect((await run({id:'x'})).status).toBe(400);
 const stream=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"id":"'+id+'","pad":"'));c.enqueue(new Uint8Array(5000));c.close();}});
 expect((await POST(new Request('http://local',{method:'POST',headers:{'Content-Type':'application/json'},body:stream,duplex:'half'}))).status).toBe(413);
 expect(rpc).not.toHaveBeenCalled();expect(provider).not.toHaveBeenCalled();
});
it('default-off gate prevents all repeated manual calls before DB; load is cache-only',async()=>{
 // Unset/empty stays off: generation spends money (KNOWLEDGE_DIGEST_V2 has no grant_fallback).
 vi.stubEnv('KNOWLEDGE_DIGEST_V2','');resolveAuthorizedUser.mockClear();
 for(let n=0;n<3;n++)expect((await run({id})).error).toBe('DIGEST_DISABLED');
 expect(resolveAuthorizedUser).toHaveBeenCalledTimes(3); // the requests really ran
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
 // Real 1 s attempt timeout: AbortSignal.timeout is not driven by fake timers.
 vi.stubGlobal('fetch',async()=>new Response(new ReadableStream({start(){}})));
 await expect(generateDigest('original',null,await digestSnapshot({deadline_ms:1500,attempt:{attempt_timeout_ms:1000}}))).rejects.toMatchObject({status:504});
 const chunks=new ReadableStream({start(c){c.enqueue(new Uint8Array(70000));c.enqueue(new Uint8Array(70000));c.close();}});
 vi.stubGlobal('fetch',async()=>new Response(chunks));
 await expect(generateDigest('original',null,await digestSnapshot())).rejects.toThrow('DIGEST_TOO_LARGE');
});
it('rejects actual model drift and truncated provider completion',async()=>{
 for(const patch of [{model:'different'},{choices:[{finish_reason:'length',message:{content:JSON.stringify(raw)}}]}]) {
 vi.stubGlobal('fetch',async()=>Response.json({model:CONTRACT.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw)}}],...patch}));
 await expect(generateDigest('original',null,await digestSnapshot())).rejects.toThrow();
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

it('keeps the claim-time provenance for publication even if the configuration changes mid-request',async()=>{
 const { __setConfigLoaderForTests, invalidateConfigCache } = await import('../app/api/lib/llm/config.js');
 const { SEED } = await import('../app/api/lib/llm/seed.js');
 const changed = structuredClone(SEED); changed.tasks.digest.temperature = 0.1;
 rpc.mockResolvedValueOnce({data:source}).mockImplementationOnce(async()=>{ __setConfigLoaderForTests(async()=>({version:2,config:changed})); invalidateConfigCache(); return {data:{ok:true,token:user,pins}}; })
  .mockResolvedValueOnce({data:{ok:true,pins,artifact:{id,user_id:user,...pins,recipe:PROVENANCE,digest:{...raw,...metadata(source.body)}}}});
 try {
  expect((await run({id})).state).toBe('current');
  expect(rpc.mock.calls.map(c=>c[1].p_recipe)).toEqual([PROVENANCE,PROVENANCE,PROVENANCE]);
  expect(JSON.parse(provider.mock.calls[0][1].body).temperature).toBe(0.3);
 } finally { __setConfigLoaderForTests(async()=>({version:1,config:structuredClone(SEED)})); }
});
it('a different response model is DIGEST_PROVIDER_INVALID (502) and nothing is published',async()=>{
 rpc.mockResolvedValueOnce({data:source}).mockResolvedValueOnce({data:{ok:true,token:user,pins}});
 provider.mockImplementation(async()=>Response.json({model:'gpt-4o-mini',choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw)}}]}));
 const r=await run({id});expect([r.status,r.error]).toEqual([502,'DIGEST_PROVIDER_INVALID']);expect(rpc).toHaveBeenCalledTimes(2);
});
it('without a provider key generation is 503 after one cache-only load',async()=>{
 vi.stubEnv('OPENAI_API_KEY','');
 const r=await run({id});expect([r.status,r.error]).toEqual([503,'DIGEST_PROVIDER_UNAVAILABLE']);
 expect(rpc.mock.calls.map(c=>c[1].p_action)).toEqual(['load']);expect(provider).not.toHaveBeenCalled();
});
