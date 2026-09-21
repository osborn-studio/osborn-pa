import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only. No application environment, credentials,
// external provider, or production database. Same harness pattern as write-fence.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_translation_test_${randomUUID().replaceAll('-', '')}`;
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
const migration='../../../supabase/migrations/20260921020000_knowledge_translation_artifacts.sql';
const rollback='../../../supabase/rollbacks/20260921020000_knowledge_translation_artifacts.sql';
const rpc = (name, params) => `SET ROLE service_role; SELECT public.${name}(${params.join(',')});`;
const preflight = (saved, who=user) => JSON.parse(sql(rpc('knowledge_translation_preflight',[q(who),q(saved),"'bilingual-v1'"])));
const params = (saved, source, body='Synthetic original\n\n合成译文', overrides={}) => {
  const p={user,saved,item:source.item_id,revision:source.revision_id,hash:source.body_hash,epoch:source.capture_epoch,target:'zh',recipe:'bilingual-v1',provider:'synthetic',model:'fixture',prompt:'a'.repeat(64),body,...overrides};
  return [p.user,p.saved,p.item,p.revision,p.hash,p.epoch,p.target,p.recipe,p.provider,p.model,p.prompt,p.body].map(v=>v===null?'null':q(v));
};
const publishSql = (saved, source, body, overrides) => rpc('knowledge_translation_publish',params(saved,source,body,overrides));
const publish = (...values) => JSON.parse(sql(publishSql(...values)));
const fingerprint = () => sql(`SET timezone='UTC'; SELECT jsonb_build_object(
  'saved',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM saved_urls s),
  'fingerprints',(SELECT jsonb_agg(encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') ORDER BY id) FROM saved_urls s),
  'queue',(SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q),
  'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM knowledge_content_revision r),
  'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM content_item i),
  'imports',(SELECT jsonb_agg(to_jsonb(m) ORDER BY saved_url_id) FROM knowledge_legacy_import m))`);
