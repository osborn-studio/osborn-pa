import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';

// Disposable local database only. Never point fixture creation at production.
const host = process.env.PGHOST || '127.0.0.1';
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('Knowledge DB tests require a local PostgreSQL instance');
const port = process.env.PGPORT || '55439';
const db = `pa_test_${randomUUID().replaceAll('-', '')}`;
const call = (database, sql) => execFileSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-d', database], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = value => call(db, value);
const file = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');
const fails = (statement, expected) => {
  try { sql(statement); assert.fail('SQL unexpectedly succeeded'); } catch (error) {
    assert.match(String(error.stderr || error.message), expected);
  }
};
call('postgres', `CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8';`);
try {
  sql(`CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid primary key);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public, auth TO authenticated, anon, service_role;
    INSERT INTO auth.users VALUES ('11111111-1111-4111-8111-111111111111'), ('22222222-2222-4222-8222-222222222222');`);
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  const migration = file('../../../supabase/migrations/20260913160000_knowledge_foundation.sql');
  sql(migration);
  sql(migration); // idempotent replay must preserve constraints and data
  sql(file('../../../supabase/migrations/20260913163500_knowledge_revision_hash_guard.sql'));
  sql(`INSERT INTO content_item(id,canonical_id,user_id) VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111'),
    ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222');`);
  fails(`INSERT INTO knowledge_identity_alias(user_id,item_id,kind,alias_hash,normalization_version) VALUES
    ('11111111-1111-4111-8111-111111111111','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','url','hash','v1')`, /foreign key/);
  sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,language,extraction_state,extractor_version) VALUES
    ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','original',encode(sha256(convert_to('original','UTF8')),'hex'),'markdown','zh','complete','test-v1');`);
  fails(`UPDATE knowledge_content_revision SET body_text='rewritten'`, /immutable/);
  fails(`INSERT INTO knowledge_content_revision(user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version) VALUES
    ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','body','forged','text','partial','test')`,/knowledge_revision_body_hash_matches/);
  fails(`UPDATE content_item SET current_revision_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc' WHERE id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'`, /foreign key/);
  sql(`INSERT INTO knowledge_reader_state(user_id,item_id,completed_at) VALUES
    ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',now());`);
  sql(`INSERT INTO knowledge_value_feedback(user_id,item_id,phase,value) VALUES
    ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','after_read',0);`);
  assert.equal(sql(`SELECT value FROM knowledge_value_feedback`), '0');
  fails(`UPDATE knowledge_value_feedback SET value=101`, /check constraint/);
  assert.equal(sql(`SET ROLE authenticated; SET request.jwt.claim.sub='22222222-2222-4222-8222-222222222222'; SELECT count(*) FROM knowledge_content_revision;`), '0');
  assert.equal(sql(`SET ROLE authenticated; SET request.jwt.claim.sub='11111111-1111-4111-8111-111111111111'; SELECT count(*) FROM knowledge_content_revision;`), '1');
  fails(`SET ROLE authenticated; UPDATE knowledge_value_feedback SET value=100`, /permission denied/);
  fails(`SET ROLE anon; SELECT * FROM knowledge_content_revision`, /permission denied/);
  sql(file('../../../supabase/migrations/20260913161000_knowledge_reader_commands.sql'));
  const command = (event, action, payload, version=0, user='11111111-1111-4111-8111-111111111111') =>
    `SELECT public.knowledge_reader_command('${user}','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${event}','${action}','${JSON.stringify(payload).replaceAll("'", "''")}'::jsonb,${version});`;
  const event='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const result = JSON.parse(sql(command(event,'value',{phase:'after_read',value:50},1)));
  assert.equal(result.value,50); assert.equal(result.row_version,2);
  assert.deepEqual(JSON.parse(sql(command(event,'value',{phase:'after_read',value:50},1))),result);
  fails(command(event,'value',{phase:'after_read',value:75},1), /IDEMPOTENCY_CONFLICT/);
  fails(command('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','value',{phase:'after_read',value:75},1), /VERSION_CONFLICT/);
  fails(command('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','value',{phase:'after_read',value:75},0,'22222222-2222-4222-8222-222222222222'), /NOT_FOUND/);
  sql(command('ffffffff-ffff-4fff-8fff-ffffffffffff','reopen',{},1));
  assert.equal(sql('SELECT count(*) FROM knowledge_reader_state WHERE completed_at IS NOT NULL'),'0');
  sql(command('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','complete',{},2));
  assert.equal(sql('SELECT value FROM knowledge_value_feedback'),'50');
  assert.equal(sql('SELECT count(*) FROM knowledge_reader_state WHERE completed_at IS NOT NULL'),'1');
  fails(`SET ROLE authenticated; ${command(event,'value',{phase:'after_read',value:50},1)}`, /permission denied/);
  const concurrent = await Promise.allSettled(Array.from({length:10},()=>promisify(execFile)('psql',
    ['-X','-qAt','-v','ON_ERROR_STOP=1','-h',host,'-p',port,'-d',db,'-c',command(randomUUID(),'value',{phase:'after_read',value:75},2)],{encoding:'utf8'})));
  assert.equal(concurrent.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(concurrent.filter(result=>result.status==='rejected' && result.reason.stderr.includes('VERSION_CONFLICT')).length,9);
  assert.equal(sql('SELECT row_version FROM knowledge_value_feedback'),'3');
  const replayEvent=randomUUID();
  const replay=await Promise.all(Array.from({length:10},()=>promisify(execFile)('psql',
    ['-X','-qAt','-v','ON_ERROR_STOP=1','-h',host,'-p',port,'-d',db,'-c',command(replayEvent,'value',{phase:'after_read',value:0},3)],{encoding:'utf8'})));
  assert.equal(new Set(replay.map(result=>result.stdout)).size,1);
  assert.equal(sql('SELECT row_version FROM knowledge_value_feedback'),'4');
  sql(file('../../../supabase/migrations/20260913163000_knowledge_activity.sql'));
  sql(`INSERT INTO knowledge_capture_receipt(id,user_id,item_id,client_event_uuid,request_hash,hash_version,captured_at,capture_timezone,local_date,origin_kind,result) VALUES
    ('12121212-1212-4212-8212-121212121212','11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',gen_random_uuid(),'hash','test-v1',now(),'Asia/Shanghai','2026-09-13','manual','{}');
    INSERT INTO knowledge_collection_event(user_id,item_id,receipt_id,local_date) VALUES
    ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','12121212-1212-4212-8212-121212121212','2026-09-13');`);
  assert.equal(sql(`SELECT count FROM knowledge_activity('11111111-1111-4111-8111-111111111111','2026-09-01','2026-09-13')`),'1');
  fails(`UPDATE knowledge_collection_event SET local_date='2026-09-12'`,/IMMUTABLE_COLLECTION_EVENT/);
  sql(`INSERT INTO knowledge_capture_receipt(id,user_id,item_id,client_event_uuid,request_hash,hash_version,captured_at,capture_timezone,local_date,origin_kind,result) VALUES
    ('34343434-3434-4434-8434-343434343434','22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',gen_random_uuid(),'hash','test-v1',now(),'UTC','2026-09-13','import','{}');`);
  fails(`INSERT INTO knowledge_collection_event(user_id,item_id,receipt_id,local_date) VALUES
    ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','34343434-3434-4434-8434-343434343434','2026-09-13')`,/INVALID_COLLECTION_EVENT/);
  assert.equal(sql(`SELECT count(*) FROM knowledge_activity('22222222-2222-4222-8222-222222222222','2026-09-01','2026-09-13')`),'0');
  assert.equal(sql(`SELECT count(*) FROM knowledge_collected_on('22222222-2222-4222-8222-222222222222','2026-09-13',50,null)`),'0');
  fails(`SELECT * FROM knowledge_activity('11111111-1111-4111-8111-111111111111','2024-01-01','2026-09-13')`,/INVALID_DATE_RANGE/);
  fails(file('../../../supabase/rollbacks/20260913160000_knowledge_foundation.sql'), /nonempty/);
  console.log(JSON.stringify({ passed: true, database: 'disposable-local', checks: ['migration replay','cross-user foreign keys','immutable body','body hash enforced at insert','revision ownership','zero value','value bounds','two-user RLS','direct writes denied','anonymous denied','nonempty rollback guarded','idempotency conflict','optimistic conflict','completion independent of value','10-way conflicting writers','10-way same-event replay'] }));
} finally {
  call('postgres', `DROP DATABASE ${db} WITH (FORCE);`);
}
