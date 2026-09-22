import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
const state=vi.hoisted(()=>({user:null,read:vi.fn(),value:vi.fn(),prepare:vi.fn()}));
vi.mock('../app/api/lib/auth/resolve-user.js',()=>({resolveAuthorizedUser:async()=>({userId:state.user})}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:()=>({})}));
vi.mock('../app/api/lib/bridge/reader.js',()=>({readResult:(...a)=>state.read(...a),valueEvent:(...a)=>state.value(...a),readerContext:vi.fn(),projectResult:vi.fn(),importResult:vi.fn()}));
vi.mock('../app/api/lib/bridge/delivery.js',()=>({prepareDelivery:(...a)=>state.prepare(...a),deliveryStatus:vi.fn(),acknowledgeDelivery:vi.fn()}));
import {GET,POST} from '../app/api/knowledge-brain/route.js';
const post=(body,headers={})=>new Request('http://localhost/api/knowledge-brain',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
beforeEach(()=>{state.user='owner';state.read.mockReset().mockResolvedValue({status:'policy_blocked'});state.value.mockReset().mockResolvedValue({delivery:'outbox_pending'});state.prepare.mockReset().mockResolvedValue({events:[]});});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});
describe('authenticated Brain reader route',()=>{
 it('rejects unresolved users before accessing any result',async()=>{state.user=null;expect((await GET(new Request('http://localhost/api/knowledge-brain?id=x'))).status).toBe(403);expect(state.read).not.toHaveBeenCalled();});
 it('returns no-store status with no stale citation body',async()=>{const r=await GET(new Request('http://localhost/api/knowledge-brain?id=x&claim=old'));expect(await r.json()).toEqual({status:'policy_blocked'});expect(r.headers.get('cache-control')).toBe('private, no-store');});
 it('blocks cross-origin and text/plain writes',async()=>{expect((await POST(post({action:'value'},{Origin:'https://foreign.test'}))).status).toBe(403);expect((await POST(post({action:'value'},{'Content-Type':'text/plain'}))).status).toBe(400);expect(state.value).not.toHaveBeenCalled();});
 it('accepts the explicitly configured public origin behind a proxy',async()=>{vi.stubEnv('PA_READER_PUBLIC_ORIGIN','https://reader.example.test');expect((await POST(post({action:'value'},{Origin:'https://reader.example.test'}))).status).toBe(200);expect((await POST(post({action:'value'},{Origin:'https://foreign.test'}))).status).toBe(403);});
 it('passes server identity and immutable input to the value service',async()=>{const body={action:'value',id:'item',value:'changed_view',reason:'synthetic'};expect((await POST(post(body))).status).toBe(200);expect(state.value).toHaveBeenCalledWith({},'owner',body);});
 it('does not parse duplicate action keys or oversized JSON',async()=>{const raw=new Request('http://localhost/api/knowledge-brain',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"value","action":"prepare"}'});expect((await POST(raw)).status).not.toBe(200);expect(state.value).not.toHaveBeenCalled();expect((await POST(post({action:'value',reason:'a'.repeat(2*1024*1024)}))).status).toBe(400);});
});
