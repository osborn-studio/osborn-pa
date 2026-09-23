// Test-only synthetic baseline; never used by production routes.
import {canonicalize,digest,sha256} from '../../app/api/lib/bridge/json.js';
import {readPackDirectory} from '../../app/api/lib/bridge/files.js';
import {verifyResultPack} from '../../app/api/lib/bridge/result-pack.js';
const root=new URL('../../../../docs/handoffs/pa-brain-s3/upstream/result-pack/',import.meta.url).pathname;
const s1root=new URL('../../../../docs/handoffs/pa-brain-s1/golden/source-pack/',import.meta.url).pathname;
// Explicit test doubles of authorized baseline data. Never relabel the S2 operational fixture.
export async function fixture(){
 const pack=verifyResultPack(await readPackDirectory(root));
 const ref=pack.result.source_refs[0],userId=ref.owner_scope.user_id,savedId='44444444-4444-4444-8444-444444444444';
 const now=new Date('2026-09-22T18:00:00Z');const text='Synthetic display conformance.';
 pack.result.source_refs=[ref];pack.references.sources=pack.references.sources.slice(0,1);pack.references.claims=[];
 pack.result.evaluation_mode='baseline';pack.result.exposure_status='independent';pack.result.exposure_refs=[];pack.result.review_status='accepted';pack.result.reviewed_by=userId;pack.result.validity='current';pack.result.display_payload_ref='display.txt';pack.result.content_sha256=sha256(text);pack.displayText=text;
 for(const r of pack.rights){r.redistribution='allowed';r.approved_at='2026-09-22T00:00:00Z';r.valid_until='2027-09-22T00:00:00Z';}
 for(const g of pack.grants){g.purpose='pa_reader_display';g.recipient_system='pa-reader';g.confirmed_at='2026-09-22T00:00:00Z';g.valid_until='2027-09-22T00:00:00Z';g.input_selector.source_ids=[ref.source_id];}
 pack.manifest.created_at=now.toISOString();
 const payloads={'result.json':pack.result,'references.json':pack.references,'rights.json':pack.rights,'grants.json':pack.grants,'research-candidates.json':pack.researchCandidates};
 pack.manifest.payload_manifest=Object.entries({...Object.fromEntries(Object.entries(payloads).map(([p,v])=>[p,canonicalize(v)])),'display.txt':text}).sort(([a],[b])=>a.localeCompare(b)).map(([relative_path,b])=>({relative_path,media_type:relative_path.endsWith('.json')?'application/json':'text/plain; charset=utf-8',size_bytes:Buffer.byteLength(b),sha256:sha256(b)}));
 pack.manifest.payload_digest=digest(pack.manifest.payload_manifest);
 const context={results:[pack],sources:[{saved_id:savedId,source_id:ref.source_id,version_id:ref.version_id,raw_sha256:ref.raw_sha256,content_hash:ref.raw_sha256,workspace_id:null,version_workspace_id:null,withdrawn:false,scope_revoked:false}],configs:pack.references.sources.map(s=>({rights:pack.rights.find(r=>r.policy_id===s.rights_policy_ref),grant:pack.grants.find(g=>g.grant_id===s.grant_id)}))};
 return {pack,context,options:{userId,savedId,now}};
}
