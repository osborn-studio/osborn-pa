import {describe,it,expect} from 'vitest';
import {createHash} from 'node:crypto';
import {validateAnalysis,analysisDigest,DIMENSIONS,authorizeWorker} from '../app/api/lib/brain-cloud/contract.js';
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
 it('accepts only a separate sufficiently strong worker credential',()=>{
  const key='synthetic-worker-key-'.repeat(3);const req=new Request('https://pa.test',{headers:{Authorization:'Bearer '+key}});
  expect(authorizeWorker(req,{token:key,owner:id,inbox:'public',integration:'private'})).toBe(id);
  for(const config of [{token:'',owner:id},{token:key,owner:null},{token:key,owner:id,inbox:key},{token:key,owner:id,integration:key},{token:'different'.repeat(6),owner:id}])expect(()=>authorizeWorker(req,config)).toThrow();
 });
});
