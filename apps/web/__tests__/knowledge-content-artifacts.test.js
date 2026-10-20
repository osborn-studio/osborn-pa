import {createHash} from 'node:crypto';
import { SEED_TRANSLATION_RECIPE as TRANSLATION_RECIPE, seedTranslationPromptHash as translationPromptHash } from './helpers/seed-contracts.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ getServiceSupabase:vi.fn(), resolveAuthorizedUser:vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({getServiceSupabase:mocks.getServiceSupabase}));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({resolveAuthorizedUser:mocks.resolveAuthorizedUser}));
import { GET } from '../app/api/knowledge-content/route.js';
const ID='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', USER='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
let sb, article, source;
const request = id => new Request(`http://localhost/api/knowledge-content?id=${id || ID}`);
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("BRAIN_MACHINE_ENABLED", "off");
  vi.stubEnv("OWNER_USER_ID", USER);
  vi.stubEnv("KNOWLEDGE_READER_V2", "owner");
  mocks.resolveAuthorizedUser.mockResolvedValue({userId:USER});
  article={id:ID,user_id:USER,content:'Original',title:'Title'};
  source={ok:true,item_id:ID,revision_id:ID,body_hash:'a'.repeat(64),capture_epoch:1,body:'Pinned original',original:{...article,content:'Pinned original'},artifacts:[{id:ID,item_id:ID,revision_id:ID,body_hash:'a'.repeat(64),target_language:'zh',recipe_version:TRANSLATION_RECIPE,provider:'openai',model:'gpt-4o-mini',prompt_hash:translationPromptHash('zh'),bilingual_body:'Bilingual'}]};
  sb={from:vi.fn(()=>sb),select:vi.fn(()=>sb),eq:vi.fn(()=>sb),single:vi.fn(async()=>({data:article})),rpc:vi.fn(async()=>({data:source}))};
  mocks.getServiceSupabase.mockReturnValue(sb);
});
describe('legacy content with source-bound translations',()=>{
  it('returns original and artifacts from the same final locked snapshot',async()=>{
    const body=await (await GET(request())).json();
    expect(body.user_id).toBe(USER);expect(body.content).toBe('Pinned original');expect(body.translations[0].bilingual_body).toBe('Bilingual');
    expect(body.source_revision.revision_id).toBe(ID);expect(sb.eq).toHaveBeenCalledWith('user_id',USER);
  });
  it.each([{error:{code:'PGRST202'}},{data:{ok:false,code:'CANONICAL_IMPORT_REQUIRED'}},{data:{ok:false,code:'TRANSLATION_SOURCE_CONFLICT'}}])('keeps original readable without usable artifacts: %j',async result=>{
    sb.rpc.mockResolvedValue(result);
    const response=await GET(request());const body=await response.json();
    expect(response.status).toBe(200);expect(body.content).toBe('Original');expect(body.translations).toEqual([]);expect(body.source_revision).toBeNull();
  });
  it('does not return a stale original when preflight finds deletion or ownership loss',async()=>{
    sb.rpc.mockResolvedValue({data:{ok:false,code:'TRANSLATION_NOT_FOUND'}});
    expect((await GET(request())).status).toBe(404);
  });
  it('rejects missing identity before reads',async()=>{
    mocks.resolveAuthorizedUser.mockResolvedValue({userId:null});
    expect((await GET(request())).status).toBe(401);expect(sb.from).not.toHaveBeenCalled();
  });
  it('rejects invalid ids',async()=>{
    expect((await GET(request('bad'))).status).toBe(400);expect(sb.from).not.toHaveBeenCalled();
  });
});
it.each(['42883','42P01','PGRST202','42501','55P03','57014','XX000'])('classifies additive RPC failure %s without exposing details',async code=>{
  const log=vi.spyOn(console,'error').mockImplementation(()=>{});
  sb.rpc.mockResolvedValue({error:{code,message:'private SQL and credentials'}});
  const body=await (await GET(request())).json();
  expect(body.content).toBe('Original');expect(body.translation_status).toBe('unavailable');
  expect(JSON.stringify(body)).not.toContain('private');
  if(['42883','42P01','PGRST202'].includes(code)) expect(log).not.toHaveBeenCalled();
  else expect(log).toHaveBeenCalledWith('[knowledge-content] translation',code);
  log.mockRestore();
});
it.each(['provider','model','prompt_hash','target_language','body_hash','recipe_version'])('filters incompatible cached %s',async field=>{
  source.artifacts[0][field]='wrong';
  const body=await (await GET(request())).json();expect(body.translations).toEqual([]);
  expect(body.source_revision.target_language).toBe('zh');
});

