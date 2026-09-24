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
const database = `pa_digest_test_${randomUUID().replaceAll('-', '')}`;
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
const migration='../../../supabase/migrations/20260921040000_knowledge_digest_artifacts.sql';
const rollback='../../../supabase/rollbacks/20260921040000_knowledge_digest_artifacts.sql';
const rpc = (name, params) => `SET ROLE service_role; SELECT public.${name}(${params.join(',')});`;
const recipe={recipe_version:'fixture-v1',provider:'synthetic',model:'fixture',prompt_hash:'a'.repeat(64)};
const digest={oneLiner:'Core',summary:'Summary',keyPoints:['a','b','c'],outline:['a'],takeaway:'Takeaway',oneLinerCn:'核心',summaryCn:'概要',keyPointsCn:['甲','乙','丙'],outlineCn:['甲'],takeawayCn:'收获',lang:'en',charCount:17,readMinutes:1};
const accessSql=(saved,action='load',pins=null,token=null,output=null,who=user,version=recipe)=>rpc('knowledge_digest_access',[who,saved,action,version,pins,token,output].map(v=>v===null?'null':q(typeof v==='object'?JSON.stringify(v):v)));
const access=(...args)=>JSON.parse(sql(accessSql(...args)));
function fixture(who=user,body='Synthetic original') {
 const saved=randomUUID(),url=`https://synthetic.test/${saved}`;
 sql(`INSERT INTO saved_urls(id,user_id,url,title,content) VALUES(${q(saved)},${q(who)},${q(url)},'Title',${q(body)})`);
 const hash=sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
 assert.equal(JSON.parse(sql(rpc('knowledge_legacy_import_apply',[q(who),q(saved),q(hash),q(url),'1']))).ok,true);
 return {saved,...access(saved,'load',null,null,null,who)};
}
const snapshot=()=>sql(`SET timezone='UTC'; SELECT jsonb_build_object('saved',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM saved_urls s),'queue',(SELECT jsonb_agg(to_jsonb(q) ORDER BY id) FROM articles_queue q),'imports',(SELECT jsonb_agg(to_jsonb(i) ORDER BY saved_url_id) FROM knowledge_legacy_import i),'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM knowledge_content_revision r),'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM content_item i))`);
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
  const first=fixture(), foreign=fixture(other);
  const empty=fixture(user,'');assert.equal(empty.code,'DIGEST_NO_BODY');
  sql(`UPDATE saved_urls SET summary='A summary is not the body' WHERE id=${q(empty.saved)}`);assert.equal(access(empty.saved).code,'DIGEST_NO_BODY');
  assert.equal(fixture(user,'x'.repeat(65537)).code,'DIGEST_SOURCE_TOO_LARGE');
  const zhBody='中文正文',zh=fixture(user,zhBody),zhClaim=access(zh.saved,'claim',zh.pins);
  const zhDigest={oneLiner:'核心',summary:'摘要',keyPoints:['甲','乙','丙'],outline:['首段'],takeaway:'收获',lang:'zh',charCount:4,readMinutes:1};
  assert.equal(access(zh.saved,'publish',zh.pins,zhClaim.token,{...zhDigest,summary:'\t\n'}).code,'DIGEST_INVALID_OUTPUT');
  assert.equal(access(zh.saved,'publish',zh.pins,zhClaim.token,zhDigest).ok,true);
  fails(`BEGIN ISOLATION LEVEL REPEATABLE READ; ${accessSql(first.saved)}`,/DIGEST_READ_COMMITTED_REQUIRED/);
  assert.equal(access(first.saved,'load',null,null,null,other).code,'DIGEST_NOT_FOUND');
  for(const role of ['anon','authenticated','service_role']) {
    for(const statement of ['SELECT * FROM knowledge_digest_artifact','INSERT INTO knowledge_digest_artifact DEFAULT VALUES',"UPDATE knowledge_digest_artifact SET digest='{}'",'DELETE FROM knowledge_digest_artifact','TRUNCATE knowledge_digest_artifact','SELECT * FROM knowledge_digest_private.claim']) fails(`SET ROLE ${role}; ${statement}`);
    if(role!=='service_role') fails(accessSql(first.saved).replace('SET ROLE service_role',`SET ROLE ${role}`));
  }
  const {metadata}=await import('../app/api/lib/knowledge/digest-artifacts.js');
  for(const body of ['a😀\u00a0b\t\n','中文\u3000正文','\u4dff\u4e00\u9fff\ua000😀','\uFEFF\u1680\u202fA']) {
    const m=metadata(body), output=m.lang==='zh'?zhDigest:digest;
    assert.equal(sql(`SELECT knowledge_digest_private.valid_digest(${q(JSON.stringify({...output,...m}))}::jsonb,${q(body)})`),'t','JavaScript and PostgreSQL Unicode/whitespace semantics match');
  }
  const before=snapshot();
  const claims=await Promise.all([parallelSql(accessSql(first.saved,'claim',first.pins)),parallelSql(accessSql(first.saved,'claim',first.pins))]);
  const parsed=claims.map(JSON.parse),claim=parsed.find(v=>v.ok);
  assert.equal(parsed.filter(v=>v.ok).length,1);assert.equal(parsed.find(v=>!v.ok).code,'DIGEST_BUSY');
  assert.equal(access(first.saved,'publish',first.pins,claim.token,{}).code,'DIGEST_INVALID_OUTPUT');
  assert.equal(access(first.saved,'publish',first.pins,randomUUID(),digest).code,'DIGEST_LEASE_LOST');
  const published=await Promise.all([parallelSql(accessSql(first.saved,'publish',first.pins,claim.token,digest)),parallelSql(accessSql(first.saved,'publish',first.pins,claim.token,digest))]);
  assert.equal(sql(`SELECT count(*) FROM knowledge_digest_private.claim WHERE item_id=${q(first.pins.item_id)}`),'0','successful publication reclaims its claim');
  const artifact=JSON.parse(published[0]).artifact;assert.ok(artifact?.id);assert.equal(JSON.parse(published[1]).artifact.id,artifact.id);
  assert.equal(access(first.saved).artifact.id,artifact.id);
  sql(`UPDATE knowledge_digest_private.claim SET expires_at=now()-interval '1 second'`);
  assert.equal(access(first.saved,'publish',first.pins,claim.token,digest).artifact.id,artifact.id,'lost publish response recovered after expiry');
  assert.equal(access(first.saved,'claim',first.pins).artifact.id,artifact.id,'cache prevents another claim');
  assert.equal(snapshot(),before,'no legacy, import, queue, revision or item mutation');
  fails(`UPDATE knowledge_digest_artifact SET digest='{}'`,/DIGEST_ARTIFACT_IMMUTABLE/);
  const nextRecipe={...recipe,model:'fixture-new'};
  const next=access(first.saved,'claim',first.pins,null,null,user,nextRecipe);
  assert.ok(next.token);assert.notEqual(access(first.saved,'publish',first.pins,next.token,digest,user,nextRecipe).artifact.id,artifact.id);
  const lease=fixture(),old=access(lease.saved,'claim',lease.pins);
  sql(`UPDATE knowledge_digest_private.claim SET expires_at=now()-interval '1 second' WHERE item_id=${q(lease.pins.item_id)}`);
  assert.equal(access(lease.saved,'publish',lease.pins,old.token,digest).code,'DIGEST_LEASE_LOST');
  const replacement=access(lease.saved,'claim',lease.pins);assert.notEqual(replacement.token,old.token);
  assert.equal(access(lease.saved,'publish',lease.pins,old.token,digest).code,'DIGEST_LEASE_LOST');
  assert.equal(access(lease.saved,'publish',lease.pins,replacement.token,digest).ok,true);
  const status=fixture(),statusClaim=access(status.saved,'claim',status.pins);
  sql(`UPDATE saved_urls SET title='Edited',read_at=now(),starred_at=now() WHERE id=${q(status.saved)}`);
  assert.equal(access(status.saved,'publish',status.pins,statusClaim.token,digest).ok,true,'metadata is not a body pin');
  const changed=fixture(),changedClaim=access(changed.saved,'claim',changed.pins);
  sql(`UPDATE saved_urls SET content='Different' WHERE id=${q(changed.saved)}`);
  assert.equal(access(changed.saved,'publish',changed.pins,changedClaim.token,digest).code,'DIGEST_SOURCE_CONFLICT');
  const revision=fixture(),revClaim=access(revision.saved,'claim',revision.pins);
  sql(`WITH r AS (INSERT INTO knowledge_content_revision(user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version)
    VALUES(${q(user)},${q(revision.pins.item_id)},'Synthetic original',${q(revision.pins.body_hash)},'text','partial','digest-fixture') RETURNING id)
    UPDATE content_item SET current_revision_id=(SELECT id FROM r) WHERE id=${q(revision.pins.item_id)}`);
  assert.equal(access(revision.saved,'publish',revision.pins,revClaim.token,digest).code,'DIGEST_SOURCE_CONFLICT');
  assert.equal(access(revision.saved).artifact,null);
  const epoch=fixture(),epochClaim=access(epoch.saved,'claim',epoch.pins);
  const epochWrite=parallelSql(`BEGIN; UPDATE knowledge_capture_account SET capture_epoch=capture_epoch+1 WHERE user_id=${q(user)}; SELECT pg_sleep(0.5); COMMIT;`);
  for(let n=0;n<100;n++) {
    if(sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; UPDATE knowledge_capture_account%' AND wait_event='PgSleep'`)==='1')break;
    if(n===99)throw new Error('epoch transaction not started');await new Promise(r=>setTimeout(r,10));
  }
  assert.equal(JSON.parse(await parallelSql(accessSql(epoch.saved,'publish',epoch.pins,epochClaim.token,digest))).code,'DIGEST_SOURCE_CONFLICT');await epochWrite;
  assert.equal(access(first.saved).artifact,null,'epoch invalidates even cached artifact');
  assert.equal(sql(`SELECT count(*) FROM knowledge_digest_artifact WHERE id=${q(artifact.id)}`),'1','old epoch history retained');
  // Restore fixture epoch for subsequent capture; never application behavior.
  sql(`UPDATE knowledge_capture_account SET capture_epoch=1 WHERE user_id=${q(user)}`);
  const { parseCapture }=await import('../app/api/lib/knowledge/capture-contract.js');
  const capture=parseCapture({type:'url',content:'https://synthetic.test/new-capture',channel:'web',capture:{contract_version:2,client_event_uuid:randomUUID(),capture_epoch:1,captured_at:new Date().toISOString(),capture_timezone:'UTC',intent:'import',processing_mode:'async',supplied_body:{format:'text',text:'Synthetic original',coverage:'unknown'}}});
  const captured=JSON.parse(sql(rpc('knowledge_capture_legacy',[q(user),q(JSON.stringify(capture)),q(JSON.stringify({strategy:'auto',title:'New capture'}))])));
  const saved=captured.canonical.id;
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_import WHERE saved_url_id=${q(saved)}`),'0');
  const newSource=access(saved);assert.equal(newSource.ok,true,'newly captured mapping works without import');
  const newClaim=access(saved,'claim',newSource.pins);assert.equal(access(saved,'publish',newSource.pins,newClaim.token,digest).ok,true);
  const mismatch=fixture();sql(`UPDATE knowledge_legacy_import SET item_id=${q(first.pins.item_id)} WHERE saved_url_id=${q(mismatch.saved)}`);
  assert.equal(access(mismatch.saved).code,'DIGEST_MAPPING_CONFLICT');
  // Clean foreign account can activate the existing write fence; digest never needs a permit.
  sql(`SELECT activate_knowledge_legacy_write_fence(${q(other)},1)`);
  const fencedBefore=snapshot(),fc=access(foreign.saved,'claim',foreign.pins,null,null,other);
  assert.equal(access(foreign.saved,'publish',foreign.pins,fc.token,digest,other).ok,true);assert.equal(snapshot(),fencedBefore);
  fails(`UPDATE saved_urls SET digest='{}' WHERE id=${q(foreign.saved)}`,/KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  const count=sql('SELECT count(*) FROM knowledge_digest_artifact');sql(file(rollback));assert.equal(sql('SELECT count(*) FROM knowledge_digest_artifact'),count);
  fails(accessSql(first.saved));sql(file(migration));assert.equal(access(first.saved).artifact.id,artifact.id);
  console.log('PASS real PG digest: service isolation, source preservation, concurrent claims/publication, lease expiry/fencing, status/revision/epoch, capture mapping, active fence, rollback retention');
} finally { if(created)call('postgres',`DROP DATABASE ${database} WITH (FORCE)`); }
