import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { DEFAULT_TIMEZONE } from '../lib/i18n/timezone.js';
import { parseCapture } from '../app/api/lib/knowledge/capture-contract.js';

// Disposable local PostgreSQL only. No application environment, credentials,
// external provider, or production database. Same harness pattern as write-fence.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG') && !/DATABASE_URL|SUPABASE/.test(key)));
env.PGTZ = 'UTC'; env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_goal_test_${randomUUID().replaceAll('-', '')}`;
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
const migration='../../../supabase/migrations/20260921050000_knowledge_goal_command.sql';
const rollback='../../../supabase/rollbacks/20260921050000_knowledge_goal_command.sql';
const rpc = (name, params) => `SET ROLE service_role; SELECT public.${name}(${params.join(',')});`;
const fullHash = saved => sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
const snapshot = tables => sql(`SET timezone='UTC'; SELECT jsonb_build_object(${tables.map(t=>`${q(t)},(SELECT jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text) FROM ${t} x)`).join(',')})`);
const atomicTables=['goals','knowledge_action_links','saved_urls','review_items','activity_events','knowledge_goal_receipt'];
const immutableTables=['articles_queue','knowledge_content_revision','content_item','knowledge_legacy_import','source_asset','knowledge_capture_receipt','knowledge_collection_event','knowledge_job'];
function review(saved, who=user) {
  const id=randomUUID();
  sql(`INSERT INTO review_items(id,user_id,lane,source_type,source_id,reason) VALUES(${q(id)},${q(who)},'knowledge','saved_url',${q(saved)},'synthetic draft')`);
  return id;
}
function preflight(f, who=user) { return JSON.parse(sql(rpc('knowledge_goal_preflight',[q(who),q(f.saved),q(f.review)]))); }
function intent(f, column='today', who=user) { return { confirmed:true, pin:preflight(f,who).pin, goal:{text:'Synthetic goal',column,source:'knowledge'},selected_quote:'Synthetic' }; }
function commandSql(f, payload, event=randomUUID(), who=user) {
  return rpc('knowledge_goal_confirm',[q(who),q(f.saved),q(f.review),q(event),q(JSON.stringify(payload))]);
}
const command=(...args)=>JSON.parse(sql(commandSql(...args)));
function fixture(who=user, legacy={}) {
  const saved=randomUUID(), url=`https://synthetic.test/${saved}`;
  sql(`INSERT INTO saved_urls(id,user_id,url,title,content,channel,read_at,starred_at,archived_at)
    VALUES(${q(saved)},${q(who)},${q(url)},'Synthetic title','Synthetic original','web',
      ${legacy.read_at?q(legacy.read_at):'null'},${legacy.starred_at?q(legacy.starred_at):'null'},${legacy.archived_at?q(legacy.archived_at):'null'});`);
  const hash=fullHash(saved);
  const imported=JSON.parse(sql(rpc('knowledge_legacy_import_apply',[q(who),q(saved),q(hash),q(url),'1'])));
  assert.equal(imported.ok,true);
  sql(`UPDATE knowledge_capture_account SET goal_command_enabled=true WHERE user_id=${q(who)}`);
  return {saved,item:imported.item_id,revision:imported.revision_id,hash,review:review(saved,who)};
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
  sql(file('migrations/0009-local-first-canonical.sql'));
  sql(file('migrations/0011-multi-tenant.sql').replaceAll(':owner_id',q(user)));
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
  fails(file(migration),/GOAL_COMMAND_SCHEMA_REQUIRED/);
  sql(file('migrations/0017-knowledge-action-loop.sql'));
  sql(file(migration)); sql(file(migration));
  assert.equal(sql('SELECT count(*) FROM knowledge_legacy_write_policies'),'0');
  const first=fixture(), foreign=fixture(other), sibling=fixture();
  const payload=intent(first), event=randomUUID();
  sql(`UPDATE knowledge_capture_account SET goal_command_enabled=false WHERE user_id=${q(user)}`);
  fails(commandSql(first,payload,event),/GOAL_COMMAND_DISABLED/);
  sql(`UPDATE knowledge_capture_account SET goal_command_enabled=true WHERE user_id=${q(user)}`);
  for(const role of ['anon','authenticated','service_role']) {
    for(const statement of ['SELECT * FROM knowledge_goal_receipt','INSERT INTO knowledge_goal_receipt DEFAULT VALUES',
      'UPDATE knowledge_goal_receipt SET result=\'{}\'', 'DELETE FROM knowledge_goal_receipt','TRUNCATE knowledge_goal_receipt']) fails(`SET ROLE ${role}; ${statement}`);
    fails(`SET ROLE ${role}; SELECT knowledge_goal_private.source(${q(user)},${q(first.saved)},${q(first.review)})`);
    if(role!=='service_role') {
      fails(commandSql(first,payload,event).replace('SET ROLE service_role',`SET ROLE ${role}`));
      fails(`SET ROLE ${role}; SELECT knowledge_goal_preflight(${q(user)},${q(first.saved)},${q(first.review)})`);
    }
  }
  const unchanged=snapshot(atomicTables);
  fails(commandSql({...first,review:foreign.review},payload),/GOAL_NOT_FOUND/);
  fails(commandSql({...first,review:sibling.review},payload),/GOAL_NOT_FOUND/);
  fails(commandSql(foreign,payload),/GOAL_NOT_FOUND/);
  fails(commandSql(first,{...payload,selected_quote:'not in original'}),/GOAL_QUOTE_MISMATCH/);
  fails(commandSql(first,{...payload,pin:{...payload.pin,capture_epoch:'2'}}),/GOAL_SOURCE_STALE/);
  fails(commandSql(first,{...payload,pin:{...payload.pin,revision_id:randomUUID()}}),/GOAL_SOURCE_STALE/);
  fails(commandSql(first,{...payload,confirmed:false}),/INVALID_GOAL_COMMAND/);
  fails(`BEGIN ISOLATION LEVEL REPEATABLE READ; ${commandSql(first,payload)}`,/GOAL_READ_COMMITTED_REQUIRED/);
  assert.equal(snapshot(atomicTables),unchanged);
  // Dropped/lost response: execute a real committed command, discard its response, retry same intent.
  const immutable=snapshot(immutableTables);
  sql(commandSql(first,payload,event));
  const accepted=command(first,payload,event);
  assert.equal(accepted.goal.user_id,user); assert.equal(accepted.goal.column_name,'today');
  assert.equal(accepted.link.target_id,accepted.goal.id);
  assert.deepEqual(accepted.link.decision_snapshot.pin,payload.pin);
  assert.equal(accepted.link.decision_snapshot.selected_quote,'Synthetic');
  const after=snapshot(atomicTables);
  assert.deepEqual(command(first,payload,event),accepted); assert.equal(snapshot(atomicTables),after);
  fails(commandSql(first,{...payload,goal:{...payload.goal,text:'Changed'}},event),/IDEMPOTENCY_CONFLICT/);
  fails(commandSql(sibling,intent(sibling),event),/IDEMPOTENCY_CONFLICT/);
  fails(commandSql(first,payload),/GOAL_REVIEW_RESOLVED/);
  assert.equal(snapshot(immutableTables),immutable);
  assert.equal(sql(`SELECT source_hash FROM knowledge_legacy_import WHERE saved_url_id=${q(first.saved)}`),first.hash);
  assert.equal(sql(`SELECT content FROM saved_urls WHERE id=${q(first.saved)}`),'Synthetic original');
  assert.equal(sql(`SELECT action_state FROM saved_urls WHERE id=${q(first.saved)}`),'converted');
  assert.equal(sql(`SELECT status||':'||resolved_action FROM review_items WHERE id=${q(first.review)}`),'resolved:create_goal');

  for(const column of ['inbox','today','tomorrow','this_week','next_week','this_month','next_month','this_year','lifetime']) {
    const f=fixture(); assert.equal(command(f,intent(f,column)).goal.column_name,column);
  }
  assert.equal(sql("SELECT count(*) FROM pg_trigger WHERE tgrelid='public.goals'::regclass AND tgname='set_updated_at' AND NOT tgisinternal"),'1','real goal updated_at trigger installed');
  sql("CREATE FUNCTION reject_optional_goal_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'UNEXPECTED_GOAL_UPDATE'; END $$; CREATE TRIGGER reject_optional_goal_update BEFORE UPDATE ON goals FOR EACH ROW EXECUTE FUNCTION reject_optional_goal_update()");
  const noOptional=fixture();assert.equal(command(noOptional,intent(noOptional)).ok,true,'omitted optional fields never UPDATE the newly created goal');
  sql('DROP TRIGGER reject_optional_goal_update ON goals; DROP FUNCTION reject_optional_goal_update()');
  sql("ALTER TABLE goals ALTER COLUMN timezone SET DEFAULT 'UTC', ALTER COLUMN rollover_policy SET DEFAULT 'pinned', ALTER COLUMN priority_score SET DEFAULT 73, ALTER COLUMN pinned_priority SET DEFAULT true");
  const defaultFixture=fixture(),defaultGoal=command(defaultFixture,intent(defaultFixture)).goal;
  assert.equal(defaultGoal.timezone,'UTC');assert.equal(defaultGoal.rollover_policy,'pinned');assert.equal(defaultGoal.priority_score,73);assert.equal(defaultGoal.pinned_priority,true);
  const explicit=fixture(),explicitPayload=intent(explicit);explicitPayload.goal={...explicitPayload.goal,timezone:DEFAULT_TIMEZONE,rolloverPolicy:'manual',priorityScore:21,pinnedPriority:false};
  const explicitGoal=command(explicit,explicitPayload).goal;
  assert.equal(explicitGoal.timezone,DEFAULT_TIMEZONE);assert.equal(explicitGoal.rollover_policy,'manual');assert.equal(explicitGoal.priority_score,21);assert.equal(explicitGoal.pinned_priority,false);
  sql(`ALTER TABLE goals ALTER COLUMN timezone SET DEFAULT ${q(DEFAULT_TIMEZONE)}, ALTER COLUMN rollover_policy SET DEFAULT 'automatic', ALTER COLUMN priority_score DROP DEFAULT, ALTER COLUMN pinned_priority SET DEFAULT false`);
  // Actual current-pointer/review/epoch changes after preflight cannot silently rebase.
  const stale=fixture(), frozen=intent(stale);
  sql(`UPDATE knowledge_capture_account SET capture_epoch=2 WHERE user_id=${q(user)}`);
  fails(commandSql(stale,frozen),/GOAL_SOURCE_STALE/);
  sql(`UPDATE knowledge_capture_account SET capture_epoch=1 WHERE user_id=${q(user)}`);
  sql(`UPDATE review_items SET suggested_action='{"text":"changed draft"}' WHERE id=${q(stale.review)}`);
  fails(commandSql(stale,frozen),/GOAL_SOURCE_STALE/);
  const revised=intent(stale), nextRevision=randomUUID();
  sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version)
    VALUES(${q(nextRevision)},${q(user)},${q(stale.item)},'New body',encode(sha256(convert_to('New body','UTF8')),'hex'),'text','partial','capture-unverified-v1');
    UPDATE content_item SET current_revision_id=${q(nextRevision)} WHERE id=${q(stale.item)}`);
  fails(commandSql(stale,revised),/GOAL_SOURCE_STALE/);
  const removed=fixture(), removedPayload=intent(removed);
  sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(removed.item)}`);
  fails(commandSql(removed,removedPayload),/GOAL_NOT_FOUND/);
  const mismatch=fixture(), mismatchPayload=intent(mismatch);
  sql(`UPDATE knowledge_legacy_import SET item_id=${q(sibling.item)} WHERE saved_url_id=${q(mismatch.saved)}`);
  fails(commandSql(mismatch,mismatchPayload),/GOAL_MAPPING_CONFLICT/);
  const ambiguous=fixture(), ambiguousPayload=intent(ambiguous);
  sql(`INSERT INTO content_item(user_id,canonical_id,saved_url_id) VALUES(${q(user)},${q(randomUUID())},${q(ambiguous.saved)})`);
  fails(commandSql(ambiguous,ambiguousPayload),/GOAL_MAPPING_CONFLICT/);
  const parent=command(foreign,intent(foreign,'today',other),randomUUID(),other).goal.id;
  const badParent=fixture(), badParentPayload=intent(badParent);badParentPayload.goal.parentGoalId=parent;
  fails(commandSql(badParent,badParentPayload),/GOAL_NOT_FOUND/);

  // Four concurrent deliveries with one intent, and two tabs with distinct intents.
  const concurrent=fixture(), cPayload=intent(concurrent), cEvent=randomUUID();
  const deliveries=await Promise.all(Array.from({length:4},()=>parallelSql(commandSql(concurrent,cPayload,cEvent)).then(JSON.parse)));
  for(const delivery of deliveries) assert.deepEqual(delivery,deliveries[0]);
  const tabs=fixture(), tPayload=intent(tabs);
  const two=await Promise.allSettled([randomUUID(),randomUUID()].map(id=>parallelSql(commandSql(tabs,tPayload,id))));
  assert.equal(two.filter(r=>r.status==='fulfilled').length,1);
  assert.match(String(two.find(r=>r.status==='rejected').reason.stderr),/GOAL_REVIEW_RESOLVED/);
  for(const f of [concurrent,tabs]) assert.equal(sql(`SELECT count(*) FROM activity_events WHERE entity_id=${q(f.saved)}`),'1');

  // Failure after target/link/projection/review/activity writes rolls back every row, including receipt.
  const broken=fixture(), brokenPayload=intent(broken), brokenEvent=randomUUID();
  sql(`CREATE FUNCTION fail_goal_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_FAILURE'; END $$;
    CREATE TRIGGER fail_goal_receipt BEFORE INSERT ON knowledge_goal_receipt FOR EACH ROW EXECUTE FUNCTION fail_goal_receipt()`);
  const beforeFailure=snapshot(atomicTables);
  fails(commandSql(broken,brokenPayload,brokenEvent),/SYNTHETIC_FAILURE/);
  assert.equal(snapshot(atomicTables),beforeFailure);
  sql('DROP TRIGGER fail_goal_receipt ON knowledge_goal_receipt; DROP FUNCTION fail_goal_receipt()');
  assert.equal(command(broken,brokenPayload,brokenEvent).ok,true);
  const timed=fixture(), timedPayload=intent(timed), timedEvent=randomUUID();
  const prefix=`BEGIN; SELECT 1 FROM knowledge_capture_account WHERE user_id=${q(user)} FOR UPDATE;`;
  const hold=parallelSql(`${prefix} SELECT pg_sleep(6); ROLLBACK;`); await waitSleeping(prefix);
  const beforeTimeout=snapshot(atomicTables);
  fails(commandSql(timed,timedPayload,timedEvent),/lock timeout/);
  assert.equal(snapshot(atomicTables),beforeTimeout); await hold;
  assert.equal(command(timed,timedPayload,timedEvent).ok,true);

  // Activate on a clean account before any lifecycle projection (no source_hash rewrite).
  const fencedUser=randomUUID(); sql(`INSERT INTO auth.users VALUES(${q(fencedUser)})`);
  const fenced=fixture(fencedUser), fencePayload=intent(fenced,'today',fencedUser);
  sql(`SELECT activate_knowledge_legacy_write_fence(${q(fencedUser)},1)`);
  sql('GRANT SELECT,UPDATE ON saved_urls TO service_role');
  fails(`SET ROLE service_role; UPDATE saved_urls SET action_state='converted' WHERE id=${q(fenced.saved)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  const fencedImmutable=snapshot(immutableTables);
  assert.equal(command(fenced,fencePayload,randomUUID(),fencedUser).ok,true);
  assert.equal(snapshot(immutableTables),fencedImmutable);
  assert.equal(sql('SELECT count(*) FROM knowledge_fence_private.write_context'),'0');
  fails(`BEGIN; SELECT knowledge_fence_private.permit(${q(fencedUser)},'saved_urls','UPDATE',${q(fenced.saved)},'{"action_state":"converted"}');
    UPDATE saved_urls SET action_state='converted',content='smuggled' WHERE id=${q(fenced.saved)}; COMMIT;`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);

  // New canonical captures have no import row; link-only queue placeholders are never body evidence.
  const captureUser=randomUUID(); sql(`INSERT INTO auth.users VALUES(${q(captureUser)}); INSERT INTO knowledge_capture_account(user_id,goal_command_enabled) VALUES(${q(captureUser)},true)`);
  for(const type of ['text','url']) {
    const input=parseCapture({type,content:type==='text'?'Synthetic captured original':'https://synthetic.test/bodyless',channel:'web',capture:{
      contract_version:2,capture_epoch:1,client_event_uuid:randomUUID(),captured_at:'2026-09-13T01:00:00Z',capture_timezone:'UTC',intent:'manual'}},{now:new Date('2026-09-13T02:00:00Z')});
    const captured=JSON.parse(sql(rpc('knowledge_capture',[q(captureUser),q(JSON.stringify(input)),q('manual')])));
    assert.equal(captured.ok,true);const f={saved:captured.canonical.id,review:review(captured.canonical.id,captureUser)};
    assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_import WHERE user_id=${q(captureUser)}`),'0');
    if(type==='text') assert.equal(command(f,intent(f,'today',captureUser),randomUUID(),captureUser).ok,true);
    else fails(rpc('knowledge_goal_preflight',[q(captureUser),q(f.saved),q(f.review)]),/GOAL_SOURCE_REQUIRED/);
  }
  // Runtime missing-schema failure is closed; rollback is containment, retains all evidence.
  const missing=fixture(), missingPayload=intent(missing);
  sql('ALTER TABLE activity_events RENAME TO activity_events_unavailable');
  const missingBefore=snapshot(['goals','knowledge_action_links','knowledge_goal_receipt','saved_urls','review_items']);
  fails(commandSql(missing,missingPayload),/activity_events/);
  assert.equal(snapshot(['goals','knowledge_action_links','knowledge_goal_receipt','saved_urls','review_items']),missingBefore);
  sql('ALTER TABLE activity_events_unavailable RENAME TO activity_events');
  const retained=snapshot(atomicTables); sql(file(rollback)); assert.equal(snapshot(atomicTables),retained);
  fails(commandSql(first,payload,event));
  sql(file(migration)); fails(commandSql(first,payload,event),/GOAL_COMMAND_DISABLED/);
  sql(`UPDATE knowledge_capture_account SET goal_command_enabled=true WHERE user_id=${q(user)}`);
  assert.deepEqual(command(first,payload,event),accepted);
  console.log('PASS real PostgreSQL: goal source/review ownership, receipts, concurrency, rollback, timeout, exact fence, nine horizons and containment');
} finally {
  if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`);
}
