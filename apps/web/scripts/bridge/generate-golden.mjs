import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sample } from './fixture.js';
import { buildSourcePack } from '../../app/api/lib/bridge/pack.js';
import { writePackDirectory } from '../../app/api/lib/bridge/files.js';
import { canonicalize, sha256, digest } from '../../app/api/lib/bridge/json.js';
import { schema, validate, CONTRACT_DIGEST } from '../../app/api/lib/bridge/contracts.js';
const root=path.resolve(process.argv[2]);
await fs.mkdir(root,{recursive:true});
const a=sample();a.producerCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
a.buildClean=!execFileSync('git',['status','--porcelain','--','apps/web','supabase','package-lock.json'],{encoding:'utf8'}).trim();
const pack=buildSourcePack(a);
await writePackDirectory(path.join(root,'source-pack'),pack.files);
await fs.writeFile(path.join(root,'trusted-config.json'),canonicalize(a.trustedConfig)+'\n');
await fs.writeFile(path.join(root,'contracts.schema.json'),canonicalize(schema)+'\n');
const feedback={schema_name:'feedback-envelope',schema_version:'1.0',event_id:'66666666-6666-4666-8666-666666666666',producer:'pa',owner_scope:a.scope,actor_ref:a.scope.user_id,source_ref:a.record.source_ref,pa_item_id:'44444444-4444-4444-8444-444444444444',event_type:'knowledge.archived',semantic_version:'1.0',origin:'pa_reader',plan_id:null,state_after:{read_at:a.now.toISOString(),starred_at:null,archived_at:a.now.toISOString(),withdrawn_at:null,scope_revoked:false,rights_policy_ref:null},state_revision:1,occurred_at:a.now.toISOString(),received_at:a.now.toISOString(),producer_sequence:1,idempotency_key:'66666666-6666-4666-8666-666666666666',history_completeness:'partial'};
validate('FeedbackEnvelope',feedback);
await fs.writeFile(path.join(root,'feedback.json'),canonicalize(feedback)+'\n');
const controls=['source.withdrawn','scope.revoked','rights.changed'].map(event_type=>({...feedback,event_type}));
for(let i=0;i<controls.length;i++) {
 const id=['77777777-7777-4777-8777-777777777777','88888888-8888-4888-8888-888888888888','99999999-9999-4999-8999-999999999999'][i];
 Object.assign(controls[i],{event_id:id,idempotency_key:id,producer_sequence:i+2,state_revision:i+2,state_after:{...feedback.state_after,withdrawn_at:a.now.toISOString(),scope_revoked:i>=1,rights_policy_ref:i===2?a.record.rights.policy_id:null},extensions:{'pa.control_config':i===2?a.trustedConfig:null}});
 validate('FeedbackEnvelope',controls[i]);
}
await fs.writeFile(path.join(root,'controls.json'),canonicalize(controls)+'\n');
const brain={result_id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',schema_version:'1.0',source_refs:[a.record.source_ref],owner_scope:a.scope,revision_id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',previous_revision_id:null,content_sha256:sha256('Fixture only.'),result_kind:'wiki_revision',baseline_method_version:'fixture/1.0',reviewed_by:null,review_status:'pending',generated_at:a.now.toISOString(),validity:'unknown',display_payload_ref:null,reference_manifest_ref:'references.json',rights_policy_ref:a.record.rights.policy_id,evaluation_mode:'fixture',exposure_status:'unknown',exposure_refs:[],evaluation_period_id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'};
validate('BrainResultEnvelope',brain);await fs.writeFile(path.join(root,'brain-result.json'),canonicalize(brain)+'\n');
const mutations={corrupt:{error:'hash_mismatch'},withdrawn:{error:'source_withdrawn'},denied:{error:'policy_blocked'},scope:{error:'scope_denied'},unsupported:{error:'unsupported_version'}};
for(const [name,description] of Object.entries(mutations)) {
 const files={...pack.files};const rec=JSON.parse(files['source.json']),m=JSON.parse(files['manifest.json']);
 let cfg=structuredClone(a.trustedConfig);
 if(name==='corrupt')files['snapshots/raw.txt']='Corrupted bytes';
 if(name==='unsupported'){m.schema_version='2.0';files['manifest.json']=canonicalize(m);}
 if(name==='withdrawn'||name==='denied') {
   if(name==='withdrawn')rec.withdrawn_at=a.now.toISOString();
   else {rec.rights.redistribution='denied';cfg.rights.redistribution='denied';}
   files['source.json']=canonicalize(rec);
   m.payload_manifest=m.payload_manifest.map(e=>({...e,size_bytes:Buffer.byteLength(files[e.relative_path]),sha256:sha256(files[e.relative_path])}));m.payload_digest=digest(m.payload_manifest);files['manifest.json']=canonicalize(m);
 }
 await fs.mkdir(path.join(root,'failures'),{recursive:true});
 await writePackDirectory(path.join(root,'failures',name),files);
 await fs.writeFile(path.join(root,'failures',name+'-config.json'),canonicalize(cfg)+'\n');
}
await fs.writeFile(path.join(root,'failures.json'),canonicalize(mutations)+'\n');
await fs.writeFile(path.join(root,'digests.json'),canonicalize({contract_digest:CONTRACT_DIGEST,payload_digest:pack.manifest.payload_digest,producer_commit:a.producerCommit,json_profile:'pa-jcs/1.0',fixture:true})+'\n');
console.log(canonicalize({contract_digest:CONTRACT_DIGEST,payload_digest:pack.manifest.payload_digest}));
