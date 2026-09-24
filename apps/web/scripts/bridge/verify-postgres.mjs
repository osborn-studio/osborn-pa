import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sample } from './fixture.js';
import { sourceVersion, exportOwnedSource } from '../../app/api/lib/bridge/repository.js';
import { buildSourcePack, verifySourcePack } from '../../app/api/lib/bridge/pack.js';
import { writePackDirectory, readPackDirectory } from '../../app/api/lib/bridge/files.js';
import { parseStrict } from '../../app/api/lib/bridge/json.js';
import { validate } from '../../app/api/lib/bridge/contracts.js';
const root=process.argv[2], v=parseStrict(await fs.readFile(path.join(root,'persisted-version.json'))), a=sample();
a.now=new Date(); a.rawText=v.raw_text; a.producerCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
a.record.source_version=sourceVersion(v,a.record.rights.policy_id);
a.record.source_ref.version_id=v.version_id;a.record.source_ref.raw_sha256=v.raw_sha256;
// Test fixture grant is explicit; this is the authorized newly authored engineering sample.
a.record.rights.approved_at=a.now.toISOString();a.record.grant.confirmed_at=a.now.toISOString();
const snapshot=parseStrict(await fs.readFile(path.join(root,'export-snapshot.json')));
process.env.PA_BRIDGE_ENABLED='on';
// This is source-pack conformance with a mocked readiness response, not
// deployment readiness; canonical reader SQL is validated by its own suite.
const pack=await exportOwnedSource({rpc:async name=>({data:name==='pa_bridge_ready'?{version:'1.0',ready:true,canonical_reader:true}:snapshot})},
 {userId:a.scope.user_id,savedId:'44444444-4444-4444-8444-444444444444',grantId:snapshot.config.grant.grant_id,purpose:a.purpose,recipient:a.recipient,producerCommit:a.producerCommit,buildClean:!execFileSync('git',['status','--porcelain','--','apps/web','supabase','package-lock.json'],{encoding:'utf8'}).trim()});
a.trustedConfig=snapshot.config;
const dest=path.join(root,'source-pack');
await writePackDirectory(dest,pack.files);
const receipt=verifySourcePack(await readPackDirectory(dest),a);
const events=parseStrict(await fs.readFile(path.join(root,'events.json')));
for(const e of events)validate('FeedbackEnvelope',e);
// Consumer-side conformance projection only (not a Brain client): duplicates/shuffled older revisions cannot regress state.
const projection=new Map();
for(const e of [...events].reverse().concat(events)) {
 const old=projection.get(e.pa_item_id);
 if(!old || e.state_revision>old.state_revision) projection.set(e.pa_item_id,e);
}
for(const e of events) if(projection.get(e.pa_item_id).state_revision<e.state_revision)throw new Error('Replay regressed');
console.log(JSON.stringify(receipt));
