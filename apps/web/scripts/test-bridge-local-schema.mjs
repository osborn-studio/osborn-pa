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
