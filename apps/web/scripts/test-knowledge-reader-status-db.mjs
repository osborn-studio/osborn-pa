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
const database = `pa_reader_status_test_${randomUUID().replaceAll('-', '')}`;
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
  const first=fixture(), sibling=fixture(), foreign=fixture(other);
  const unimported=randomUUID();
  sql(`INSERT INTO saved_urls(id,user_id,url) VALUES(${q(unimported)},${q(user)},'https://synthetic.test/unimported')`);
  fails(commandSql(unimported,'read'), /CANONICAL_IMPORT_REQUIRED/);
  fails(commandSql(first.saved,'read',randomUUID(),other), /READER_NOT_FOUND/);
  fails(commandSql(foreign.saved,'star'), /READER_NOT_FOUND/);
  fails(commandSql(first.saved,'complete'), /INVALID_READER_STATUS/);
  fails(`BEGIN ISOLATION LEVEL REPEATABLE READ; ${commandSql(first.saved,'read')}`, /READER_READ_COMMITTED_REQUIRED/);
  for(const role of ['anon','authenticated','service_role']) {
    for(const statement of ['INSERT INTO knowledge_legacy_reader_receipt DEFAULT VALUES',
      "UPDATE knowledge_legacy_reader_receipt SET status='unread'", 'DELETE FROM knowledge_legacy_reader_receipt',
      'TRUNCATE knowledge_legacy_reader_receipt','SELECT * FROM knowledge_legacy_reader_receipt']) fails(`SET ROLE ${role}; ${statement}`);
    fails(`SET ROLE ${role}; SELECT knowledge_fence_private.permit(${q(user)},'saved_urls','UPDATE',${q(first.saved)},'{"read_at":null}')`);
    if(role!=='service_role') fails(`SET ROLE ${role}; SELECT knowledge_legacy_reader_status(${q(user)},${q(first.saved)},${q(randomUUID())},'read')`);
  }
  // Same-user FKs defend even against incorrectly authored trusted SQL.
  const rawReceipt=(saved,item)=>`INSERT INTO knowledge_legacy_reader_receipt(user_id,event_uuid,saved_url_id,item_id,status,result)
    VALUES(${q(user)},${q(randomUUID())},${q(saved)},${q(item)},'read','{}')`;
  fails(rawReceipt(first.saved,foreign.item), /foreign key/);
  // Receipt ownership is canonical (user,item); the service-only command resolves
  // saved ID ownership and mapping. No import FK: new captures are not imports.

  // Preserve original/provenance bytes, queues, capture epochs and heatmap history.
  sql(`INSERT INTO articles_queue(user_id,title,content,folder,filename,source_url,status)
    VALUES(${q(user)},'Synthetic queued title','Synthetic queued original','00-inbox','fixture.md','https://synthetic.test/queue','pending')`);
  const immutableBefore=snapshot(immutableTables);
  const readEvent=randomUUID(), read=command(first.saved,'read',readEvent);
  assert.equal(read.ok,true); assert.equal(read.changed,true); assert.equal(read.id,first.saved);
  assert.equal(read.canonical.content_item_id,first.item);
  assert.equal(read.reader_state.completed_at,null); assert.equal(read.reader_state.progress_anchor,null);
  assert.equal(read.reader_state.legacy_status_baseline_hash,first.hash);
  assert.equal(read.reader_state.legacy_status_projection_hash,fullHash(first.saved));
  const noOpBefore=reading(first.item), countBefore=activityCount(first.saved);
  assert.equal(command(first.saved,'read').changed,false);
  assert.deepEqual(reading(first.item),noOpBefore); assert.equal(activityCount(first.saved),countBefore);
  const unread=command(first.saved,'unread'); assert.equal(unread.reader_state.read_at,null);
  assert.deepEqual(command(first.saved,'read',readEvent),read,'replay returns the original stored result');
  assert.equal(reading(first.item).read_at,null,'old receipt cannot undo newer unread');
  fails(commandSql(first.saved,'unread',readEvent),/IDEMPOTENCY_CONFLICT/);
  fails(commandSql(sibling.saved,'read',readEvent),/IDEMPOTENCY_CONFLICT/);
  const archive=command(first.saved,'archive'); assert.ok(archive.reader_state.read_at);
  assert.ok(archive.reader_state.archived_at); assert.equal(archive.reader_state.completed_at,null);
  const unreadArchived=command(first.saved,'unread'); assert.equal(unreadArchived.reader_state.read_at,null);
  assert.equal(unreadArchived.reader_state.archived_at,archive.reader_state.archived_at);
  const rearchive=command(first.saved,'archive'); assert.equal(rearchive.changed,true,'archive marks a previously unread archive read again');
  assert.equal(rearchive.reader_state.archived_at,archive.reader_state.archived_at,'retain original archived timestamp');
  const unarchive=command(first.saved,'unarchive'); assert.equal(unarchive.reader_state.read_at,rearchive.reader_state.read_at);
  assert.equal(unarchive.reader_state.archived_at,null);
  command(first.saved,'read'); const readTime=reading(first.item).read_at;
  command(first.saved,'archive'); assert.equal(reading(first.item).read_at,readTime,'archive preserves existing read timestamp');
  command(first.saved,'unarchive'); assert.equal(reading(first.item).read_at,readTime,'unarchive preserves read');
  const star=command(first.saved,'star'); assert.ok(star.reader_state.starred_at);
  const noStar=command(first.saved,'star'); assert.equal(noStar.changed,false);
  assert.equal(noStar.reader_state.starred_at,star.reader_state.starred_at);
  command(first.saved,'unstar'); assert.equal(reading(first.item).starred_at,null);
  assert.equal(snapshot(immutableTables),immutableBefore);
  const events=JSON.parse(sql(`SELECT jsonb_agg(event_type ORDER BY id) FROM activity_events WHERE entity_id=${q(first.saved)}`));
  assert.deepEqual(events,['knowledge.read','knowledge.unread','knowledge.archived','knowledge.unread',
    'knowledge.archived','knowledge.unarchived','knowledge.archived','knowledge.unarchived','knowledge.starred','knowledge.unstarred']);
  assert.equal(sql(`SELECT count(*) FROM activity_events WHERE user_id<>${q(user)} OR entity_type<>'knowledge' OR entity_id<>${q(first.saved)} OR source_channel<>'web'`),'0');

  for(const status of ['read','unread','star','unstar','archive','unarchive']) {
    command(first.saved,status);
    const before=reading(first.item), events=activityCount(first.saved);
    assert.equal(command(first.saved,status).changed,false);
    assert.deepEqual(reading(first.item),before); assert.equal(activityCount(first.saved),events);
  }
  assert.equal(snapshot(immutableTables),immutableBefore);

  // Bootstrap once from all three legacy fields; preserve explicit completion,
  // progress, feedback and their optimistic version conflict behavior.
  const stamp='2024-01-02T03:04:05Z', seeded=fixture(user,{read_at:stamp,starred_at:stamp,archived_at:stamp});
  const opened=reading(seeded.item);
  const progress=readerCommand(seeded.item,'progress',{revision_id:seeded.revision,anchor:{paragraph:3}},opened.row_version);
  const complete=readerCommand(seeded.item,'complete',{},progress.row_version);
  readerCommand(seeded.item,'value',{phase:'after_read',value:75},0);
  const bootstrapBefore=snapshot(immutableTables);
  const seededResult=command(seeded.saved,'archive'); assert.equal(seededResult.changed,false);
  const state=seededResult.reader_state;
  for(const key of ['read_at','starred_at','archived_at']) assert.equal(new Date(state[key]).toISOString(),new Date(stamp).toISOString());
  for(const key of ['opened_at','completed_at','progress_revision_id','progress_anchor']) assert.deepEqual(state[key],complete[key]);
  assert.equal(state.row_version,complete.row_version); assert.equal(activityCount(seeded.saved),0);
  assert.equal(snapshot(immutableTables),bootstrapBefore);
  const transitioned=command(seeded.saved,'unstar').reader_state;
  for(const key of ['opened_at','completed_at','progress_revision_id','progress_anchor']) assert.deepEqual(transitioned[key],complete[key]);
  assert.equal(snapshot(immutableTables),bootstrapBefore);
  const reopened=readerCommand(seeded.item,'reopen',{},transitioned.row_version);
  for(const key of ['read_at','starred_at','archived_at','legacy_status_initialized_at','legacy_status_saved_id','legacy_status_baseline_hash','legacy_status_projection_hash'])
    assert.deepEqual(reopened[key],transitioned[key],'canonical command preserves '+key);
  assert.equal(reopened.completed_at,null);
  command(seeded.saved,'unarchive'); command(seeded.saved,'unread');
  assert.equal(reading(seeded.item).legacy_status_initialized_at,state.legacy_status_initialized_at,'never bootstrap twice');
  assert.deepEqual(reading(seeded.item).progress_anchor,{paragraph:3});

  // A legacy metadata change before initialization becomes an explicit separate
  // baseline, never a rewrite of import evidence. Owned status drift fails closed.
  const preinit=fixture(); sql(`UPDATE saved_urls SET title='Pre-init title',read_at=${q(stamp)} WHERE id=${q(preinit.saved)}`);
  const preHash=fullHash(preinit.saved), init=command(preinit.saved,'read');
  assert.equal(init.changed,false); assert.equal(init.reader_state.legacy_status_baseline_hash,preHash);
  assert.equal(sql(`SELECT source_hash FROM knowledge_legacy_import WHERE saved_url_id=${q(preinit.saved)}`),preinit.hash);
  for(const patch of ['read_at=null','starred_at=now()','archived_at=now()']) {
    const drift=fixture(); command(drift.saved,'read'); sql(`UPDATE saved_urls SET ${patch} WHERE id=${q(drift.saved)}`);
    const before=snapshot(atomicTables,true);
    fails(commandSql(drift.saved,'star'), /LEGACY_READER_DRIFT/); assert.equal(snapshot(atomicTables,true),before);
  }
  for(const patch of ["title='Allowed metadata'","content='New original from another writer'","digest='{}'"]) {
    const metadata=fixture(); command(metadata.saved,'read'); sql(`UPDATE saved_urls SET ${patch} WHERE id=${q(metadata.saved)}`);
    const original=sql(`SELECT to_jsonb(s)-ARRAY['read_at','starred_at','archived_at'] FROM saved_urls s WHERE id=${q(metadata.saved)}`);
    assert.equal(command(metadata.saved,'star').changed,true,'unrelated legacy data does not freeze status');
    assert.equal(sql(`SELECT to_jsonb(s)-ARRAY['read_at','starred_at','archived_at'] FROM saved_urls s WHERE id=${q(metadata.saved)}`),original);
    assert.equal(sql(`SELECT source_hash FROM knowledge_legacy_import WHERE saved_url_id=${q(metadata.saved)}`),metadata.hash);
  }
  const uninitialized=fixture();
  assert.equal(reading(uninitialized.item),null);
  const legacyOnly=command(uninitialized.saved,'read');
  assert.equal(legacyOnly.reader_state.opened_at,null);assert.equal(legacyOnly.reader_state.row_version,0);
  assert.ok(readerCommand(uninitialized.item,'complete',{},0).completed_at,'CAS read before legacy bootstrap remains valid');
  const removed=fixture(); sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(removed.item)}`);
  fails(commandSql(removed.saved,'read'),/CANONICAL_IMPORT_REQUIRED/);
  const moved=fixture(); sql(`UPDATE saved_urls SET user_id=${q(other)} WHERE id=${q(moved.saved)}`);
  fails(commandSql(moved.saved,'read'),/READER_NOT_FOUND/);
  const remapped=fixture(); sql(`UPDATE content_item SET saved_url_id=null WHERE id=${q(remapped.item)}`);
  fails(commandSql(remapped.saved,'read'),/CANONICAL_IMPORT_REQUIRED/);
  const ambiguous=fixture();
  sql(`INSERT INTO content_item(user_id,canonical_id,saved_url_id) VALUES(${q(user)},${q(randomUUID())},${q(ambiguous.saved)})`);
  fails(commandSql(ambiguous.saved,'star'),/READER_MAPPING_CONFLICT/);
  const inconsistent=fixture();
  sql(`UPDATE knowledge_legacy_import SET item_id=${q(sibling.item)} WHERE user_id=${q(user)} AND saved_url_id=${q(inconsistent.saved)}`);
  fails(commandSql(inconsistent.saved,'read'),/READER_MAPPING_CONFLICT/);

  // Real rollback: an activity append failure must undo projection, initial
  // bootstrap/version and receipt too (sequence gaps are intentionally harmless).
  const broken=fixture();
  sql(`CREATE FUNCTION public.fail_reader_activity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_ACTIVITY_FAILURE'; END $$;
    CREATE TRIGGER fail_reader_activity BEFORE INSERT ON activity_events FOR EACH ROW EXECUTE FUNCTION fail_reader_activity()`);
  const beforeFailure=snapshot(atomicTables,true);
  fails(commandSql(broken.saved,'read'),/SYNTHETIC_ACTIVITY_FAILURE/);
  assert.equal(snapshot(atomicTables,true),beforeFailure);
  sql('DROP TRIGGER fail_reader_activity ON activity_events; DROP FUNCTION fail_reader_activity()');
  assert.equal(command(broken.saved,'read').changed,true);

  const concurrent=fixture(), concurrentEvent=randomUUID();
  const deliveries=await Promise.all(Array.from({length:4},()=>parallelSql(commandSql(concurrent.saved,'archive',concurrentEvent)).then(JSON.parse)));
  for(const value of deliveries) assert.deepEqual(value,deliveries[0]);
  assert.equal(activityCount(concurrent.saved),1);
  const crossA=fixture(), crossB=fixture(), crossEvent=randomUUID();
  const cross=await Promise.allSettled([crossA,crossB].map(f=>parallelSql(commandSql(f.saved,'star',crossEvent))));
  assert.equal(cross.filter(r=>r.status==='fulfilled').length,1);
  assert.match(String(cross.find(r=>r.status==='rejected').reason.stderr),/IDEMPOTENCY_CONFLICT/);
  assert.equal(activityCount(crossA.saved)+activityCount(crossB.saved),1);

  // Account-first serialization is bounded: the RPC's own five-second lock
  // timeout overrides an unbounded caller and commits nothing on timeout.
  const holdPrefix=`BEGIN; SELECT 1 FROM knowledge_capture_account WHERE user_id=${q(user)} FOR UPDATE;`;
  const hold=parallelSql(`${holdPrefix} SELECT pg_sleep(6); ROLLBACK;`);
  await waitSleeping(holdPrefix);
  const lockBefore=snapshot(atomicTables,true);
  fails(commandSql(first.saved,'star'), /lock timeout/);
  assert.equal(snapshot(atomicTables,true),lockBefore); await hold;

  // Only the clean foreign account can activate under existing full-row hash
  // gates. Move its extra fixture back before activation (no hash rewriting).
  sql(`UPDATE saved_urls SET user_id=${q(user)} WHERE id=${q(moved.saved)}`);
  sql(`SELECT activate_knowledge_legacy_write_fence(${q(other)},1)`);
  sql('GRANT SELECT, UPDATE ON saved_urls TO service_role');
  fails(`SET ROLE service_role; UPDATE saved_urls SET read_at=now() WHERE id=${q(foreign.saved)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  const fencedBefore=snapshot(immutableTables);
  assert.equal(command(foreign.saved,'archive',randomUUID(),other).changed,true,'exact permit succeeds under active fence');
  assert.equal(snapshot(immutableTables),fencedBefore);
  assert.equal(sql('SELECT count(*) FROM knowledge_fence_private.write_context'),'0');
  // An authorized-looking permit cannot smuggle an unrelated title change.
  fails(`BEGIN; SELECT knowledge_fence_private.permit(${q(other)},'saved_urls','UPDATE',${q(foreign.saved)},'{"read_at":null}');
    UPDATE saved_urls SET read_at=null,title='smuggled' WHERE id=${q(foreign.saved)}; COMMIT;`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);

  // Actual canonical capture -> retained reader status without fabricating import
  // history, including with the legacy fence active for this clean account.
  const capturedUser=randomUUID();sql(`INSERT INTO auth.users VALUES(${q(capturedUser)}); INSERT INTO knowledge_capture_account(user_id,capture_epoch) VALUES(${q(capturedUser)},1)`);
  sql(`SELECT activate_knowledge_legacy_write_fence(${q(capturedUser)},1)`);
  const input=parseCapture({type:'url',content:'https://synthetic.test/new-capture',title:'New capture',channel:'web',capture:{
    contract_version:2,capture_epoch:1,client_event_uuid:randomUUID(),captured_at:'2026-09-13T01:00:00Z',
    capture_timezone:'America/Los_Angeles',intent:'manual'}},{now:new Date('2026-09-13T02:00:00Z')});
  const captured=JSON.parse(sql(rpc('knowledge_capture',[q(capturedUser),q(JSON.stringify(input)),q('manual')])));
  assert.equal(captured.ok,true);
  const capturedSaved=captured.canonical.id;
  assert.equal(sql(`SELECT saved_url_id FROM content_item WHERE user_id=${q(capturedUser)} AND id=${q(captured.canonical.content_item_id)}`),capturedSaved);
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_import WHERE user_id=${q(capturedUser)}`),'0');
  const captureBefore=snapshot(immutableTables);
  assert.equal(command(capturedSaved,'star',randomUUID(),capturedUser).changed,true);
  assert.equal(command(capturedSaved,'read',randomUUID(),capturedUser).changed,true);
  for(const status of ['unread','unstar','archive','unarchive']) assert.equal(command(capturedSaved,status,randomUUID(),capturedUser).changed,true);
  assert.equal(snapshot(immutableTables),captureBefore,'status neither changes captured body/queue nor fabricates import or heatmap');
  const retainedSource=sql(`SELECT to_jsonb(s) FROM saved_urls s WHERE id=${q(capturedSaved)}`);
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_reader_receipt WHERE user_id=${q(capturedUser)}`),'6');
  sql(`DELETE FROM content_item WHERE user_id=${q(capturedUser)} AND id=${q(captured.canonical.content_item_id)}`);
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_reader_receipt WHERE user_id=${q(capturedUser)}`),'0','canonical deletion cascades owned receipts like reader events');
  assert.equal(sql(`SELECT count(*) FROM knowledge_reader_state WHERE user_id=${q(capturedUser)}`),'0');
  assert.equal(sql(`SELECT to_jsonb(s) FROM saved_urls s WHERE id=${q(capturedSaved)}`),retainedSource,'receipt cascade does not delete or change original legacy row');

  // Actual status transitions retain the original baseline hash, so activation
  // still needs a separately reviewed metadata reconciliation increment.
  const gateUser=randomUUID(); sql(`INSERT INTO auth.users VALUES(${q(gateUser)})`);
  const gate=fixture(gateUser); command(gate.saved,'star',randomUUID(),gateUser);
  fails(`SELECT activate_knowledge_legacy_write_fence(${q(gateUser)},1)`,/KNOWLEDGE_FENCE_IMPORTED_ROW_CHANGED/);
  assert.equal(sql(`SELECT source_hash FROM knowledge_legacy_import WHERE saved_url_id=${q(gate.saved)}`),gate.hash);
  const retained=snapshot(atomicTables,true);
  sql(file(rollback)); assert.equal(snapshot(atomicTables,true),retained);
  fails(commandSql(first.saved,'star'));
  sql(file(migration)); assert.equal(snapshot(atomicTables,true),retained);
  assert.deepEqual(command(first.saved,'read',readEvent),read);
  console.log('PASS real PostgreSQL: reader status atomicity, receipts, bootstrap/drift, completion isolation, bounded locks, concurrency, exact fence and rollback retention');
} finally {
  if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`);
}
