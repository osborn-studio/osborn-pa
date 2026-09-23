// Produces conformance fixtures, not operational grants or owner decisions.
import fs from 'node:fs/promises';
import {sample} from './fixture.js';
import {buildSourcePack} from '../../app/api/lib/bridge/pack.js';
import {buildCandidatePack,verifyCandidatePack,CANDIDATE_CONTRACT_DIGEST} from '../../app/api/lib/bridge/candidate-pack.js';
import {writePackDirectory} from '../../app/api/lib/bridge/files.js';
import {canonicalize} from '../../app/api/lib/bridge/json.js';
const [root,commit]=process.argv.slice(2);if(!root||!/^[0-9a-f]{40}$/.test(commit||''))throw new Error('usage: NEW_DIR PRODUCER_SHA');
const f=sample();f.record.grant.purpose='alpha_research_import';f.record.grant.recipient_system='alpha-local';
const config={rights:f.record.rights,grant:f.record.grant};
const sourcePack=buildSourcePack({...f,record:f.record,rawText:f.rawText,producerCommit:commit,trustedConfig:config,scope:f.scope,purpose:'alpha_research_import',recipient:'alpha-local'});
const pack=buildCandidatePack({sourcePack,reason:'Synthetic contract fixture; not an investment decision.',userId:f.scope.user_id,confirmExport:true,producerCommit:commit,trustedConfig:config,scope:f.scope,evaluationMode:'fixture'});
await fs.mkdir(root,{mode:0o700});await writePackDirectory(root+'/candidate-pack',pack.files);
await fs.writeFile(root+'/trusted-test-config.json',canonicalize(config),{mode:0o600,flag:'wx'});
const verified=verifyCandidatePack(pack.files,{trustedConfig:config,scope:f.scope,allowFixture:true});
await fs.writeFile(root+'/digests.json',JSON.stringify({candidate_contract:CANDIDATE_CONTRACT_DIGEST,payload:verified.manifest.payload_digest,producer_commit:commit,test_only:true},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'passed',candidate_contract:CANDIDATE_CONTRACT_DIGEST,payload:verified.manifest.payload_digest}));
