// Real-migration bootstrap for the local conformance harness must build the whole
// PA schema on a bare PostgreSQL and leave the bridge and reader ready.
//   node --test apps/web/scripts/test-bridge-local-schema.mjs   (needs PostgreSQL 17 binaries; PG_BIN overrides the path)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {realMigrationSteps,recordVersion,PSQL_VARIABLES,LEGACY_BASELINE_FILES,LEGACY_INTERLEAVED} from './bridge/local-schema.mjs';
import {parseCapture} from '../app/api/lib/knowledge/capture-contract.js';
import {randomUUID} from 'node:crypto';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const pg=process.env.PG_BIN||(await fs.access('/opt/homebrew/opt/postgresql@17/bin').then(()=>'/opt/homebrew/opt/postgresql@17/bin',()=>execFileSync('pg_config',['--bindir'],{encoding:'utf8'}).trim()));
const port=String(55443+Math.floor(Math.random()*300));

test('step list is ordered, complete and free of rollback files',async()=>{
 const steps=await realMigrationSteps(repo);
 const names=steps.map(s=>s.name);
 assert.equal(names[0],'platform-scaffold');assert.equal(names[1],'base-tables');
 for(const f of LEGACY_BASELINE_FILES)assert.ok(names.includes('legacy/'+f),f);
 for(const [,f] of LEGACY_INTERLEAVED)assert.ok(names.includes('legacy/'+f),f);
 assert.ok(names.every(n=>!n.includes('rollback')));
 const versions=steps.filter(s=>s.version).map(s=>s.version);
 assert.deepEqual(versions,[...versions].sort());
 assert.equal(versions.length,(await fs.readdir(join(repo,'supabase/migrations'))).filter(n=>n.endsWith('.sql')).length);
 // 0017–0019 sit after their 0016 twin and before the 0020 canonical tables.
 const i16=names.indexOf('supabase/20260703191800_articles_queue_drop_owner_default.sql'),i17=names.indexOf('legacy/0017-knowledge-action-loop.sql'),i20=names.findIndex(n=>n.includes('knowledge_canonical_tables'));
 assert.ok(i16<i17&&i17<i20);
});

test('applies on a bare UTF-8 cluster; bridge and reader report ready; ledger matches',async()=>{
 const root=await fs.mkdtemp('/tmp/pa-schema-test-'),socket=join(root,'socket');await fs.mkdir(socket,{mode:0o700});
 // One explicit bootstrap user for initdb and psql: CI exports PGUSER=postgres, which would otherwise diverge from the OS user initdb picks.
 const {PGUSER:_u,PGPASSWORD:_p,PGHOST:_h,PGPORT:_o,PGDATABASE:_d,...rest}=process.env;const env={...rest,LC_ALL:'en_US.UTF-8',LANG:'en_US.UTF-8'};const owner='pa_schema_test';
 execFileSync(join(pg,'initdb'),['-D',join(root,'pg'),'-U',owner,'-A','trust','-E','UTF8','--locale=C'],{stdio:'ignore',env});
 execFileSync(join(pg,'pg_ctl'),['-D',join(root,'pg'),'-l',join(root,'postgres.log'),'-o',`-k ${socket} -h '' -p ${port}`,'start'],{stdio:'ignore',env});
 const sql=s=>execFileSync(join(pg,'psql'),['-h',socket,'-p',port,'-U',owner,'-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1',...PSQL_VARIABLES],{input:s,encoding:'utf8',env}).trim();
 try{
  const steps=await realMigrationSteps(repo);
  for(const step of steps){sql(step.sql);if(step.version)sql(recordVersion(step.version));}
  assert.deepEqual(JSON.parse(sql('select public.pa_bridge_ready()')),{ready:true,version:'1.0',canonical_reader:true});
  assert.equal(sql('select public.pa_reader_ready()'),'t');
  assert.equal(Number(sql('select count(*) from supabase_migrations.schema_migrations')),steps.filter(s=>s.version).length);
  // Explicit revokes in migrations survive the default-privilege stand-in.
  assert.equal(sql("select has_function_privilege('anon','public.pa_bridge_ready()','execute')"),'f');
  assert.equal(sql("select has_function_privilege('authenticated','public.pa_bridge_ready()','execute')"),'f');
  assert.equal(sql("select has_function_privilege('service_role','public.pa_bridge_ready()','execute')"),'t');
  // Table shape the app writes through (S3.4 harness insert).
  for(const col of ['user_id','title','content','url','summary','channel','source_type','bridge_revision'])assert.equal(sql(`select count(*) from information_schema.columns where table_name='saved_urls' and column_name='${col}'`),'1',col);
 }finally{execFileSync(join(pg,'pg_ctl'),['-D',join(root,'pg'),'-m','immediate','stop'],{stdio:'ignore',env});await fs.rm(root,{recursive:true,force:true});}
});

