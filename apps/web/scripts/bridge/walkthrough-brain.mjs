// Operator-invoked Brain boundary. New isolated store only; never edits Brain code.
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {consumeFeedbackFile} from './brain-file-adapter.mjs';
const [checkout,root,action]=process.argv.slice(2);
assert(path.isAbsolute(checkout)&&root.startsWith('/tmp/pa-s34-'));
const input=JSON.parse(await fs.readFile(path.join(root,'brain-input.json')));
globalThis.fetch=()=>{throw new Error('external_processing_denied');};
const load=p=>import(pathToFileURL(path.join(checkout,p)).href);
const {LocalConsoleStore}=await load('src/local-console/store.ts');
const {ShadowStore}=await load('src/pa-bridge/shadow.ts');
const {BrainBridge}=await load('src/pa-bridge/service.ts');
const {FeedbackConsumer}=await load('src/pa-bridge/feedback.ts');
for(const p of ['brain-sources','brain-imports'])await fs.mkdir(path.join(root,p),{recursive:true,mode:0o700});
globalThis.fetch=()=>{throw new Error('external_processing_denied');};
const store=new LocalConsoleStore({path:path.join(root,'brain.sqlite'),snapshots:path.join(root,'brain-sources')});
const shadow=new ShadowStore({databasePath:path.join(root,'shadow.sqlite'),mainDatabasePath:path.join(root,'brain.sqlite')});
const actorBinding={external_actor:input.scope.user_id,local_actor:'owner'};
try{
 const bridge=new BrainBridge({store,shadow,importsRoot:path.join(root,'brain-imports'),scope:input.scope,actorBinding,trustedConfigs:input.configs,materialMode:'baseline'});
 if(action==='result'){
  const receipt=await bridge.importPack(path.join(root,'source-pack'));assert.equal(receipt.status,'accepted');
  const period=crypto.randomUUID();
  shadow.openPeriod({actor_ref:input.scope.user_id,owner_scope:input.scope,evaluation_period_id:period});
  const candidate=bridge.propose({idempotency_key:crypto.randomUUID(),question:'How does this synthetic file handoff preserve event identity?',mapping_ids:bridge.mappings().map(m=>m.mapping_id),previous_revision_id:null,evaluation_period_id:period});
  const revision=bridge.accept({idempotency_key:crypto.randomUUID(),candidate_id:candidate.candidate_id,expected_content_sha256:candidate.content_sha256,previous_revision_id:null,change_reason:'Agent-mediated engineering acceptance under explicit user authorization; synthetic only, no independent human research label.'});
  await bridge.exportResult(revision.revision_id,path.join(root,'result-pack'),input.brainCommit);
  await fs.writeFile(path.join(root,'brain-generation.json'),JSON.stringify({receipt,candidate_id:candidate.candidate_id,revision,external_processing:'deny',method:'unchanged Brain offline-quoted-extract/1.0',review_operator:'agent acting for authorizing user'},null,2));
 }else{
  const replay=action==='replay';
  const receipts=await consumeFeedbackFile(new FeedbackConsumer({store,scope:input.scope,actorBinding}),path.join(root,'feedback-transfer.json'),path.join(root,replay?'receipts-replay.json':'receipts.json'),{scope:input.scope});
  assert.equal(receipts.status,'accepted');if(replay)assert(receipts.receipts.every(r=>r.status==='duplicate'));
  const behavior=store.bridgeRecords('external_behavior'),value=store.bridgeRecords('external_feedback');
  assert.equal(behavior.length,1);assert.equal(value.length,1);
  await fs.writeFile(path.join(root,replay?'brain-replay-records.json':'brain-feedback-records.json'),JSON.stringify({receipts,behavior,value},null,2));
 }
}finally{shadow.close();store.close(true);}
console.log(JSON.stringify({status:'passed',action}));
