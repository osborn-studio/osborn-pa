import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
const mocks=vi.hoisted(()=>({rpc:vi.fn(),ledger:{generation:1,latest:vi.fn(async()=>1),advance:vi.fn()}}));
vi.mock('../app/api/lib/knowledge/supabase.js',()=>({getServiceSupabase:()=>({rpc:mocks.rpc})}));
vi.mock('../app/api/lib/brain-reading/ledger.js',()=>({deletionLedger:()=>mocks.ledger}));
import {readingRuntime} from '../app/api/lib/brain-reading/runtime.js';
const owner=randomUUID();
// Mirrors postgrest-js: an aborted fetch resolves to {error}, it does not throw.
function builder(respond){
 const b={signal:null,abortSignal(s){b.signal=s;return b;},then(resolve,reject){return respond(b.signal).then(resolve,reject);}};
 return b;
}
it('a hung reading RPC is abandoned within the bound and reported as unavailable, not left pending',async()=>{
 mocks.rpc.mockReset();
 mocks.rpc.mockImplementation(()=>builder(signal=>new Promise(resolve=>{
  if(!signal)return; // never resolves without a signal: the request would hang forever
  signal.addEventListener('abort',()=>resolve({data:null,error:{message:'AbortError: The user aborted a request.'}}),{once:true});
 })));
 const runtime=readingRuntime({},{rpcTimeoutMs:30});
 const started=Date.now();
 await expect(runtime.state(owner)).rejects.toMatchObject({code:'READING_UNAVAILABLE',status:503});
 expect(Date.now()-started).toBeLessThan(1000);
 expect(mocks.rpc).toHaveBeenCalledWith('brain_reading_access',expect.objectContaining({p_user:owner,p_action:'restore'}));
});
it('a fast RPC completes normally with the bound attached and never aborted',async()=>{
 mocks.rpc.mockReset();
 const signals=[];
 mocks.rpc.mockImplementation((name,args)=>builder(async signal=>{
  signals.push(signal);
  if(args.p_action==='restore')return {data:{ok:true},error:null};
  return {data:{ok:true,state:{profile:{epoch:1}},write_revision:0},error:null};
 }));
 const runtime=readingRuntime({},{rpcTimeoutMs:5000});
 expect(await runtime.state(owner)).toMatchObject({ok:true});
 expect(signals.length).toBeGreaterThan(0);
 for(const signal of signals){expect(signal).toBeInstanceOf(AbortSignal);expect(signal.aborted).toBe(false);}
});
it('the production default bound is finite and shorter than the browser fetch timeout',()=>{
 const {READING_RPC_TIMEOUT_MS}=readingRuntime.defaults;
 expect(Number.isSafeInteger(READING_RPC_TIMEOUT_MS)).toBe(true);
 expect(READING_RPC_TIMEOUT_MS).toBeGreaterThan(0);
 expect(READING_RPC_TIMEOUT_MS).toBeLessThan(30000);
});
