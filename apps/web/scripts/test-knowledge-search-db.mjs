import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-brain-machine-db). No application
// environment, credentials, provider or production database. All articles are synthetic.
// Proves knowledge_search (knowledge loop item 5): title > visible Brain analysis > body ranking,
// analysis text searchable only while `load` would show it, literal matching, owner scope.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_knowledge_search_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const parallelSql = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], { encoding: 'utf8', env })).stdout.trim();
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern = /permission denied/) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const access = (action, input, who = user) =>
  JSON.parse(sql(`SET ROLE service_role; SELECT public.brain_machine_access(${q(who)},${q(action)},${q(JSON.stringify(input))});`));
const user = randomUUID(), other = randomUUID();
const migration = '../../../supabase/migrations/20261007140000_knowledge_search.sql';
const rollback = '../../../supabase/rollbacks/20261007140000_knowledge_search.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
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
  for (const name of ['20260913160000_knowledge_foundation.sql', '20260913161000_knowledge_reader_commands.sql',
    '20260913162000_knowledge_score_jobs.sql', '20260913163000_knowledge_activity.sql',
    '20260913163500_knowledge_revision_hash_guard.sql', '20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  for (const name of ['20260913164500_knowledge_queue_status.sql', '20260913165000_knowledge_capture.sql',
    '20260920150000_knowledge_extraction_jobs.sql', '20260920160000_knowledge_legacy_backfill.sql',
    '20260920170000_knowledge_legacy_capture.sql', '20260921000000_knowledge_materialization.sql',
    '20260921010000_knowledge_legacy_write_fence.sql', '20260923180000_brain_machine_analysis.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  sql(file(migration)); sql(file(migration));
  const searchSql = (query, who = user, role = 'service_role', limit = 50, filters = {}, machine = true) =>
    `SET ROLE ${role}; SELECT public.knowledge_search(${q(who)}::uuid, ${q(query)}, ${limit}, ${q(JSON.stringify(filters))}::jsonb, ${machine});`;
  const search = (query, who) => JSON.parse(sql(searchSql(query, who)));
  const ids = r => r.map(x => x.saved_id);
  function fixture({ who = user, title = 'Title', body = 'Synthetic 原文', created = null } = {}) {
    const saved = randomUUID(), url = `https://synthetic.test/${saved}`;
    sql(`INSERT INTO saved_urls(id,user_id,url,title,content${created ? ',created_at' : ''}) VALUES(${q(saved)},${q(who)},${q(url)},${q(title)},${q(body)}${created ? `,${q(created)}` : ''})`);
    const fingerprint = sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM saved_urls s WHERE id=${q(saved)}`);
    const epoch = sql(`SELECT coalesce((SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(who)}),1)`);
    assert.equal(JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(who)},${q(saved)},${q(fingerprint)},${q(url)},${epoch})`)).ok, true);
    return saved;
  }
  const analyse = (saved, summary, topics = [], who = user) => {
    const source = access('source', { saved_id: saved }, who);
    const job = access('enqueue', { authorization_id: randomUUID(), saved_id: saved, pins: source.pins, model: 'deepseek-flash', authorize_external_processing: true }, who).job;
    sql(`INSERT INTO brain_machine_private.result(job_id,payload,digest) VALUES(${q(job.id)},${q(JSON.stringify({ conclusion: 'read', summary, topics, dimensions: [] }))}::jsonb,repeat('a',64))`);
    sql(`UPDATE brain_machine_private.job SET state='published' WHERE id=${q(job.id)}`);
    return job.id;
  };
  for (const role of ['anon', 'authenticated']) fails(searchSql('x', user, role));

  // Ranking: title (3) > visible analysis (2) > body (1); ties by number of fields, then recency.
  const inTitle = fixture({ title: '大模型推理成本', created: '2026-09-01T00:00:00Z' });
  const inAnalysis = fixture({ title: 'Other', body: 'nothing relevant' });
  analyse(inAnalysis, '讨论了大模型推理的成本结构', ['AI 基础设施']);
  const inBody = fixture({ title: 'Plain', body: '前言……这里提到大模型推理的价格战……结尾', created: '2026-09-05T00:00:00Z' });
  const older = fixture({ title: 'Older', body: '大模型推理', created: '2026-08-01T00:00:00Z' });
  const unrelated = fixture({ title: 'Unrelated', body: 'nothing' });
  let r = search('大模型推理');
  assert.deepEqual(ids(r), [inTitle, inAnalysis, inBody, older]);
  assert.deepEqual(r[0].fields, ['title']); assert.equal(r[0].rank, 3);
  assert.deepEqual(r[1].fields, ['analysis']); assert.match(r[1].snippet, /大模型推理的成本结构/);
  assert.deepEqual(r[2].fields, ['body']); assert.match(r[2].snippet, /大模型推理的价格战/);
  assert.ok(r[2].snippet.length <= 200);
  assert.ok(!ids(r).includes(unrelated));
  // Topics are searchable; matching is case-insensitive.
  assert.deepEqual(ids(search('ai 基础设施')), [inAnalysis]);
  assert.deepEqual(ids(search('PLAIN')), [inBody]);

  // Canonical captures keep the real body in the current revision; saved_urls.content may be a placeholder.
  const captured = fixture({ title: 'Captured', body: '修订里才有的独特正文词' });
  // A capture (not a legacy import): no import record, placeholder projection in saved_urls.content.
  sql(`DELETE FROM knowledge_legacy_import WHERE saved_url_id=${q(captured)}`);
  sql(`UPDATE saved_urls SET content='Unverified capture; extraction pending.' WHERE id=${q(captured)}`);
  r = search('修订里才有的独特正文词');
  assert.deepEqual(ids(r), [captured], 'body search reads the current canonical revision');
  assert.match(r[0].snippet, /修订里才有的独特正文词/);
  assert.ok(!ids(search('Unverified capture')).includes(captured), 'the compatibility placeholder is not searched when a revision exists');
  // A capture whose canonical body is unavailable shows no body in the Reader, so nothing to search.
  // e.g. two live items claim the row (the Reader binds exactly one).
  sql(`INSERT INTO content_item(canonical_id,user_id,saved_url_id) VALUES(gen_random_uuid(),${q(user)},${q(captured)})`);
  assert.deepEqual(search('修订里才有的独特正文词'), [], 'an unbound revision is not served');
  assert.ok(!ids(search('Unverified capture')).includes(captured), 'and the placeholder is never served either');

  // Analysis text is searchable only while `load` would show it.
  const revoked = fixture({ title: 'R', body: 'x' });
  const job = analyse(revoked, '独有关键词甲');
  assert.deepEqual(ids(search('独有关键词甲')), [revoked]);
  sql(`UPDATE brain_machine_private.job SET state='revoked', revoked_at=now() WHERE id=${q(job)}`);
  assert.deepEqual(search('独有关键词甲'), [], 'revoked analysis is not searchable');
  const changed = fixture({ title: 'C', body: 'y' });
  analyse(changed, '独有关键词乙');
  sql(`UPDATE saved_urls SET content='edited after publication' WHERE id=${q(changed)}`);
  assert.deepEqual(search('独有关键词乙'), [], 'a changed source hides the analysis');
  // Body search follows what the Reader serves: an edited legacy import shows its legacy body.
  const edited = fixture({ title: 'E', body: '旧修订独特词' });
  sql(`UPDATE saved_urls SET content='新正文独特词' WHERE id=${q(edited)}`);
  assert.deepEqual(ids(search('新正文独特词')), [edited], 'the edited legacy body is searchable');
  assert.deepEqual(search('旧修订独特词'), [], 'the stale revision body is not searched');
  const held = fixture({ title: 'H', body: 'z' });
  const heldJob = analyse(held, '独有关键词丙');
  sql(`UPDATE brain_machine_private.job SET state='held' WHERE id=${q(heldJob)}`);
  assert.deepEqual(search('独有关键词丙'), [], 'a job that is not published shows nothing');

  // Literal matching: LIKE wildcards are escaped.
  const literal = fixture({ title: '100% 确定_的事', body: 'b' });
  assert.deepEqual(ids(search('100%')), [literal]);
  assert.deepEqual(ids(search('定_的')), [literal]);
  assert.deepEqual(ids(search('%')), [literal], 'a bare % only matches a literal %');
  assert.deepEqual(ids(search('_')), [literal], 'a bare _ only matches a literal _');

  // Owner scope, limits and validation.
  const foreign = fixture({ who: other, title: '大模型推理（他人）' });
  assert.ok(!ids(search('大模型推理')).includes(foreign));
  assert.deepEqual(ids(search('大模型推理', other)), [foreign]);
  assert.equal(JSON.parse(sql(searchSql('大模型推理', user, 'service_role', 2))).length, 2);
  for (const bad of ['', '   ', 'x'.repeat(201)]) fails(searchSql(bad), /INVALID_INPUT/);
  fails(searchSql('x', user, 'service_role', 0), /INVALID_INPUT/);
  fails(searchSql('x', user, 'service_role', 201), /INVALID_INPUT/);

  // List filters apply before the limit, so higher-ranked filtered-out rows never crowd out matches.
  const active = fixture({ title: 'Active', body: '过滤测试词' });
  const archived = [1, 2, 3].map(() => fixture({ title: '过滤测试词（已归档）', body: 'a' }));
  sql(`UPDATE saved_urls SET archived_at=now() WHERE id IN (${archived.map(q).join(',')})`);
  assert.deepEqual(ids(JSON.parse(sql(searchSql('过滤测试词', user, 'service_role', 2, { status: null })))), [active]);
  assert.equal(JSON.parse(sql(searchSql('过滤测试词', user, 'service_role', 2, { status: 'archived' }))).length, 2);
  sql(`UPDATE saved_urls SET read_at=now(), starred_at=now(), tags=ARRAY['机器学习'], obsidian_path='05-knowledge/x.md', corpus_state='ready', action_state='converted' WHERE id=${q(active)}`);
  for (const [filters, expected] of [
    [{ status: 'read' }, [active]], [{ status: 'unread' }, []], [{ status: 'starred' }, [active]],
    [{ tag: '机器学习' }, [active]], [{ tag: '其他' }, []], [{ folder: '05-knowledge' }, [active]], [{ folder: '05' }, []],
    [{ corpus_state: 'ready', action_state: 'converted' }, [active]], [{ corpus_state: 'pending' }, []],
  ]) assert.deepEqual(ids(JSON.parse(sql(searchSql('过滤测试词', user, 'service_role', 50, filters)))), expected, JSON.stringify(filters));
  for (const bad of [{ other: 1 }, { status: 'gone' }, { tag: 5 }, []]) fails(searchSql('x', user, 'service_role', 50, bad), /INVALID_INPUT/);
  // With machine analysis disabled (BRAIN_MACHINE_ENABLED off) the Reader serves saved_urls.content
  // and shows no analysis: search does the same.
  const legacy = (query) => ids(JSON.parse(sql(searchSql(query, user, 'service_role', 50, {}, false))));
  assert.deepEqual(legacy('讨论了大模型推理的成本结构'), [], 'no analysis matches while disabled');
  assert.ok(legacy('Unverified capture').includes(captured), 'the legacy body is what the disabled Reader shows');
  assert.ok(!legacy('修订里才有的独特正文词').includes(captured));

  // Briefing sources (knowledge loop item 7): the same analysis visibility and Reader body.
  const briefingMigration = '../../../supabase/migrations/20261008110000_knowledge_briefing_sources.sql';
  sql(file(briefingMigration)); sql(file(briefingMigration));
  const sourcesSql = (saved, who = user, role = 'service_role', machine = true) =>
    `SET ROLE ${role}; SELECT public.knowledge_briefing_sources(${q(who)}::uuid, ARRAY[${saved.map(q).join(',')}]::uuid[], ${machine})`;
  const sources = (saved, machine = true) => Object.fromEntries(JSON.parse(sql(sourcesSql(saved, user, 'service_role', machine))).map(x => [x.saved_id, x]));
  for (const role of ['anon', 'authenticated']) fails(sourcesSql([inAnalysis], user, role), /permission denied/);
  let b = sources([inAnalysis, revoked, changed, held, inBody, edited, captured, foreign]);
  assert.deepEqual(b[inAnalysis], { saved_id: inAnalysis, analysis_summary: '讨论了大模型推理的成本结构', conclusion: 'read', body_excerpt: 'nothing relevant' });
  for (const hidden of [revoked, changed, held]) assert.equal(b[hidden].analysis_summary, null, 'analysis hidden exactly when load would hide it');
  assert.match(b[inBody].body_excerpt, /大模型推理的价格战/);
  assert.equal(b[edited].body_excerpt, '新正文独特词', 'the body the Reader serves');
  assert.equal(b[captured].body_excerpt, null, 'an unbound capture serves no body');
  assert.equal(b[foreign], undefined, 'other owners are never returned');
  b = sources([inAnalysis, captured], false);
  assert.equal(b[inAnalysis].analysis_summary, null, 'no analysis while machine analysis is disabled');
  assert.match(b[captured].body_excerpt, /Unverified capture/, 'the disabled Reader serves the legacy body');
  // A still-valid source whose pins changed (a capture that got a new revision after analysis).
  const repinned = fixture({ title: 'P', body: '钉住前正文' });
  sql(`DELETE FROM knowledge_legacy_import WHERE saved_url_id=${q(repinned)}`);
  analyse(repinned, '钉住前的摘要');
  assert.equal(sources([repinned])[repinned].analysis_summary, '钉住前的摘要');
  const item = sql(`SELECT id FROM content_item WHERE saved_url_id=${q(repinned)}`), rev = randomUUID(), body = '钉住后的新正文';
  sql(`INSERT INTO knowledge_content_revision(id,user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version)
    VALUES(${q(rev)},${q(user)},${q(item)},${q(body)},encode(sha256(convert_to(${q(body)},'UTF8')),'hex'),'text','complete','synthetic-v1');
    UPDATE content_item SET current_revision_id=${q(rev)} WHERE id=${q(item)};`);
  assert.equal(JSON.parse(sql(`SET ROLE service_role; SELECT public.brain_machine_access(${q(user)},'source',${q(JSON.stringify({ saved_id: repinned }))})`)).ok, true, 'the source itself is still valid');
  assert.equal(sources([repinned])[repinned].analysis_summary, null, 'changed pins hide the analysis');
  assert.equal(sources([repinned])[repinned].body_excerpt, body);
  const long = fixture({ title: 'Long', body: `${'很长的正文。\n\n'.repeat(400)}` });
  assert.equal([...sources([long])[long].body_excerpt].length, 600);
  assert.doesNotMatch(sources([long])[long].body_excerpt, /\n/);
  fails(sourcesSql(Array.from({ length: 51 }, () => randomUUID())), /INVALID_INPUT/);
  fails(`SET ROLE service_role; SELECT public.knowledge_briefing_sources(${q(user)}::uuid, ARRAY[NULL]::uuid[], true)`, /INVALID_INPUT/);
  sql(file('../../../supabase/rollbacks/20261008110000_knowledge_briefing_sources.sql'));
  fails(sourcesSql([inAnalysis]), /does not exist/);

  sql(file(rollback));
  fails(searchSql('x'), /does not exist/);
  console.log('PASS: knowledge_search ranks title > visible analysis > body, hides analysis whenever load would, matches literally, is owner-scoped, bounded and service-only.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
