import {describe,it,expect,vi,beforeEach} from 'vitest';
import {createHash} from 'node:crypto';
import {validateAnalysis,analysisDigest,usageDigest,validateUsage,DIMENSIONS,authorizeWorker,authorizeEraseChannel,RECIPE,TRANSPORT_VERSIONS,__resetWorkerAuthForTests} from '../app/api/lib/brain-cloud/contract.js';
import {canonicalize} from '../app/api/lib/bridge/json.js';
const id='11111111-1111-4111-8111-111111111111', other='22222222-2222-4222-8222-222222222222';
const body='Synthetic original.\r\nEvidence 😀 retained.\n';
const hash=s=>createHash('sha256').update(s).digest('hex');
const pins={saved_id:id,item_id:id,revision_id:id,body_hash:hash(body),capture_epoch:1,workspace_id:null};
const source={job_id:id,pins,body,model:'deepseek-flash',recipe:'pa-brain-machine/1'};
function fixture(){return {protocol:'pa-brain-machine/1',job_id:id,pins,provider:'deepseek-api',model:'deepseek-flash',producer_commit:'a'.repeat(40),generated_at:'2026-09-23T00:00:00.000Z',review_status:'unreviewed',semantic_support:'unchecked',source_completeness:'unknown',cost_usd:null,cost_basis:'unknown',receipt_hashes:{score:'b'.repeat(64),curate:'c'.repeat(64)},summary:'Synthetic summary',topics:['test'],next_actions:['Verify the claim'],conclusion:'read',dimensions:DIMENSIONS.map(name=>({id:name,value:1,reason:'Synthetic reason',evidence:{kind:'source',quote:'Synthetic original.',byte_start:0,byte_end:19}})),claims:[{text:'A synthetic claim',quote:'Synthetic original.',byte_start:0,byte_end:19,epistemic_type:'source_claim'}]};}
describe('cloud machine analysis boundary',()=>{
 it('accepts all eight ordered dimensions and exact original UTF-8 spans without human claims',()=>{
  const result=fixture();expect(validateAnalysis(result,source)).toEqual(result);expect(analysisDigest(result)).toMatch(/^[a-f0-9]{64}$/);
  const quote='Evidence 😀 retained.';const start=Buffer.byteLength('Synthetic original.\r\n');result.claims=[{text:'Unicode evidence',quote,byte_start:start,byte_end:start+Buffer.byteLength(quote),epistemic_type:'source_claim'}];expect(validateAnalysis(result,source)).toEqual(result);
 });
 it.each([
  p=>p.review_status='accepted',p=>p.semantic_support='verified',p=>p.cost_usd=0,p=>p.source_completeness='complete',p=>p.provider='claude-cli',p=>p.model='other',p=>p.job_id=other,
  p=>p.dimensions.reverse(),p=>p.dimensions[0].value=4,p=>p.claims[0].quote='Invented',p=>p.claims[0].byte_end--,p=>p.claims[0].extra='untrusted',p=>p.extra='hidden',p=>p.summary='x'.repeat(20000),
 ])('rejects false authority, unsupported provenance and invalid evidence',change=>{const p=fixture();change(p);expect(()=>validateAnalysis(p,source)).toThrow();});
 it('holds changed source pins, mutated source bodies and unsupported external checks',()=>{
  expect(()=>validateAnalysis(fixture(),{...source,pins:{...pins,revision_id:other}})).toThrow();
  expect(()=>validateAnalysis(fixture(),{...source,body:body+'changed'})).toThrow();
  const p=fixture();p.dimensions[0].evidence={kind:'external_check',basis:'not performed'};expect(()=>validateAnalysis(p,source)).toThrow();
 });
 it('rejects split UTF-8 code points and normalized impossible dates',()=>{
  const p=fixture(),start=Buffer.byteLength(body.slice(0,body.indexOf('😀')));
  p.claims=[{text:'Bad span',quote:'\uFFFD',byte_start:start,byte_end:start+1,epistemic_type:'source_claim'}];
  expect(()=>validateAnalysis(p,source)).toThrow('citation_invalid');
  const dated=fixture();dated.generated_at='2026-02-30T00:00:00.000Z';expect(()=>validateAnalysis(dated,source)).toThrow();
 });
 it('permits explicit metadata uncertainty with no fabricated quote',()=>{
  const p=fixture();p.dimensions[3]={id:'freshness',value:null,reason:'No publication receipt',evidence:{kind:'metadata',basis:'Publication time unknown'}};
  expect(validateAnalysis(p,source).dimensions[3].value).toBeNull();
 });
 it('canonical digest is key-order independent but changes with result bytes',()=>{
  const a=fixture(),b=Object.fromEntries(Object.entries(a).reverse());expect(analysisDigest(a)).toBe(analysisDigest(b));b.summary='different';expect(analysisDigest(a)).not.toBe(analysisDigest(b));
 });
 it('the legacy environment token is only the owner credential and only while no worker principal was ever registered',async()=>{
  const key='synthetic-worker-key-'.repeat(3);const req=new Request('https://pa.test',{headers:{Authorization:'Bearer '+key}});
  const registered=async()=>false;
  expect(await authorizeWorker(req,{token:key,owner:id,inbox:'public',integration:'private',registered})).toEqual({principalId:null,users:[id],legacy:true});
  for(const config of [{token:'',owner:id},{token:key,owner:null},{token:key,owner:id,inbox:key},{token:key,owner:id,integration:key},{token:'different'.repeat(6),owner:id}])await expect(authorizeWorker(req,{...config,registered})).rejects.toThrow();
 });
});
describe('protocol 2 digests and usage',()=>{
 const usage={calls:[{input_tokens:10,output_tokens:5,cost_micro_cny:300},{input_tokens:1,output_tokens:1,cost_micro_cny:20}],total_micro_cny:320,basis_version:'v1'};
 it('protocol 1 keeps sha256(analysis); protocol 2 binds {analysis, usage}',()=>{
  const a=fixture();
  expect(analysisDigest(a)).toBe(hash(canonicalize(a)));
  expect(analysisDigest(a,usage)).toBe(hash(canonicalize({analysis:a,usage})));
  expect(analysisDigest(a,usage)).not.toBe(analysisDigest(a));
  expect(analysisDigest(a,{...usage,total_micro_cny:321})).not.toBe(analysisDigest(a,usage));
  expect(usageDigest(usage)).toBe(hash(canonicalize(usage)));
  expect(usageDigest(usage)).toBe(usageDigest(Object.fromEntries(Object.entries(usage).reverse())));
 });
 it('accepts a consistent usage and refuses every inconsistent one with USAGE_INVALID',()=>{
  expect(validateUsage(usage,'v1')).toEqual(usage);
  expect(validateUsage({calls:[],total_micro_cny:0,basis_version:'v1'},null).total_micro_cny).toBe(0);
  const bad=[u=>u.total_micro_cny=321,u=>u.basis_version='v2',u=>u.calls[0].cost_micro_cny=-1,u=>u.calls[0].cost_micro_cny=1.5,u=>u.calls[0].extra=1,u=>delete u.calls[0].input_tokens,u=>u.extra=1,u=>u.calls='x',u=>u.total_micro_cny='320',u=>u.basis_version=''];
  for(const change of bad){const u=structuredClone(usage);change(u);expect(()=>validateUsage(u,'v1')).toThrow('USAGE_INVALID');}
 });
 it('splits the recipe from the transport versions',()=>{expect(RECIPE).toBe('pa-brain-machine/1');expect(TRANSPORT_VERSIONS).toEqual([1,2]);});
});
describe('worker principal authorization',()=>{
 const token='a'.repeat(43),req=new Request('https://pa.test',{headers:{Authorization:'Bearer '+token}});
 const key='synthetic-worker-key-'.repeat(3),legacy=new Request('https://pa.test',{headers:{Authorization:'Bearer '+key}});
 const envToken={token:key,owner:id,inbox:'public',integration:'private'};
 beforeEach(()=>__resetWorkerAuthForTests());
 it('returns a registered principal with its whole tenant scope',async()=>{
  const resolvePrincipal=async()=>({ok:true,principalId:other,users:[id,other]});
  expect(await authorizeWorker(req,{resolvePrincipal})).toEqual({principalId:other,users:[id,other],legacy:false});
 });
 it('an unknown or revoked principal falls through to the legacy check, which a registration closes for good',async()=>{
  const resolvePrincipal=async()=>({ok:false,code:'NOT_FOUND'});
  await expect(authorizeWorker(req,{resolvePrincipal,...envToken,registered:async()=>false})).rejects.toMatchObject({code:'scope_denied'});
  // legacy bearer, registered principal exists (revoked or not): refused, and the answer is sticky
  let count=0;const registered=async()=>count>0;
  expect((await authorizeWorker(legacy,{...envToken,registered})).legacy).toBe(true);
  count=1;await expect(authorizeWorker(legacy,{...envToken,registered})).rejects.toMatchObject({code:'scope_denied'});
  count=0;await expect(authorizeWorker(legacy,{...envToken,registered})).rejects.toMatchObject({code:'scope_denied'});
 });
 it('never falls back on a failed lookup, a failed registration check, a wrong kind or an unusable scope',async()=>{
  for(const code of ['TOKEN_RESOLVE_FAILED','WRONG_KIND','SCOPE_INVALID'])await expect(authorizeWorker(req,{resolvePrincipal:async()=>({ok:false,code}),...envToken,registered:async()=>false})).rejects.toMatchObject({code:'scope_denied'});
  await expect(authorizeWorker(legacy,{...envToken,registered:async()=>{throw new Error('db down');}})).rejects.toMatchObject({code:'scope_denied'});
  await expect(authorizeWorker(legacy,{...envToken,registered:async()=>undefined})).rejects.toMatchObject({code:'scope_denied'});
 });
 it('observes every accepted legacy token use',async()=>{
  const observe=vi.fn();await authorizeWorker(legacy,{...envToken,registered:async()=>false,observe});expect(observe).toHaveBeenCalledTimes(1);
 });
 it('the erase channel finds the principal by token hash even when it is revoked, and only then',async()=>{
  expect(await authorizeEraseChannel(req,{lookup:async()=>({ok:true,id:other,revoked:true})})).toEqual({principalId:other});
  await expect(authorizeEraseChannel(req,{lookup:async()=>({ok:false,code:'NOT_FOUND'})})).rejects.toMatchObject({code:'scope_denied'});
  await expect(authorizeEraseChannel(req,{lookup:async()=>{throw new Error('x');}})).rejects.toMatchObject({code:'scope_denied'});
  await expect(authorizeEraseChannel(legacy,{lookup:async()=>({ok:true,id:other})})).rejects.toMatchObject({code:'scope_denied'});
 });
});