test('bridge snapshot and export carry the canonical revision body for a capture-v2 item, not the legacy placeholder',async()=>{
 const root=await fs.mkdtemp('/tmp/pa-schema-test-'),socket=join(root,'socket');await fs.mkdir(socket,{mode:0o700});
 const {PGUSER:_u,PGPASSWORD:_p,PGHOST:_h,PGPORT:_o,PGDATABASE:_d,...rest}=process.env;const env={...rest,LC_ALL:'en_US.UTF-8',LANG:'en_US.UTF-8'};const owner='pa_schema_test';
 const port2=String(Number(port)+1);
 execFileSync(join(pg,'initdb'),['-D',join(root,'pg'),'-U',owner,'-A','trust','-E','UTF8','--locale=C'],{stdio:'ignore',env});
 execFileSync(join(pg,'pg_ctl'),['-D',join(root,'pg'),'-l',join(root,'postgres.log'),'-o',`-k ${socket} -h '' -p ${port2}`,'start'],{stdio:'ignore',env});
 const sql=s=>execFileSync(join(pg,'psql'),['-h',socket,'-p',port2,'-U',owner,'-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1',...PSQL_VARIABLES],{input:s,encoding:'utf8',env}).trim();
 const lit=v=>"'"+String(v).replaceAll("'","''")+"'";
 try{
  for(const step of await realMigrationSteps(repo)){sql(step.sql);if(step.version)sql(recordVersion(step.version));}
  const uid=randomUUID(),body='Explicit file delivery preserves the original event identifier.\nA durable consumer receipt confirms storage before the producer marks delivery.\n';
  sql(`insert into auth.users(id,email) values('${uid}','t@example.test'); insert into public.knowledge_capture_account(user_id,capture_epoch) values('${uid}',1); select public.activate_knowledge_legacy_write_fence('${uid}',1);`);
  const capture=parseCapture({type:'text',content:body,channel:'manual',capture:{contract_version:2,client_event_uuid:randomUUID(),capture_epoch:1,captured_at:new Date().toISOString(),capture_timezone:'UTC',intent:'manual',supplied_body:{format:'text',text:body,coverage:'full_page'}}});
  const result=JSON.parse(sql(`select public.knowledge_capture('${uid}',${lit(JSON.stringify(capture))}::jsonb,'manual')`));
  const item=result.canonical.content_item_id;
  const saved=sql(`select saved_url_id from public.content_item where id='${item}'`),canonical=sql(`select canonical_id from public.content_item where id='${item}'`);
  assert.equal(sql(`select content from public.saved_urls where id='${saved}'`),'Unverified capture; extraction pending.'); // legacy row still holds the placeholder
  const bridged=JSON.parse(sql(`select public.pa_bridge_capture('${uid}','${saved}','${canonical}','t',null,'manual','knowledge',null,true)`));
  const version=JSON.parse(sql(`select to_jsonb(v) from public.pa_source_version v where version_id='${bridged.versionId}'`));
  assert.equal(version.extraction_status,'available');
  assert.equal(version.raw_text,body); // the canonical revision body, not the placeholder
  const grant=randomUUID(),scope={user_id:uid,workspace_id:null};
  sql(`insert into public.pa_bridge_grant values('${uid}','${grant}','${canonical}',${lit(JSON.stringify({policy_id:randomUUID(),version:'1.0',owner_scope:scope,classification:'public',external_processing:'deny',allowed_processors:[],redistribution:'allowed',basis_ref:'test',approved_by:uid,approved_at:new Date().toISOString(),valid_until:new Date(Date.now()+86400000).toISOString()}))}::jsonb,${lit(JSON.stringify({grant_id:grant,scope,input_selector:{source_ids:[canonical],domains:[]},purpose:'local_brain_processing',recipient_system:'brain-local',valid_until:new Date(Date.now()+86400000).toISOString(),basis_ref:'test',confirmed_by:uid,confirmed_at:new Date().toISOString()}))}::jsonb)`);
  const exported=JSON.parse(sql(`select public.pa_bridge_export_snapshot('${uid}','${saved}',null,'${grant}')`));
  assert.equal(exported.version.raw_text,body);
  assert.equal(exported.version.version_id,bridged.versionId);
  // Re-capture is idempotent: same body → same version.
  const again=JSON.parse(sql(`select public.pa_bridge_capture('${uid}','${saved}','${canonical}','t',null,'manual','knowledge',null,true)`));
  assert.equal(again.versionId,bridged.versionId);
  // The legacy placeholder is not snapshot-able once a canonical body exists (snapshot and consumers must agree).
  assert.throws(()=>sql(`select public.pa_bridge_snapshot('${uid}','${item}','${saved}','Unverified capture; extraction pending.',true)`),/revision_conflict/);
  // The Reader context reports the same canonical hash, so an imported result pack matches.
  const ctx=JSON.parse(sql(`select public.pa_reader_context('${uid}','${saved}')`));
  assert.equal(ctx.sources[0].content_hash,sql(`select encode(sha256(convert_to(${lit(body)},'UTF8')),'hex')`));
  assert.equal(ctx.sources[0].raw_sha256,ctx.sources[0].content_hash);
  // The current-body hash the app compares against must be the canonical body's.
  assert.equal(sql(`select public.pa_bridge_current_body_sha256('${uid}','${saved}')`),sql(`select encode(sha256(convert_to(${lit(body)},'UTF8')),'hex')`));
 }finally{execFileSync(join(pg,'pg_ctl'),['-D',join(root,'pg'),'-m','immediate','stop'],{stdio:'ignore',env});await fs.rm(root,{recursive:true,force:true});}
});

