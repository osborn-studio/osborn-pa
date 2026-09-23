import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { parseCapture } from '../app/api/lib/knowledge/capture-contract.js';

// Disposable local PostgreSQL only. No application environment, credentials,
// external provider, or production database. Same harness pattern as write-fence.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGTZ = 'UTC'; env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_bridge_canonical_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding:'utf8', env, maxBuffer:16*1024*1024, stdio:['pipe','pipe','pipe'] }).trim();
const sql = input => call(database, input);
const parallelSql = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], {encoding:'utf8',env})).stdout.trim();
const file = path => readFileSync(new URL(path,import.meta.url),'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern=/permission denied/) => {
  let failure; try { sql(statement); } catch(error) { failure=error; }
  assert.ok(failure,'Expected SQL failure'); assert.match(String(failure.stderr || failure.message),pattern);
};
const user=randomUUID(), other=randomUUID();
const migration='../../../supabase/migrations/20260921030000_knowledge_reader_status.sql';
const rollback='../../../supabase/rollbacks/20260921030000_knowledge_reader_status.sql';
const rpc = (name, params) => `SET ROLE service_role; SELECT public.${name}(${params.join(',')});`;
const commandSql = (saved, status, event=randomUUID(), who=user) => rpc('knowledge_legacy_reader_status',[q(who),q(saved),q(event),q(status)]);
const command = (...values) => JSON.parse(sql(commandSql(...values)));
const reading = item => JSON.parse(sql(`SET timezone='UTC'; SELECT to_jsonb(r) FROM knowledge_reader_state r WHERE item_id=${q(item)}`) || 'null');
const fullHash = saved => sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
const snapshot = (tables, savedStatuses=false) => sql(`SET timezone='UTC'; SELECT jsonb_build_object(${tables.map(t=>`${q(t)},(SELECT jsonb_agg(${t==='saved_urls' && !savedStatuses ? "to_jsonb(x)-ARRAY['read_at','starred_at','archived_at']" : 'to_jsonb(x)'} ORDER BY to_jsonb(x)::text) FROM ${t} x)`).join(',')})`);
const immutableTables=['saved_urls','articles_queue','knowledge_content_revision','content_item','knowledge_legacy_import',
  'source_asset','knowledge_capture_account','knowledge_capture_receipt','knowledge_collection_event','knowledge_value_feedback','knowledge_job'];
