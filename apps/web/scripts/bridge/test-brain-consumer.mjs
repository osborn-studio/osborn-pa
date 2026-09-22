// Run with Bun. Read-only use of the separately checked out S2 implementation.
// Creates only a fresh temp test database; never connects to a live Brain runtime.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {buildSourcePack} from '../../app/api/lib/bridge/pack.js';
import {sourceVersion} from '../../app/api/lib/bridge/repository.js';
import {consumeFeedbackFile} from './brain-file-adapter.mjs';
import {writePackDirectory} from '../../app/api/lib/bridge/files.js';
const [brainRoot,evidence]=process.argv.slice(2);
if(!path.isAbsolute(brainRoot||'')||!path.isAbsolute(evidence||''))throw new Error('usage: bun --no-env-file test-brain-consumer.mjs ABS_BRAIN_CHECKOUT ABS_PG_EVIDENCE');
const load=relative=>import(pathToFileURL(path.join(brainRoot,relative)).href);
const {LocalConsoleStore}=await load('src/local-console/store.ts');
const {BrainBridge}=await load('src/pa-bridge/service.ts');
const {ShadowStore}=await load('src/pa-bridge/shadow.ts');
const {FeedbackConsumer}=await load('src/pa-bridge/feedback.ts');
const events=JSON.parse(await fs.readFile(path.join(evidence,'reader-events.json'),'utf8'));
const version=JSON.parse(await fs.readFile(path.join(evidence,'reader-source.json'),'utf8'));
const scope=events[0].owner_scope,ref=events[0].source_ref;
const originalFetch=globalThis.fetch;globalThis.fetch=()=>{throw new Error('network_forbidden');};
// First consume S2's byte-frozen five-label golden against its original source map.
const frozenConfig=JSON.parse(await fs.readFile(new URL('../../../../docs/handoffs/pa-brain-s1/golden/trusted-config.json',import.meta.url),'utf8'));
const frozenRoot=await fs.mkdtemp(path.join(evidence,'brain-frozen-'));
await fs.mkdir(path.join(frozenRoot,'sources'));await fs.mkdir(path.join(frozenRoot,'imports'));
const frozenStore=new LocalConsoleStore({path:path.join(frozenRoot,'brain.sqlite'),snapshots:path.join(frozenRoot,'sources')});
const frozenShadow=new ShadowStore({databasePath:path.join(frozenRoot,'shadow.sqlite'),mainDatabasePath:path.join(frozenRoot,'brain.sqlite')});
try{
 const frozenScope=frozenConfig.grant.scope,binding={external_actor:frozenScope.user_id,local_actor:'owner'};
 const bridge=new BrainBridge({store:frozenStore,importsRoot:path.join(frozenRoot,'imports'),scope:frozenScope,actorBinding:binding,trustedConfigs:[frozenConfig],shadow:frozenShadow,materialMode:'fixture'});
 assert.equal((await bridge.importPack(new URL('../../../../docs/handoffs/pa-brain-s1/golden/source-pack',import.meta.url).pathname)).status,'accepted');
 const golden=JSON.parse(await fs.readFile(new URL('../../../../docs/handoffs/pa-brain-s3/upstream/feedback-golden.json',import.meta.url),'utf8'));
 const receipts=new FeedbackConsumer({store:frozenStore,scope:frozenScope,actorBinding:binding}).consumeBatch([golden.archive,...golden.values]);
 assert.equal(receipts.status,'accepted');assert.equal(frozenStore.bridgeRecords('external_feedback').length,5);assert.equal(frozenStore.bridgeRecords('external_behavior').length,1);
 await fs.writeFile(path.join(evidence,'brain-frozen-golden-receipts.json'),JSON.stringify(receipts,null,2)+'\n');
}finally{frozenShadow.close();frozenStore.close(true);}
const config=JSON.parse(await fs.readFile(new URL('../../../../docs/handoffs/pa-brain-s1/golden/trusted-config.json',import.meta.url),'utf8'));
config.rights.owner_scope=scope;config.rights.approved_by=scope.user_id;config.grant.scope=scope;config.grant.confirmed_by=scope.user_id;config.grant.input_selector.source_ids=[ref.source_id];
const record={source_ref:ref,source_version:sourceVersion(version,config.rights.policy_id),rights:config.rights,grant:config.grant,archived_at:null,withdrawn_at:null,history_completeness:'unknown'};
const root=await fs.mkdtemp(path.join(evidence,'brain-consumer-'));
for(const dir of ['sources','imports'])await fs.mkdir(path.join(root,dir));
const pack=buildSourcePack({record,rawText:version.raw_text,producerCommit:'a'.repeat(40),trustedConfig:config,scope,purpose:'local_brain_processing',recipient:'brain-local'});
await writePackDirectory(path.join(root,'source-pack'),pack.files);
const database=path.join(root,'brain.sqlite');const binding={external_actor:scope.user_id,local_actor:'owner'};
let store,shadow;
try{
 const open=()=>{store=new LocalConsoleStore({path:database,snapshots:path.join(root,'sources')});shadow=new ShadowStore({databasePath:path.join(root,'shadow.sqlite'),mainDatabasePath:database});return new BrainBridge({store,importsRoot:path.join(root,'imports'),scope,actorBinding:binding,trustedConfigs:[config],shadow,materialMode:'fixture'});};
 const bridge=open();assert.equal((await bridge.importPack(path.join(root,'source-pack'))).status,'accepted');
 const consumer=new FeedbackConsumer({store,scope,actorBinding:binding});
 await fs.writeFile(path.join(root,'feedback-transfer.json'),JSON.stringify({schema_name:'pa-feedback-transfer',schema_version:'1.0',owner_scope:scope,events:events.toReversed()}));
 const first=await consumeFeedbackFile(consumer,path.join(root,'feedback-transfer.json'),path.join(root,'receipts-first.json'),{scope});assert.equal(first.status,'accepted');assert.equal(first.next_cursor,5);
 assert.equal(store.bridgeRecords('external_feedback').length,5);
 assert.deepEqual(new Set(store.bridgeRecords('external_feedback').map(v=>v.decision)),new Set(events.map(v=>v.event_type)));
 shadow.close();store.close(true);open();
 const replay=await consumeFeedbackFile(new FeedbackConsumer({store,scope,actorBinding:binding}),path.join(root,'feedback-transfer.json'),path.join(root,'receipts-replay.json'),{scope});
 assert.equal(replay.status,'accepted');assert.ok(replay.receipts.every(r=>r.status==='duplicate'));assert.equal(store.bridgeRecords('external_feedback').length,5);
 assert.ok(store.bridgeRecords('external_feedback').every(v=>v.plan_id===null&&v.origin==='pa_reader'));
 await fs.writeFile(path.join(evidence,'brain-consumer-receipts.json'),JSON.stringify({status:'passed',method:'actual PA PostgreSQL value events → unchanged Brain consumer / restart / replay',first,replay},null,2)+'\n');
 console.log(JSON.stringify({status:'passed',labels:5,restart_replay:'duplicate',brainRoot,root}));
}finally{shadow?.close();store?.close(true);globalThis.fetch=originalFetch;}