function fixture(who=user) {
  const saved=randomUUID(); const url=`https://synthetic.test/${saved}`;
  sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},'Synthetic title','Synthetic original');`);
  const hash=sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
  const imported=JSON.parse(sql(rpc('knowledge_legacy_import_apply',[q(who),q(saved),q(hash),q(url),"1"])));
  assert.equal(imported.ok,true);
  return {saved,source:preflight(saved,who)};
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
  sql(file(migration)); sql(file(migration));
  assert.equal(sql('SELECT count(*) FROM knowledge_legacy_write_policies'),'0','no activation');
  const first=fixture(), second=fixture(other);
  const unimported=randomUUID();
  sql(`INSERT INTO saved_urls(id,user_id,url,content) VALUES(${q(unimported)},${q(user)},'https://synthetic.test/unimported','Unimported original')`);
  assert.equal(preflight(unimported).code,'CANONICAL_IMPORT_REQUIRED');
  assert.equal(preflight(first.saved,other).code,'TRANSLATION_NOT_FOUND');
  assert.equal(publish(first.saved,first.source,undefined,{user:other}).code,'TRANSLATION_NOT_FOUND');
  assert.equal(publish(first.saved,first.source,undefined,{revision:second.source.revision_id}).code,'TRANSLATION_SOURCE_CONFLICT');
  for (const role of ['anon','authenticated','service_role']) {
    fails(`SET ROLE ${role}; INSERT INTO knowledge_translation_artifact DEFAULT VALUES`);
    fails(`SET ROLE ${role}; UPDATE knowledge_translation_artifact SET bilingual_body='overwrite'`);
    fails(`SET ROLE ${role}; DELETE FROM knowledge_translation_artifact`);
    fails(`SET ROLE ${role}; TRUNCATE knowledge_translation_artifact`);
    fails(`SET ROLE ${role}; SELECT * FROM knowledge_translation_artifact`);
    fails(`SET ROLE ${role}; SELECT knowledge_translation_private.source(${q(user)},${q(first.saved)},false)`);
    if(role!=='service_role') {
      fails(`SET ROLE ${role}; SELECT knowledge_translation_preflight(${q(user)},${q(first.saved)},'bilingual-v1')`);
      fails(`SET ROLE ${role}; SELECT knowledge_translation_publish(${params(first.saved,first.source).join(',')})`);
    }
  }
  // Even a trusted owner cannot link a foreign user's revision through direct SQL.
  fails(`INSERT INTO knowledge_translation_artifact(user_id,item_id,revision_id,body_hash,capture_epoch,target_language,recipe_version,provider,model,prompt_hash,bilingual_body)
    VALUES(${q(user)},${q(first.source.item_id)},${q(second.source.revision_id)},${q(first.source.body_hash)},1,'zh','foreign','fixture','fixture',repeat('a',64),'body')`,/foreign key/);
  const before=fingerprint();
  const stored=publish(first.saved,first.source);
  assert.equal(stored.ok,true); assert.equal(publish(first.saved,first.source,'Different loser').artifact.bilingual_body,stored.artifact.bilingual_body);
  assert.equal(fingerprint(),before,'all original bytes, complete rows, fingerprints, pointers and queue unchanged');
  fails(`UPDATE knowledge_translation_artifact SET bilingual_body='overwrite' WHERE id=${q(stored.artifact.id)}`,/TRANSLATION_ARTIFACT_IMMUTABLE/);
  assert.equal(preflight(first.saved).artifacts[0].id,stored.artifact.id,'reload returns bound artifact');
  assert.equal(publish(first.saved,first.source,undefined,{hash:'b'.repeat(64)}).code,'TRANSLATION_SOURCE_CONFLICT');
  assert.equal(publish(first.saved,first.source,undefined,{epoch:0}).code,'TRANSLATION_SOURCE_CONFLICT');
  fails(publishSql(first.saved,first.source,'x'.repeat(1048577)),/TRANSLATION_INVALID_INPUT/);
  fails(`BEGIN ISOLATION LEVEL REPEATABLE READ; ${publishSql(first.saved,first.source)}`,/TRANSLATION_READ_COMMITTED_REQUIRED/);

  // Concurrent same-key deliveries return one stored value/identity, first writer wins.
  const concurrent=fixture();
  const deliveries=await Promise.all(['First candidate','Second candidate','Third candidate'].map(body=>parallelSql(publishSql(concurrent.saved,concurrent.source,body)).then(JSON.parse)));
  assert.equal(new Set(deliveries.map(r=>r.artifact.id)).size,1);
  assert.equal(new Set(deliveries.map(r=>r.artifact.bilingual_body)).size,1);

  // Hold shared preflight locks: another reader must finish while the first
  // transaction is still open. An exclusive preflight would time out here.
  const shared=parallelSql(`BEGIN; ${rpc('knowledge_translation_preflight',[q(user),q(first.saved),"'bilingual-v1'"])} SELECT pg_sleep(1); ROLLBACK;`);
  for(let attempt=0;attempt<100;attempt++) {
    if(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; SET ROLE service_role; SELECT public.knowledge_translation_preflight%' AND wait_event='PgSleep'`)==='1') break;
    if(attempt===99) throw new Error('shared reader did not start');
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.equal(JSON.parse(sql(`SET statement_timeout='500ms'; ${rpc('knowledge_translation_preflight',[q(user),q(first.saved),"'bilingual-v1'"])}`)).ok,true);
  await shared;
  // A rolled-back first insert releases the account lock; the waiting writer
  // inserts normally. No retry loop is necessary for ON CONFLICT DO NOTHING.
  const aborted=fixture();
  const firstAbort=parallelSql(`BEGIN; ${publishSql(aborted.saved,aborted.source,'Rolled back')} SELECT pg_sleep(0.5); ROLLBACK;`);
  for(let attempt=0;attempt<100;attempt++) {
    if(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; SET ROLE service_role; SELECT public.knowledge_translation_publish%' AND wait_event='PgSleep'`)==='1') break;
    if(attempt===99) throw new Error('aborting writer did not start');
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  const afterAbort=await parallelSql(publishSql(aborted.saved,aborted.source,'Committed winner'));await firstAbort;
  assert.equal(JSON.parse(afterAbort).artifact.bilingual_body,'Committed winner');
  for(const overrides of [{provider:'other'},{model:'other'},{prompt:'b'.repeat(64)}])
    assert.equal(publish(first.saved,first.source,undefined,overrides).code,'TRANSLATION_METADATA_CONFLICT');
  assert.equal(publish(first.saved,first.source,'New recipe',{recipe:'sql-fixture-v2'}).ok,true);
  assert.equal(preflight(first.saved).artifacts[0].id,stored.artifact.id,'old recipe history retained');

  const changed=fixture(); sql(`UPDATE saved_urls SET content='Changed legacy body' WHERE id=${q(changed.saved)}`);
  assert.equal(publish(changed.saved,changed.source).code,'TRANSLATION_SOURCE_CONFLICT');
  assert.equal(preflight(changed.saved).code,'TRANSLATION_SOURCE_CONFLICT');
  const identity=fixture(); sql(`UPDATE saved_urls SET url='https://synthetic.test/different' WHERE id=${q(identity.saved)}`);
  assert.equal(publish(identity.saved,identity.source).ok,true,'URL metadata does not invalidate body');
  const metadata=fixture(); sql(`UPDATE saved_urls SET title='Changed legacy metadata',read_at=now(),starred_at=now(),digest='{}',tags=ARRAY['new'] WHERE id=${q(metadata.saved)}`);
  assert.equal(preflight(metadata.saved).ok,true,'metadata before translation accepted');
  const metadataStored=publish(metadata.saved,metadata.source);assert.equal(metadataStored.ok,true,'metadata during paid work accepted');
  sql(`UPDATE saved_urls SET title='Another title',read_at=now() WHERE id=${q(metadata.saved)}`);
  assert.equal(preflight(metadata.saved).artifacts[0].id,metadataStored.artifact.id,'metadata reload retains artifact');
  const removed=fixture(); sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(removed.source.item_id)}`);
  assert.equal(publish(removed.saved,removed.source).code,'TRANSLATION_SOURCE_CONFLICT');
  const deleted=fixture(); sql(`DELETE FROM saved_urls WHERE id=${q(deleted.saved)}`);
  assert.equal(publish(deleted.saved,deleted.source).code,'TRANSLATION_NOT_FOUND');
  const moved=fixture(); sql(`UPDATE saved_urls SET user_id=${q(other)} WHERE id=${q(moved.saved)}`);
  assert.equal(publish(moved.saved,moved.source).code,'TRANSLATION_NOT_FOUND');
  const revision=fixture();
  sql(`WITH r AS (INSERT INTO knowledge_content_revision(user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version)
    VALUES(${q(user)},${q(revision.source.item_id)},'Synthetic original',${q(revision.source.body_hash)},'text','partial','test-revision') RETURNING id)
    UPDATE content_item SET current_revision_id=(SELECT id FROM r) WHERE id=${q(revision.source.item_id)}`);
  assert.equal(publish(revision.saved,revision.source).code,'TRANSLATION_SOURCE_CONFLICT','same bytes, new revision still rejects old pin');
  assert.notEqual(preflight(revision.saved).revision_id,revision.source.revision_id);

  // A real lock wait must re-read the epoch after the account transaction commits.
  const epoch=fixture();
  const oldEpochArtifact=publish(epoch.saved,epoch.source).artifact;
  const epochWrite=parallelSql(`BEGIN; UPDATE knowledge_capture_account SET capture_epoch=capture_epoch+1 WHERE user_id=${q(user)}; SELECT pg_sleep(0.5); COMMIT;`);
  // Wait for the writer to hold the row, rather than trusting a scheduling delay.
  for(let attempt=0;attempt<100;attempt++) {
    if(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; UPDATE knowledge_capture_account%' AND wait_event='PgSleep'`)==='1') break;
    if(attempt===99) throw new Error('epoch transaction did not start');
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  const afterEpoch=await parallelSql(publishSql(epoch.saved,epoch.source)); await epochWrite;
  assert.equal(JSON.parse(afterEpoch).code,'TRANSLATION_SOURCE_CONFLICT');
  const freshEpoch=preflight(epoch.saved);
  assert.equal(freshEpoch.capture_epoch,epoch.source.capture_epoch+1);
  assert.equal(freshEpoch.artifacts[0].id,oldEpochArtifact.id);
  assert.equal(publish(epoch.saved,freshEpoch).artifact.id,oldEpochArtifact.id,'fresh capability reuses old artifact epoch');
  // Keep this fixture-only epoch reset out of application code.
  sql(`UPDATE knowledge_capture_account SET capture_epoch=1 WHERE user_id=${q(user)}`);

  sql(`UPDATE saved_urls SET user_id=${q(user)} WHERE id=${q(moved.saved)}`);

  // A clean imported account can fence legacy writes and still publish artifacts.
  const fenced=second;
  sql(`SELECT activate_knowledge_legacy_write_fence(${q(other)},1)`);
  const fencedBefore=fingerprint();
  assert.equal(publish(fenced.saved,fenced.source,undefined,{user:other}).ok,true);
  assert.equal(fingerprint(),fencedBefore);
  fails(`UPDATE saved_urls SET content='forbidden' WHERE id=${q(fenced.saved)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  const artifactCount=sql('SELECT count(*) FROM knowledge_translation_artifact');
  sql(file(rollback));
  assert.equal(sql('SELECT count(*) FROM knowledge_translation_artifact'),artifactCount,'rollback preserves data');
  fails(rpc('knowledge_translation_preflight',[q(user),q(first.saved),"'bilingual-v1'"]));
  sql(file(migration));
  assert.equal(preflight(first.saved).artifacts[0].id,stored.artifact.id);
  console.log('PASS real PostgreSQL: source immutability, isolation, stale pins, epoch lock wait, first-writer concurrency, fence compatibility, rollback retention');
} finally {
  if(created) call('postgres',`DROP DATABASE ${database} WITH (FORCE)`);
}
