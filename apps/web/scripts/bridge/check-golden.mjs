import fs from 'node:fs/promises';
import path from 'node:path';
import { readPackDirectory } from '../../app/api/lib/bridge/files.js';
import { verifySourcePack } from '../../app/api/lib/bridge/pack.js';
import { parseStrict, canonicalize } from '../../app/api/lib/bridge/json.js';
import { validate } from '../../app/api/lib/bridge/contracts.js';
const root=path.resolve(process.argv[2]);
const read=async file=>parseStrict(await fs.readFile(path.join(root,file)));
const config=await read('trusted-config.json');
const options={trustedConfig:config,scope:{user_id:'11111111-1111-4111-8111-111111111111',workspace_id:null},purpose:'local_brain_processing',recipient:'brain-local'};
const accepted=verifySourcePack(await readPackDirectory(path.join(root,'source-pack')),options);
validate('FeedbackEnvelope',await read('feedback.json'));
for(const event of await read('controls.json'))validate('FeedbackEnvelope',event);
validate('BrainResultEnvelope',await read('brain-result.json'));
for(const [name,{error}] of Object.entries(await read('failures.json'))) {
 const opts={...options,trustedConfig:await read('failures/'+name+'-config.json')};
 if(name==='scope')opts.scope={...options.scope,user_id:'99999999-9999-4999-8999-999999999999'};
 let code;try{verifySourcePack(await readPackDirectory(path.join(root,'failures',name)),opts);}catch(e){code=e.code;}
 if(code!==error)throw new Error(`${name}: expected ${error}, got ${code||'accepted'}`);
}
console.log(canonicalize({status:'passed',accepted,negative_cases:5,feedback_and_brain_envelopes:'passed'}));