it('normalizes accepted uppercase UUID before source snapshot comparison', async () => {
  const body = await (await GET(request(ID.toUpperCase()))).json();
  expect(body.translation_status).toBe('available');
  expect(body.translations).toHaveLength(1);
  expect(sb.eq).toHaveBeenCalledWith('id', ID);
});
it.each([false, true])('retains the structured digest with unavailable schema=%s', async unavailable => {
  const digest = { oneLiner: 'Structured overview', keyPoints: ['Point one'] };
  article.digest = digest; source.original.digest = digest;
  if (unavailable) sb.rpc.mockResolvedValue({ error: { code: 'PGRST202' } });
  const body = await (await GET(request())).json();
  expect(body.digest).toEqual(digest);
});

it('returns exact canonical body for a new capture without mutating its legacy placeholder',async()=>{
 vi.stubEnv('BRAIN_MACHINE_ENABLED','owner');
 const body='Exact canonical 原文\r\n😀';
 const pins={saved_id:ID,item_id:ID,revision_id:ID,body_hash:createHash('sha256').update(body).digest('hex'),capture_epoch:1,workspace_id:null};
 article.content='Legacy capture placeholder';
 sb.rpc.mockImplementation(async name=>name==='brain_machine_access'?{data:{ok:true,body,pins,content_status:'canonical',eligible:true}}:{error:{code:'PGRST202'}});
 const result=await (await GET(request())).json();
 expect(result.content).toBe(body);expect(result.source_revision).toEqual(pins);expect(result.translations).toEqual([]);
 expect(article.content).toBe('Legacy capture placeholder');
 expect(sb.rpc).toHaveBeenCalledWith('brain_machine_access',{p_user:USER,p_action:'reader_source',p_input:{saved_id:ID}});
});

it('canonical reader failure never presents a legacy placeholder as original',async()=>{
 vi.stubEnv('BRAIN_MACHINE_ENABLED','owner');article.content='Legacy placeholder';
 sb.rpc.mockResolvedValue({error:{code:'55P03'}});
 const log=vi.spyOn(console,'error').mockImplementation(()=>{});
 const response=await GET(request()),result=await response.json();log.mockRestore();
 expect(result.content).toBeNull();expect(result.content_status).toBe('canonical_unavailable');
 expect(response.headers.get('cache-control')).toBe('private, no-store');
 expect(article.content).toBe('Legacy placeholder');
});

// Off-page reader links obtain action metadata from the same authorized snapshot.
it.each([false, true])('returns source links and mutation revision for off-page selection (legacy=%s)', async legacy => {
  const fields={id:ID,read_at:'2026-09-22',url:'https://example.org/source',created_at:'2026-09-24',source_name:'Source',author:'Author',starred_at:'2026-09-23',bridge_revision:7};
  Object.assign(article,fields);Object.assign(source.original,fields);
  if(legacy)sb.rpc.mockResolvedValue({error:{code:'PGRST202'}});
  const response=await GET(request());const body=await response.json();
  expect(body).toMatchObject(fields);expect(body.source).toBe(fields.url);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
});
describe('translation reader without a provider key (PA configurable LLM, L2)',()=>{
  it('still returns the matching stored translation and uses the seed recipe',async()=>{
    vi.stubEnv('OPENAI_API_KEY','');
    const body=await (await GET(request())).json();
    expect(body.translations[0].bilingual_body).toBe('Bilingual');
    expect(sb.rpc).toHaveBeenCalledWith('knowledge_translation_preflight',expect.objectContaining({p_recipe:TRANSLATION_RECIPE}));
  });
});
