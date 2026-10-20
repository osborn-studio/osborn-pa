import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mock=vi.hoisted(()=>({session:vi.fn(),db:vi.fn()}));
vi.mock('../lib/supabase/server.js',()=>({getServerSupabase:async()=>({auth:{getUser:mock.session}})}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:mock.db}));
// Actual resolveAuthorizedUser, including private token/session precedence.
import { GET } from '../app/api/knowledge-content/route.js';
import { POST } from '../app/api/knowledge-translate/route.js';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';
const OWNER='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',OTHER='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
// knowledge-content: KNOWLEDGE_READER_V2=owner; knowledge-translate: the owner's `translate` grant (design §3.2).
const rpc=vi.fn(async(name,args)=>({data:name==='has_feature'&&args.p_user===OWNER&&args.p_feature==='translate',error:null}));
const nonGrantCalls=()=>rpc.mock.calls.filter(([name])=>name!=='has_feature');
beforeEach(()=>{vi.clearAllMocks();__resetFeatureCache();mock.db.mockReturnValue({rpc});vi.stubEnv('OWNER_USER_ID',OWNER);vi.stubEnv('KNOWLEDGE_READER_V2','owner');vi.stubEnv('INTEGRATION_TOKEN','private');vi.stubEnv('INBOX_TOKEN','public');vi.stubEnv('MULTI_TENANT_READS','off');mock.session.mockResolvedValue({data:{user:null}});vi.stubGlobal('fetch',vi.fn());});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
const request=token=>new Request('http://localhost/api/knowledge-content?id=bad',{method:'POST',headers:token?{authorization:`Bearer ${token}`}:{},body:'{"id":"bad"}'});
it.each([GET,POST])('denies authenticated users without access (403) and unresolved callers (401) before data/provider',async route=>{
  mock.session.mockResolvedValue({data:{user:{id:OTHER}}});expect((await route(request())).status).toBe(403);
  mock.session.mockResolvedValue({data:{user:null}});expect((await route(request())).status).toBe(401);
  expect(nonGrantCalls()).toEqual([]);expect(fetch).not.toHaveBeenCalled();
});
it.each([GET,POST])('permits owner session/private integration only with flags off',async route=>{
  expect((await route(request('public'))).status).toBe(401);
  expect((await route(request('private'))).status).toBe(400);
  mock.session.mockResolvedValue({data:{user:{id:OWNER}}});expect((await route(request())).status).toBe(400);
  mock.session.mockResolvedValue({data:{user:{id:OTHER}}});expect((await route(request('private'))).status).toBe(401);// P0-b1 (I9): conflict refusal
  expect((await route(request())).status).toBe(403);
});
it('without OWNER_USER_ID the reader flag refuses the owner, while translate still follows the grant',async()=>{
  vi.stubEnv('OWNER_USER_ID','');mock.session.mockResolvedValue({data:{user:{id:OWNER}}});
  expect((await GET(request())).status).toBe(403);
  expect((await POST(request())).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});