test('the canonical-body rollback restores the legacy snapshot rules and leaves the bridge ready',async()=>{
 const root=await fs.mkdtemp('/tmp/pa-schema-test-'),socket=join(root,'socket');await fs.mkdir(socket,{mode:0o700});
 const {PGUSER:_u,PGPASSWORD:_p,PGHOST:_h,PGPORT:_o,PGDATABASE:_d,...rest}=process.env;const env={...rest,LC_ALL:'en_US.UTF-8',LANG:'en_US.UTF-8'};const owner='pa_schema_test';
 const port3=String(Number(port)+2);
 execFileSync(join(pg,'initdb'),['-D',join(root,'pg'),'-U',owner,'-A','trust','-E','UTF8','--locale=C'],{stdio:'ignore',env});
 execFileSync(join(pg,'pg_ctl'),['-D',join(root,'pg'),'-l',join(root,'postgres.log'),'-o',`-k ${socket} -h '' -p ${port3}`,'start'],{stdio:'ignore',env});
 const sql=s=>execFileSync(join(pg,'psql'),['-h',socket,'-p',port3,'-U',owner,'-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1',...PSQL_VARIABLES],{input:s,encoding:'utf8',env}).trim();
 try{
  for(const step of await realMigrationSteps(repo)){sql(step.sql);if(step.version)sql(recordVersion(step.version));}
  assert.equal(sql("select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('pa_bridge_canonical_body','pa_bridge_current_body_sha256')"),'2');
  sql(await fs.readFile(join(repo,'supabase/rollbacks/20260926090000_pa_bridge_canonical_body.sql'),'utf8'));
  assert.equal(sql("select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('pa_bridge_canonical_body','pa_bridge_current_body_sha256')"),'0');
  assert.deepEqual(JSON.parse(sql('select public.pa_bridge_ready()')),{ready:true,version:'1.0',canonical_reader:true});
  assert.equal(sql('select public.pa_reader_ready()'),'t');
 }finally{execFileSync(join(pg,'pg_ctl'),['-D',join(root,'pg'),'-m','immediate','stop'],{stdio:'ignore',env});await fs.rm(root,{recursive:true,force:true});}
});
