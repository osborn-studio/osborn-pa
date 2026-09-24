import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { hashBody, scoreArticleRevision, SCORING_IDENTITY } from '../app/api/lib/knowledge/article-quality/index.js';
import { evaluateReadingMetadataCandidate } from '../app/api/lib/knowledge/reading-policy.js';

// Deliberately accepts neither a connection URL nor an existing database.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1')
  || (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const db = `pa_policy_test_${randomUUID().replaceAll('-', '')}`;
const args = database => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', database];
const call = (database, input) => execFileSync('psql', args(database), { input, encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(db, input);
const parallelSql = async input => (await promisify(execFile)('psql', [...args(db), '-c', input], { encoding: 'utf8', env })).stdout.trim();
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const json = value => `${quote(JSON.stringify(value))}::jsonb`;
function fails(statement, expected) {
  let error; try { sql(statement); } catch (caught) { error = caught; }
  assert.ok(error, 'SQL unexpectedly succeeded'); assert.match(String(error.stderr || error.message), expected);
}
const users = [randomUUID(), randomUUID()];
const defaults = { version: 1, rule_min: 80, value_min: 75, allow_personal_override: false };
const payload = { activate: true, rule_min: 80, value_min: 75, allow_personal_override: true };
const current = user => JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_read_policy_current('${user}')`));
const activate = (user, event, expected = 1, patch = {}) => `SET ROLE service_role; SELECT public.knowledge_read_policy_activate('${user}','${event}',${expected},${json({ ...payload, ...patch })})`;
const candidates = (user, limit = 51, after = null) => JSON.parse(sql(`SET ROLE service_role;
  SELECT coalesce(jsonb_agg(c),'[]') FROM public.knowledge_read_candidates('${user}',${json(SCORING_IDENTITY)},${limit},
    ${after ? quote(after.item.first_seen_at) + '::timestamptz' : 'null'},${after ? quote(after.item.id) + '::uuid' : 'null'}) c`));
const migration = '../../../supabase/migrations/20260913164000_knowledge_read_policy.sql';
const rollback = '../../../supabase/rollbacks/20260913164000_knowledge_read_policy.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  assert.equal(sql('SHOW server_encoding'), 'UTF8');
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES('${users[0]}'),('${users[1]}');`);
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  sql(file('../../../supabase/migrations/20260913160000_knowledge_foundation.sql'));
  sql(file('../../../supabase/migrations/20260913162000_knowledge_score_jobs.sql'));
  assert.equal(sql(`SELECT to_regprocedure('public.knowledge_read_policy_current(uuid)')`), '');
  sql(file(migration)); sql(file(migration)); sql(file(rollback)); sql(file(migration));
  for (const user of users) assert.deepEqual(current(user), defaults);
  assert.equal(sql('SELECT count(*) FROM public.knowledge_read_policy'), '0');
  // Failure at the final audit INSERT must roll back default materialization
  // and both activation writes, too.
  sql(`CREATE FUNCTION public.test_policy_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    RAISE EXCEPTION 'INJECTED_POLICY_FAILURE'; END $$;
    CREATE TRIGGER test_policy_failure BEFORE INSERT ON public.knowledge_read_policy_event
      FOR EACH ROW EXECUTE FUNCTION public.test_policy_failure()`);
  fails(activate(users[0], randomUUID()), /INJECTED_POLICY_FAILURE/);
  assert.equal(sql('SELECT count(*) FROM public.knowledge_read_policy'), '0');
  assert.equal(sql('SELECT count(*) FROM public.knowledge_read_policy_event'), '0');
  sql('DROP TRIGGER test_policy_failure ON public.knowledge_read_policy_event; DROP FUNCTION public.test_policy_failure()');
  const signatures = JSON.parse(sql(`SELECT jsonb_agg(p.oid::regprocedure::text) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND (p.proname LIKE 'knowledge_read_policy_%' OR p.proname='knowledge_read_candidates')`));
  for (const role of ['anon', 'authenticated']) {
    for (const name of signatures) assert.equal(sql(`SELECT has_function_privilege('${role}',${quote(name)},'EXECUTE')`), 'f');
    fails(`SET ROLE ${role}; SELECT public.knowledge_read_policy_current('${users[0]}')`, /permission denied/);
    fails(`SET ROLE ${role}; SELECT * FROM public.knowledge_read_candidates('${users[0]}',${json(SCORING_IDENTITY)})`, /permission denied/);
    fails(`SET ROLE ${role}; INSERT INTO public.knowledge_read_policy(user_id,version) VALUES('${users[0]}',99)`, /permission denied/);
    fails(`SET ROLE ${role}; INSERT INTO public.knowledge_read_policy_event(user_id,event_uuid,payload,expected_version,result)
      VALUES('${users[0]}','${randomUUID()}',${json(payload)},1,${json(defaults)})`, /permission denied/);
  }
  const events = Array.from({ length: 10 }, () => randomUUID());
  const writes = await Promise.allSettled(events.map(event => parallelSql(activate(users[0], event))));
  assert.equal(writes.filter(r => r.status === 'fulfilled').length, 1);
  for (const r of writes.filter(r => r.status === 'rejected')) assert.match(String(r.reason.stderr), /VERSION_CONFLICT/);
  const winner = writes.findIndex(r => r.status === 'fulfilled');
  const originalResult = JSON.parse(writes[winner].value);
  assert.deepEqual(originalResult, { ...defaults, version: 2, allow_personal_override: true });
  assert.deepEqual(JSON.parse(sql(activate(users[0], events[winner]))), originalResult);
  const retries = await Promise.all(Array.from({ length: 10 }, () => parallelSql(activate(users[0], events[winner]))));
  for (const retry of retries) assert.deepEqual(JSON.parse(retry), originalResult);
  fails(activate(users[0], events[winner], 1, { rule_min: 81 }), /IDEMPOTENCY_CONFLICT/);
  fails(activate(users[0], events[winner], 2), /IDEMPOTENCY_CONFLICT/);
  fails(activate(users[0], randomUUID(), 1), /VERSION_CONFLICT/);
  for (const patch of [{ activate: false }, { rule_min: '80' }, { rule_min: 111 }, { value_min: -1 }, { value_min: 75.5 }, { allow_personal_override: null }, { explicit_priority: true }]) {
    fails(activate(users[0], randomUUID(), 2, patch), /INVALID_POLICY/);
  }
  assert.equal(sql(`SELECT count(*) FROM public.knowledge_read_policy WHERE user_id='${users[0]}'`), '2');
  assert.deepEqual(JSON.parse(sql(`SELECT jsonb_build_object('version',version,'rule_min',rule_min,'value_min',value_min,
    'allow_personal_override',allow_personal_override) FROM public.knowledge_read_policy WHERE user_id='${users[0]}' AND version=1`)), defaults);
  assert.equal(sql(`SELECT count(*) FROM public.knowledge_read_policy_event WHERE user_id='${users[0]}'`), '1');
  sql(activate(users[0], randomUUID(), 2, { rule_min: 0, value_min: 0 }));
  assert.equal(current(users[0]).version, 3);
  assert.deepEqual(JSON.parse(sql(activate(users[0], events[winner]))), originalResult); // replay even after later activation
  assert.equal(sql(`SELECT count(*) FROM public.knowledge_read_policy WHERE user_id='${users[0]}' AND active`), '1');
  fails(`UPDATE public.knowledge_read_policy SET rule_min=1 WHERE user_id='${users[0]}' AND version=1`, /immutable/);
  fails(`UPDATE public.knowledge_read_policy_event SET payload='{}' WHERE user_id='${users[0]}'`, /immutable/);
  assert.deepEqual(current(users[1]), defaults);
  // The same event UUID is independent in the other account.
  sql(activate(users[1], events[winner]));
  for (const user of users) {
    const expected = user === users[0] ? '2' : '1';
    assert.equal(sql(`SET ROLE authenticated; SET request.jwt.claim.sub='${user}'; SELECT count(*) FROM public.knowledge_read_policy_event`), expected);
    assert.equal(sql(`SET ROLE authenticated; SET request.jwt.claim.sub='${user}'; SELECT count(*) FROM public.knowledge_read_policy WHERE user_id<>'${user}'`), '0');
  }
  fails(file(rollback), /nonempty/);

  const fixtures = [];
  function insertRevision(user, item, patch = {}) {
    const r = { id: randomUUID(), user_id: user, item_id: item, body_text: '技术研究与实验证据。'.repeat(100),
      format: 'markdown', language: 'zh', domain: 'technology', extraction_state: 'complete',
      source_metadata: { content_kind: 'original', article_format: 'longform', original_title: '不可变标题', private_extra: 'PRIVATE' }, ...patch };
    sql(`INSERT INTO public.knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,language,domain,extraction_state,extractor_version,source_metadata)
      VALUES('${r.id}','${user}','${item}',${quote(r.body_text)},'${hashBody(r.body_text)}',${quote(r.format)},${quote(r.language)},${quote(r.domain)},${quote(r.extraction_state)},'local-test',${json(r.source_metadata)})`);
    return r;
  }
  function commitScore(r, value = 80) {
    const job = randomUUID();
    sql(`INSERT INTO public.knowledge_job(id,user_id,item_id,revision_id,kind,dedupe_key)
      VALUES('${job}','${r.user_id}','${r.item_id}','${r.id}','score','${job}')`);
    const lease = JSON.parse(sql('SET ROLE service_role; SELECT public.knowledge_score_jobs_claim(1,60)'))[0];
    const snapshot = { ...scoreArticleRevision(r), score: value, level: value >= 80 ? 'S' : value >= 60 ? 'A' : value >= 40 ? 'B' : 'C' };
    // Shape-valid controlled scores test threshold boundaries, not engine accuracy.
    snapshot.fast_rejected = false; snapshot.profile = 'local-test';
    sql(`SET ROLE service_role; SELECT public.knowledge_score_job_complete('${lease.job_id}','${lease.lease_token}',${json(snapshot)})`);
    return snapshot;
  }
  for (let n = 0; n < 56; n++) {
    const user = n === 55 ? users[1] : users[0]; const item = randomUUID();
    sql(`INSERT INTO public.content_item(id,canonical_id,user_id,title_norm,first_seen_at)
      VALUES('${item}','${item}','${user}','Mutable title','2026-09-13T12:00:00.123456Z')`);
    const r = insertRevision(user, item);
    sql(`UPDATE public.content_item SET current_revision_id='${r.id}' WHERE user_id='${user}' AND id='${item}'`);
    fixtures.push(r);
  }
  const all = candidates(users[0], 500); assert.equal(all.length, 51);
  assert.equal(candidates(users[0], 1).length, 1);
  assert.equal(candidates(users[0], 0).length, 1);
  fails(`SET ROLE service_role; SELECT public.knowledge_read_candidates('${users[0]}','{}')`, /INVALID_CANDIDATE_QUERY/);
  fails(`SET ROLE service_role; SELECT public.knowledge_read_candidates('${users[0]}',${json(SCORING_IDENTITY)},51,now(),null)`, /INVALID_CANDIDATE_QUERY/);
  assert.ok(all.every(row => row.revision && row.revision.has_original_body === true));
  assert.equal(candidates(users[1]).length, 1);
  const page1 = candidates(users[0], 20); const page2 = candidates(users[0], 20, page1.at(-1)); const page3 = candidates(users[0], 20, page2.at(-1));
  assert.deepEqual([page1.length, page2.length, page3.length], [20, 20, 15]);
  const ids = [...page1, ...page2, ...page3].map(r => r.item.id);
  assert.equal(new Set(ids).size, 55); assert.deepEqual(ids, [...ids].sort().reverse());
  const text = JSON.stringify(all);
  for (const forbidden of ['body_text', 'legacy_body', 'PRIVATE', fixtures[0].body_text]) assert.ok(!text.includes(forbidden));
  fails(`UPDATE public.content_item SET current_revision_id='${fixtures[55].id}' WHERE user_id='${users[0]}' AND id='${fixtures[0].item_id}'`, /foreign key/);
  fails(`UPDATE public.content_item SET current_revision_id='${fixtures[1].id}' WHERE user_id='${users[0]}' AND id='${fixtures[0].item_id}'`, /foreign key/);
  // Remove most fixtures so threshold cases fit one bounded response.
  sql(`UPDATE public.content_item SET removed_at=now() WHERE user_id='${users[0]}' AND id NOT IN (${fixtures.slice(0, 8).map(r => quote(r.item_id)).join(',')})`);
  for (let n = 0; n < 8; n++) commitScore(fixtures[n], n === 1 ? 79 : n === 7 ? 0 : 80);
  for (const [n, value] of [[2, 0], [3, 74], [4, 75]]) sql(`INSERT INTO public.knowledge_value_feedback(user_id,item_id,phase,value) VALUES('${users[0]}','${fixtures[n].item_id}','after_read',${value})`);
  sql(`INSERT INTO public.knowledge_reader_state(user_id,item_id,completed_at) VALUES('${users[0]}','${fixtures[5].item_id}',now());
    INSERT INTO public.knowledge_value_feedback(user_id,item_id,phase,value) VALUES('${users[0]}','${fixtures[0].item_id}','expectation',0)`);
  const newer = insertRevision(users[0], fixtures[6].item_id);
  sql(`UPDATE public.content_item SET current_revision_id='${newer.id}' WHERE user_id='${users[0]}' AND id='${newer.item_id}'`);
  // Later shadow snapshot must not mask the current active score.
  sql(`INSERT INTO public.knowledge_rule_score(user_id,revision_id,applicability,score,max_score,level,details,engine_version,engine_hash,config_hash,normalization_version,result_snapshot,created_at)
    SELECT user_id,revision_id,applicability,score,max_score,level,details,'shadow','shadow',config_hash,normalization_version,
      result_snapshot||'{"engine_hash":"shadow","engine_version":"shadow"}',now()+interval '1 day'
    FROM public.knowledge_rule_score WHERE user_id='${users[0]}' AND revision_id='${fixtures[0].id}'`);
  const rows = candidates(users[0]); assert.equal(rows.length, 8);
  assert.equal(rows.find(e => e.item.id === fixtures[0].item_id).score.engine_hash, SCORING_IDENTITY.engine_hash);
  assert.equal(rows.find(e => e.item.id === fixtures[6].item_id).score, null);
  const decisions = new Map(rows.map(entry => [entry.item.id, evaluateReadingMetadataCandidate({ ...entry, accessible: true }, defaults)]));
  for (const n of [0, 4]) assert.equal(decisions.get(fixtures[n].item_id).bucket, 'automatic');
  for (const n of [1, 2, 3, 5, 6, 7]) assert.equal(decisions.get(fixtures[n].item_id).bucket, 'excluded');
  // Explicit completion, 0, threshold filtering are decisions over actual RPC metadata.
  assert.equal(decisions.get(fixtures[5].item_id).reason_code, 'completed');
  assert.equal(decisions.get(fixtures[2].item_id).reason_code, 'after_read_below_threshold');
  // Immutable whitespace and incomplete revisions cannot be mistaken for an
  // original complete body by the metadata-only RPC projection.
  const whitespace = insertRevision(users[0], fixtures[6].item_id, { body_text: '\uFEFF\u2000 \n' });
  sql(`UPDATE public.content_item SET current_revision_id='${whitespace.id}' WHERE user_id='${users[0]}' AND id='${whitespace.item_id}'`);
  assert.equal(candidates(users[0]).find(e => e.item.id === whitespace.item_id).revision.has_original_body, false);
  const partial = insertRevision(users[0], fixtures[6].item_id, { extraction_state: 'partial' });
  sql(`UPDATE public.content_item SET current_revision_id='${partial.id}' WHERE user_id='${users[0]}' AND id='${partial.item_id}'`);
  const partialEntry = candidates(users[0]).find(e => e.item.id === partial.item_id);
  assert.equal(partialEntry.revision.extraction_state, 'partial');
  assert.equal(evaluateReadingMetadataCandidate({ ...partialEntry, accessible: true }, defaults).bucket, 'excluded');
  // Account cascade removes both policy versions and event history.
  sql(`DELETE FROM auth.users WHERE id='${users[1]}'`);
  assert.equal(sql(`SELECT count(*) FROM public.knowledge_read_policy_event WHERE user_id='${users[1]}'`), '0');
  assert.equal(sql(`SELECT count(*) FROM public.knowledge_read_policy WHERE user_id='${users[1]}'`), '0');
  console.log(JSON.stringify({ passed: true, database: 'disposable-local', checks: ['UTF8 template0', 'migration replay/empty rollback',
    'service-role RPC grants', 'two-user RLS and cascade', '10 concurrent policy writers', 'idempotent replay/conflicts',
    'defaults and immutable history', 'max51 and keyset pagination', 'no bodies/private metadata',
    'composite current revision', 'active versus shadow/old score', 'completion and 0/75/80 filtering', 'nonempty rollback refusal'] }));
} catch (error) {
  if (!created) console.error('LOCAL_POSTGRES_UNAVAILABLE: real DB validation did not run; parent must run this harness on 127.0.0.1:55439.');
  throw error;
} finally {
  if (created) call('postgres', `DROP DATABASE ${db} WITH (FORCE)`);
}
