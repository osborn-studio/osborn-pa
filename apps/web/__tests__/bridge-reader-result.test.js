import {describe,it,expect,vi} from 'vitest';
import {projectResult,validateReceipt,importResult} from '../app/api/lib/bridge/reader.js';
import {canonicalize,digest,sha256} from '../app/api/lib/bridge/json.js';
import {readPackDirectory} from '../app/api/lib/bridge/files.js';
import {verifyResultPack} from '../app/api/lib/bridge/result-pack.js';
import {buildSourcePack} from '../app/api/lib/bridge/pack.js';
import {buildCandidatePack,verifyCandidatePack} from '../app/api/lib/bridge/candidate-pack.js';
import {fixture} from '../scripts/bridge/reader-test-fixture.mjs';
const s1root=new URL('../../../docs/handoffs/pa-brain-s1/golden/source-pack/',import.meta.url).pathname;
describe('reader validates current state on every request',()=>{
 it('shows an independently accepted baseline only with exact trusted grants',async()=>{const f=await fixture();expect(projectResult(f.context,f.options).status).toBe('current');f.context.configs=[];expect(projectResult(f.context,f.options).status).toBe('policy_blocked');});
 it.each(['withdrawn','scope_revoked'])('hides content after %s',async key=>{const f=await fixture();f.context.sources[0][key]=true;const v=projectResult(f.context,f.options);expect(v).toEqual({status:'withdrawn'});});
 it('rejects switched owners and changed source versions without old-body fallback',async()=>{const f=await fixture();expect(projectResult(f.context,{...f.options,userId:'another'})).toEqual({status:'scope_denied'});f.context.sources[0].version_id='changed';expect(projectResult(f.context,f.options)).toEqual({status:'version_mismatch'});});
 it('rejects expired grants and shadow exposure',async()=>{const f=await fixture();expect(projectResult(f.context,{...f.options,now:new Date('2030-01-01')})).toEqual({status:'policy_blocked'});const shadow=structuredClone(f.pack);shadow.result.evaluation_mode='shadow';f.context.results.unshift(shadow);expect(projectResult(f.context,f.options).status).toBe('current');f.context.results=[shadow];expect(projectResult(f.context,f.options)).toEqual({status:'no_result'});});
 it('rejects altered persisted manifest anchors and cached body bytes',async()=>{const f=await fixture();f.pack.stored_payload_digest='a'.repeat(64);expect(projectResult(f.context,f.options).status).toBe('hash_mismatch');delete f.pack.stored_payload_digest;f.pack.displayText='tampered';expect(projectResult(f.context,f.options).status).not.toBe('current');});
 it('binds receipts to immutable full event bytes',()=>{const e={event_id:'test',reason:'real'};const r={consumer:'brain-local',input_pack_or_event_id:'test',input_sha256:digest(e),consumer_record_refs:['persisted'],status:'accepted',received_at:'2026-09-22T00:00:00Z',next_cursor:1};expect(validateReceipt(r,e)).toEqual(r);expect(()=>validateReceipt(r,{...e,reason:'altered'})).toThrow('invalid_receipt');});
});
describe('standalone Alpha candidate pack',()=>{
 it('requires explicit export consent and leaves companies unresolved',async()=>{
  const files=await readPackDirectory(s1root),record=JSON.parse(files['source.json']);record.grant.purpose='alpha_research_import';record.grant.recipient_system='alpha-local';
  const trustedConfig={rights:record.rights,grant:record.grant},scope=record.source_ref.owner_scope;
  const sourcePack=buildSourcePack({record,rawText:files['snapshots/raw.txt'].toString(),producerCommit:'a'.repeat(40),trustedConfig,scope,purpose:'alpha_research_import',recipient:'alpha-local'});
  const args={sourcePack,reason:'Explicit synthetic candidate',userId:scope.user_id,producerCommit:'a'.repeat(40),trustedConfig,scope};
  expect(()=>buildCandidatePack(args)).toThrow('explicit_export_confirmation_required');
  const out=buildCandidatePack({...args,confirmExport:true});expect(verifyCandidatePack(out.files,{trustedConfig,scope}).candidate.entity_candidates).toEqual([]);
  out.files['candidate.json']='{}';expect(()=>verifyCandidatePack(out.files,{trustedConfig,scope})).toThrow('hash_mismatch');
 });
});

describe('result import boundary',()=>{
 it('rejects wrong workspace and treats concurrent identical imports as duplicates',async()=>{
  vi.stubEnv('PA_BRIDGE_ENABLED','on');vi.stubEnv('PA_READER_BRIDGE_ENABLED','on');vi.stubEnv('PA_READER_BRIDGE_DEPLOYMENT','local_conformance');
  try {
   const f=await fixture(),pack=f.pack;
   const files={'manifest.json':canonicalize(pack.manifest),'result.json':canonicalize(pack.result),'references.json':canonicalize(pack.references),'rights.json':canonicalize(pack.rights),'grants.json':canonicalize(pack.grants),'research-candidates.json':canonicalize(pack.researchCandidates),'display.txt':pack.displayText};
   for(const key of Object.keys(files))files[key]=Buffer.from(files[key]);
   let reads=0;
   const sb={rpc:async name=>({data:name==='pa_reader_context'?f.context:name==='pa_bridge_ready'?{ready:true,version:'1.0',canonical_reader:true}:true}),from(name){const q={select:()=>q,eq:()=>q,limit:()=>q,maybeSingle:async()=>({data:name==='pa_source_version'?{content_item_id:'owned'}:name==='pa_source_link'?{saved_url_id:f.options.savedId}:++reads===1?null:{payload_digest:pack.manifest.payload_digest}}),insert:async()=>({error:{code:'23505'}})};return q;}};
   f.context.sources[0].workspace_id='another';await expect(importResult(sb,f.options.userId,files)).rejects.toThrow('scope_denied');
   f.context.sources[0].workspace_id=null;await expect(importResult(sb,f.options.userId,files)).resolves.toMatchObject({status:'duplicate'});
  }finally{vi.unstubAllEnvs();}
 });
});