const atomicTables=['saved_urls','knowledge_reader_state','knowledge_legacy_reader_receipt','activity_events'];
const activityCount = saved => Number(sql(`SELECT count(*) FROM activity_events WHERE entity_id=${q(saved)}`));
const readerCommand = (item, action, payload, version) => JSON.parse(sql(rpc('knowledge_reader_command',[
  q(user),q(item),q(randomUUID()),q(action),q(JSON.stringify(payload)),String(version),
])));
function fixture(who=user, legacy={}) {
  const saved=randomUUID(), url=`https://synthetic.test/${saved}`;
  sql(`INSERT INTO saved_urls(id,user_id,url,title,content,channel,read_at,starred_at,archived_at)
    VALUES(${q(saved)},${q(who)},${q(url)},'Synthetic title','Synthetic original','web',
      ${legacy.read_at?q(legacy.read_at):'null'},${legacy.starred_at?q(legacy.starred_at):'null'},${legacy.archived_at?q(legacy.archived_at):'null'});`);
  const hash=fullHash(saved);
  const imported=JSON.parse(sql(rpc('knowledge_legacy_import_apply',[q(who),q(saved),q(hash),q(url),'1'])));
  assert.equal(imported.ok,true);
  return {saved,item:imported.item_id,revision:imported.revision_id,hash};
}
async function waitSleeping(prefix) {
  for(let attempt=0;attempt<200;attempt++) {
    if(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE ${q(prefix+'%')} AND wait_event='PgSleep'`)==='1') return;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  throw new Error('fixture transaction did not acquire lock');
}
let created=false;
try {
  call('postgres',`CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created=true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(user)}),(${q(other)});
    CREATE TABLE public.workspace(id uuid PRIMARY KEY);
    CREATE FUNCTION public.my_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;
    CREATE FUNCTION public.my_writable_workspace_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid WHERE false $$;`);
  sql(file('fixtures/knowledge-legacy-catalog-20260920.sql'));
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  for (const name of ['20260913160000_knowledge_foundation.sql','20260913161000_knowledge_reader_commands.sql',
    '20260913162000_knowledge_score_jobs.sql','20260913163000_knowledge_activity.sql',
    '20260913163500_knowledge_revision_hash_guard.sql','20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/'+name));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  for (const name of ['20260913164500_knowledge_queue_status.sql','20260913165000_knowledge_capture.sql',
    '20260920150000_knowledge_extraction_jobs.sql','20260920160000_knowledge_legacy_backfill.sql',
    '20260920170000_knowledge_legacy_capture.sql','20260921000000_knowledge_materialization.sql',
    '20260921010000_knowledge_legacy_write_fence.sql']) sql(file('../../../supabase/migrations/'+name));
  // Enforce the real preexisting activity contract, including a missing-schema failure.
  fails(file(migration), /READER_ACTIVITY_SCHEMA_REQUIRED/);
  sql(file('migrations/0017-knowledge-action-loop.sql'));
  sql(file(migration)); sql(file(migration));
  assert.equal(sql('SELECT count(*) FROM knowledge_legacy_write_policies'),'0');
  sql('ALTER TABLE content_item ADD COLUMN IF NOT EXISTS workspace_id uuid;');
  for (const name of ['20260922090000_pa_bridge.sql','20260922120000_pa_reader_bridge.sql','20260923090000_pa_bridge_canonical_reader.sql']) sql(file('../../../supabase/migrations/'+name));
  sql('GRANT SELECT,UPDATE ON saved_urls TO service_role;');
  assert.equal(JSON.parse(sql('SET ROLE service_role; SELECT pa_bridge_ready()')).ready,true);
  for (const role of ['anon','authenticated']) {
    assert.equal(sql(`SELECT has_function_privilege(${q(role)},'public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz)','EXECUTE')`),'f');
    assert.equal(sql(`SELECT has_function_privilege(${q(role)},'public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean)','EXECUTE')`),'f');
  }
  const first=fixture(), foreign=fixture(other);
  const workspace=randomUUID();
  sql(`INSERT INTO workspace(id) VALUES(${q(workspace)}); UPDATE content_item SET workspace_id=${q(workspace)} WHERE id=${q(first.item)}`);
  sql(`SELECT activate_knowledge_legacy_write_fence(${q(user)},1)`);
  const bridgeSql=(status,event=randomUUID(),expected=Number(sql(`SELECT bridge_revision FROM saved_urls WHERE id=${q(first.saved)}`)))=>rpc('pa_bridge_event',[q(user),q(first.saved),q(event),q(status),String(expected)]);
  assert.equal(JSON.parse(sql(bridgeSql('knowledge.read'))).error,'source_unavailable');
  sql(rpc('pa_bridge_capture',[q(user),q(first.saved),q(randomUUID()),q('Ignored title'),'null','null','null','null','true']));
  assert.equal(sql("SELECT knowledge_fence_private.matches('INSERT','saved_urls',null,'{}','{}')"),'f');
  const event=randomUUID();
  const request=bridgeSql('knowledge.read',event,0);
  const read=JSON.parse(sql(request));
  assert.equal(read.event.state_revision,1);
  assert.equal(read.event.owner_scope.workspace_id,workspace);
  sql(`UPDATE pa_source_link SET content_item_id=${q(foreign.item)} WHERE saved_url_id=${q(first.saved)}`);
  assert.equal(JSON.parse(sql(bridgeSql('knowledge.starred'))).error,'source_unavailable');
  sql(`UPDATE pa_source_link SET content_item_id=${q(first.item)} WHERE saved_url_id=${q(first.saved)}`);
  assert.ok(reading(first.item).read_at);
  assert.equal(activityCount(first.saved),1);
  assert.equal(JSON.parse(sql(request)).status,'duplicate');
  assert.equal(activityCount(first.saved),1);
  assert.equal(JSON.parse(sql(bridgeSql('knowledge.read'))).event.state_revision,2,'no-op advances bridge CAS exactly once');
  assert.equal(activityCount(first.saved),1,'no-op cannot fabricate a state change');
  const legacyId=randomUUID();
  const legacy=command(first.saved,'unread',legacyId);
  assert.equal(legacy.reader_state.read_at,null);
  assert.equal(sql(`SELECT bridge_revision FROM saved_urls WHERE id=${q(first.saved)}`),'3');
  fails(bridgeSql('knowledge.unread',legacyId,3),/idempotency_conflict/);
  const rejectedId=randomUUID();
  const rejectedRequest=bridgeSql('knowledge.starred',rejectedId,2);
  const rejection=JSON.parse(sql(rejectedRequest));
  assert.equal(rejection.error,'revision_conflict'); assert.equal(rejection.event_absent,true);
  assert.deepEqual(JSON.parse(sql(rejectedRequest)),rejection);
  fails(commandSql(first.saved,'star',rejectedId),/IDEMPOTENCY_CONFLICT/);
  fails(`SET ROLE service_role; SELECT pa_bridge_event_apply(${q(user)},${q(first.saved)},${q(randomUUID())},'knowledge.starred',3)`,/permission denied/);
  assert.equal(JSON.parse(sql(bridgeSql('knowledge.starred'))).event.state_revision,4);
  assert.ok(reading(first.item).starred_at);
  fails(`SET ROLE service_role; UPDATE saved_urls SET read_at=now() WHERE id=${q(first.saved)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  fails(`SET ROLE service_role; UPDATE saved_urls SET bridge_revision=99 WHERE id=${q(first.saved)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  const captured=JSON.parse(sql(rpc('pa_bridge_capture',[q(user),q(first.saved),q(randomUUID()),q('DO NOT OVERWRITE'),q('https://wrong.test'),'null','null','null','true'])));
  assert.equal(captured.contentItemId,first.item);
  assert.equal(sql(`SELECT title_norm FROM content_item WHERE id=${q(first.item)}`),'Synthetic title');
  assert.equal(sql(`SELECT count(*) FROM knowledge_fence_private.write_context`),'0');
  const stateBefore=snapshot(['saved_urls','knowledge_reader_state','activity_events','pa_bridge_outbox'],true);
  sql(`CREATE FUNCTION test_reject_bridge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic_outbox_failure'; END $$;
    CREATE TRIGGER reject_bridge BEFORE INSERT ON pa_bridge_outbox FOR EACH ROW EXECUTE FUNCTION test_reject_bridge();`);
  fails(bridgeSql('knowledge.unstarred'),/synthetic_outbox_failure/);
  assert.equal(snapshot(['saved_urls','knowledge_reader_state','activity_events','pa_bridge_outbox'],true),stateBefore,'outbox failure rolls back canonical reader and receipt');
  sql('DROP TRIGGER reject_bridge ON pa_bridge_outbox');
  const concurrent=bridgeSql('knowledge.unstarred');
  const results=await Promise.all([parallelSql(concurrent),parallelSql(concurrent)]);
  assert.deepEqual(results.map(r=>JSON.parse(r).status).sort(),['accepted','duplicate']);
  const controlId=randomUUID();
  const control=JSON.parse(sql(bridgeSql('source.withdrawn',controlId)));
  assert.ok(control.event.state_after.withdrawn_at);
  const valueId=randomUUID();
  const valueRequest=rpc('pa_bridge_event',[q(user),q(first.saved),q(valueId),q('reading.value.defer'),String(control.event.state_revision),q(JSON.stringify({phase:'after_reading',reason:'Synthetic check',rubric_version:'pa-reading-value/1.0'}))]);
  const deniedValue=JSON.parse(sql(valueRequest));
  assert.equal(deniedValue.error,'source_withdrawn');assert.equal(deniedValue.event_absent,true);
  command(first.saved,'read');
  assert.deepEqual(JSON.parse(sql(valueRequest)),deniedValue,'late retry cannot resurrect the rejected value event');
  fails(commandSql(first.saved,'unread',controlId),/IDEMPOTENCY_CONFLICT/);
  command(first.saved,'unread');
  // New canonical capture inserts must still satisfy the closed write permit.
  const captureInput=parseCapture({type:'url',content:'https://synthetic.test/after-bridge',channel:'web',capture:{contract_version:2,capture_epoch:1,client_event_uuid:randomUUID(),captured_at:'2026-09-23T01:00:00Z',capture_timezone:'UTC',intent:'manual'}},{now:new Date('2026-09-23T02:00:00Z')});
  const captureResult=JSON.parse(sql(rpc('knowledge_capture',[q(user),q(JSON.stringify(captureInput)),q('manual')])));
  assert.equal(captureResult.ok,true);
  const beforeRollback=snapshot(['saved_urls','knowledge_reader_state','pa_bridge_outbox'],true);
  sql(file('../../../supabase/rollbacks/20260923090000_pa_bridge_canonical_reader.sql'));
  assert.equal(JSON.parse(sql('SET ROLE service_role; SELECT pa_bridge_ready()')).ready,false);
  fails(bridgeSql('knowledge.starred'),/permission denied/);
  assert.equal(snapshot(['saved_urls','knowledge_reader_state','pa_bridge_outbox'],true),beforeRollback);
  command(first.saved,'read');
  sql(file('../../../supabase/migrations/20260923090000_pa_bridge_canonical_reader.sql'));
  assert.equal(JSON.parse(sql('SET ROLE service_role; SELECT pa_bridge_ready()')).ready,true);
  assert.equal(JSON.parse(sql(request)).status,'duplicate');
  console.log('PASS PostgreSQL bridge/canonical integration: active write fence, legacy/bridge interleaving, CAS, no-op, duplicate/concurrent receipt, atomic rollback, canonical identity, new captures');
} finally {
  if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`);
}
