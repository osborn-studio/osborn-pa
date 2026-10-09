import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mock=vi.hoisted(()=>({session:vi.fn(),db:vi.fn()}));
vi.mock('../lib/supabase/server.js',()=>({getServerSupabase:async()=>({auth:{getUser:mock.session}})}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:mock.db}));
// Actual resolveAuthorizedUser, including private token/session precedence.
import { GET } from '../app/api/knowledge-content/route.js';
import { POST } from '../app/api/knowledge-translate/route.js';
const OWNER='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',OTHER='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('OWNER_USER_ID',OWNER);vi.stubEnv('INTEGRATION_TOKEN','private');vi.stubEnv('INBOX_TOKEN','public');vi.stubEnv('MULTI_TENANT_READS','off');mock.session.mockResolvedValue({data:{user:null}});vi.stubGlobal('fetch',vi.fn());});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
const request=token=>new Request('http://localhost/api/knowledge-content?id=bad',{method:'POST',headers:token?{authorization:`Bearer ${token}`}:{},body:'{"id":"bad"}'});
it.each([GET,POST])('denies authenticated nonowner, unresolved and missing owner before database/provider',async route=>{
  for(const id of [OTHER,null,OWNER]) {
    mock.session.mockResolvedValue({data:{user:id?{id}:null}});if(id===OWNER)vi.stubEnv('OWNER_USER_ID','');
    expect((await route(request())).status).toBe(401);
  }
  expect(mock.db).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
});
it.each([GET,POST])('permits owner session/private integration only with flags off',async route=>{
  expect((await route(request('public'))).status).toBe(401);
  expect((await route(request('private'))).status).toBe(400);
  mock.session.mockResolvedValue({data:{user:{id:OWNER}}});expect((await route(request())).status).toBe(400);
  mock.session.mockResolvedValue({data:{user:{id:OTHER}}});expect((await route(request('private'))).status).toBe(401);// P0-b1 (I9): conflict refusal
  expect((await route(request())).status).toBe(401);
});
