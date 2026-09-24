import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {randomUUID} from 'node:crypto';
const mocks=vi.hoisted(()=>({user:randomId(),run:vi.fn(),ledger:vi.fn(()=>({generation:1}))}));
function randomId(){return '11111111-1111-4111-8111-111111111111';}
vi.mock('../app/api/lib/auth/resolve-user.js',()=>({resolveUserId:async()=>({userId:mocks.user})}));
vi.mock('../app/api/lib/brain-reading/ledger.js',()=>({deletionLedger:mocks.ledger}));
vi.mock('../app/api/lib/life-horizon-v2/service.js',()=>({createLifeHorizonService:()=>mocks.run}));
import {POST} from '../app/api/life-horizon/v2/route.js';
import {digest} from '../app/api/lib/life-horizon-v2/protocol.js';
const request=(body,headers={})=>new Request('https://pa.test/api/life-horizon/v2',{method:'POST',headers:{'content-type':'application/json',origin:'https://pa.test','sec-fetch-site':'same-origin',...headers},body:typeof body==='string'?body:JSON.stringify(body)});
beforeEach(()=>{vi.stubEnv('LH_V2_ENABLED','owner');vi.stubEnv('OWNER_USER_ID',randomId());vi.stubEnv('LH_HMAC_KEY','synthetic-32-characters-secret-value');vi.stubEnv('LH_HMAC_KEY_VERSION','one');vi.stubEnv('LH_LEDGER_NAMESPACE','11111111-1111-4111-8111-111111111111');vi.stubEnv('LH_LEDGER_INDEX_KEY','synthetic-ledger-index-key-32-long');mocks.user=randomId();mocks.run.mockReset().mockResolvedValue({ok:true,available:true,epoch:1});});
afterEach(()=>vi.unstubAllEnvs());
it('defaults off and rejects non-owner/session and cross-site before storage',async()=>{
 vi.stubEnv('LH_V2_ENABLED','');expect((await POST(request({schemaVersion:2,action:'state'}))).status).toBe(503);
 vi.stubEnv('LH_V2_ENABLED','owner');mocks.user=null;expect((await POST(request({}))).status).toBe(401);
 mocks.user=randomId();expect((await POST(request({}, {origin:'https://evil.test'}))).status).toBe(403);
 expect((await POST(request({}, {'sec-fetch-site':'same-site'}))).status).toBe(403);expect(mocks.run).not.toHaveBeenCalled();
});
it('strict bounded JSON and unknown owner fields do not reach storage',async()=>{
 for(const b of ['{"schemaVersion":2,"schemaVersion":2,"action":"state"}',{schemaVersion:2,action:'state',owner:randomUUID()}])expect((await POST(request(b))).status).toBe(400);
 expect((await POST(request('x'.repeat(33000)))).status).toBe(413);expect(mocks.run).not.toHaveBeenCalled();
});
it('state supplies opaque owner scope; mutation cannot cross a changed session',async()=>{
 const response=await POST(request({schemaVersion:2,action:'state'}));const data=await response.json();expect(data.ownerScope).toBe(digest({purpose:'lh-owner/2',userId:mocks.user},process.env.LH_HMAC_KEY));expect(response.headers.get('cache-control')).toContain('no-store');
 const body={schemaVersion:2,action:'read',epoch:1,target:{kind:'daily',date:new Date().toISOString().slice(0,10),timezone:'UTC'}};
 expect((await POST(request(body,{'x-lh-owner':'different'}))).status).toBe(403);
 expect((await POST(request(body,{'x-lh-owner':data.ownerScope}))).status).toBe(200);
});
it('storage details never appear in HTTP errors',async()=>{
 mocks.run.mockRejectedValue(Error('private health and database password'));
 const response=await POST(request({schemaVersion:2,action:'state'}));expect(response.status).toBe(503);expect(await response.json()).toEqual({ok:false,error:'feedback_unavailable'});
});
it('shared Reader namespace or index key is rejected before invoking the LH service',async()=>{
 vi.stubEnv('BRAIN_READING_LEDGER_NAMESPACE',process.env.LH_LEDGER_NAMESPACE.toUpperCase());
 expect((await POST(request({schemaVersion:2,action:'state'}))).status).toBe(503);expect(mocks.run).not.toHaveBeenCalled();
 vi.stubEnv('BRAIN_READING_LEDGER_NAMESPACE','22222222-2222-4222-8222-222222222222');vi.stubEnv('BRAIN_READING_LEDGER_INDEX_KEY',process.env.LH_LEDGER_INDEX_KEY);
 expect((await POST(request({schemaVersion:2,action:'state'}))).status).toBe(503);expect(mocks.run).not.toHaveBeenCalled();
});
