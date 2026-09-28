import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-brain-machine-db). No application
// environment, credentials, provider or production database. All articles are synthetic.
// Proves the IMA connector import (cloud migration M6) creates exactly the canonical shape of
// the 2026-09-21 historical import, which Brain's `source`/`enqueue` accept.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_ima_import_test_${randomUUID().replaceAll('-', '')}`;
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
const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
const user = randomUUID(), other = randomUUID();
const migration = '../../../supabase/migrations/20260928120000_knowledge_ima_import.sql';
const rollback = '../../../supabase/rollbacks/20260928120000_knowledge_ima_import.sql';
const importSql = (article, who = user, role = 'service_role') =>
  `SET ROLE ${role}; SELECT public.knowledge_ima_import(${q(who)}::uuid, ${q(JSON.stringify(article))}::jsonb);`;
const importIma = (article, who) => JSON.parse(sql(importSql(article, who)));
const access = (action, input, who = user) =>
  JSON.parse(sql(`SET ROLE service_role; SELECT public.brain_machine_access(${q(who)},${q(action)},${q(JSON.stringify(input))});`));
const count = table => Number(sql(`SELECT count(*) FROM ${table}`));
const counts = () => ({ saved: count('saved_urls'), items: count('content_item'), revisions: count('knowledge_content_revision'), imports: count('knowledge_legacy_import') });
const article = (id, overrides = {}) => ({
  external_id: id,
  url: `https://mp.weixin.qq.com/s/${id}?utm_source=x`,
  url_norm: `https://mp.weixin.qq.com/s/${id}`,
  title: `标题 ${id}`,
  body: `Synthetic 正文 for ${id} 😀`,
  source_path: `IMA-KB-陈斌的知识库/${id}.md`,
  source_name: 'IMA',
  imported_at: '2026-09-27T18:04:23.767Z',
  ...overrides,
});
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
  for (const role of ['anon', 'authenticated']) fails(importSql(article('wechatarticle_denied'), user, role));

  // New web article: legacy row + canonical identity + unverified revision + import receipt.
  const first = importIma(article('wechatarticle_a'));
  assert.equal(first.ok, true); assert.equal(first.status, 'queued');
  assert.equal(first.canonical_id, sql(`SELECT canonical_id FROM content_item WHERE id=${q(first.item_id)}`));
  const saved = JSON.parse(sql(`SELECT to_jsonb(s) FROM saved_urls s WHERE id=${q(first.saved_id)}`));
  assert.equal(saved.user_id, user); assert.equal(saved.channel, 'ima'); assert.equal(saved.external_id, 'wechatarticle_a');
  assert.equal(saved.url, 'https://mp.weixin.qq.com/s/wechatarticle_a?utm_source=x'); assert.equal(saved.source_type, 'webpage');
  assert.equal(saved.content, 'Synthetic 正文 for wechatarticle_a 😀'); assert.deepEqual(saved.tags, ['source/ima', 'connector/ima']);
  assert.equal(saved.source_name, 'IMA'); assert.equal(saved.source_path, 'IMA-KB-陈斌的知识库/wechatarticle_a.md');
  assert.equal(saved.obsidian_path, null, 'PA owns the canonical path');
  const item = JSON.parse(sql(`SELECT to_jsonb(i) FROM content_item i WHERE id=${q(first.item_id)}`));
  assert.equal(item.saved_url_id, first.saved_id); assert.equal(item.url_norm, 'https://mp.weixin.qq.com/s/wechatarticle_a');
  assert.equal(item.identity_state, 'resolved'); assert.equal(item.current_revision_id, first.revision_id);
  assert.match(item.canonical_path, /^00-inbox\/[0-9a-f-]{36}\.md$/);
  assert.equal(sql(`SELECT body_text=${q(saved.content)} AND extraction_state='partial' FROM knowledge_content_revision WHERE id=${q(first.revision_id)}`), 't');
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_import WHERE saved_url_id=${q(first.saved_id)} AND item_id=${q(first.item_id)}`), '1');
  assert.equal(sql("SELECT count(*) FROM knowledge_job"), '0', 'no network, scoring or extraction job is fabricated');

  // Brain accepts it exactly like a historical import, and enqueue still needs explicit consent.
  const source = access('source', { saved_id: first.saved_id });
  assert.equal(source.ok, true); assert.equal(source.pins.body_hash, sha(saved.content));
  const consent = { authorization_id: randomUUID(), saved_id: first.saved_id, pins: source.pins, model: 'deepseek-flash', authorize_external_processing: true };
  assert.equal(access('enqueue', { ...consent, authorize_external_processing: false }).code, 'BRAIN_AUTHORIZATION_REQUIRED');
  assert.equal(access('enqueue', consent).ok, true);

  // Replays and identity duplicates never write.
  let before = counts();
  const replay = importIma(article('wechatarticle_a', { body: 'changed body' }));
  assert.deepEqual([replay.status, replay.reason, replay.saved_id, replay.item_id, replay.canonical_id], ['duplicate', 'external_id', first.saved_id, first.item_id, first.canonical_id]);
  const sameUrl = importIma(article('wechatarticle_other', { url: 'https://mp.weixin.qq.com/s/wechatarticle_a#frag', url_norm: 'https://mp.weixin.qq.com/s/wechatarticle_a' }));
  assert.deepEqual([sameUrl.status, sameUrl.reason, sameUrl.item_id], ['duplicate', 'url', first.item_id]);
  assert.deepEqual(counts(), before);
  assert.equal(importIma(article('wechatarticle_a'), other).status, 'queued', 'identity is scoped by owner');

  // Notes without a URL use the audited note_clip representation and body identity.
  const noteBody = 'Synthetic note body without a link.';
  const note = importIma(article('wechatarticle_note', { url: null, url_norm: null, body: noteBody }));
  assert.equal(note.status, 'queued');
  assert.equal(sql(`SELECT url || '|' || source_type FROM saved_urls WHERE id=${q(note.saved_id)}`), `note://ima/${sha('wechatarticle_note')}|note_clip`);
  assert.equal(access('source', { saved_id: note.saved_id }).ok, true);
  before = counts();
  const sameNote = importIma(article('wechatarticle_note2', { url: null, url_norm: null, body: noteBody }));
  assert.deepEqual([sameNote.status, sameNote.reason, sameNote.item_id], ['duplicate', 'body', note.item_id]);
  assert.deepEqual(counts(), before);

  // A refused import rolls the legacy row back with it.
  before = counts();
  const tooLarge = importIma(article('wechatarticle_big', { body: 'x'.repeat(2 * 1024 * 1024 + 1) }));
  assert.deepEqual(tooLarge, { ok: false, code: 'LEGACY_BODY_TOO_LARGE' });
  sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(first.item_id)}`);
  const removed = importIma(article('wechatarticle_again', { url: 'https://mp.weixin.qq.com/s/wechatarticle_a', url_norm: 'https://mp.weixin.qq.com/s/wechatarticle_a' }));
  assert.deepEqual(removed, { ok: false, code: 'ITEM_REMOVED' }, 'a removed item is never revived');
  assert.deepEqual(importIma(article('wechatarticle_a')), { ok: false, code: 'ITEM_REMOVED' }, 'nor accepted as a duplicate by its media id');
  sql(`UPDATE content_item SET removed_at=null WHERE id=${q(first.item_id)}`);
  assert.deepEqual(counts(), before);

  // Closed, validated input.
  for (const bad of [
    { ...article('wechatarticle_x'), folder: 'Secret' },
    article('../etc/passwd'),
    article('wechatarticle_x', { body: '   ' }),
    article('wechatarticle_x', { url: 'ftp://example.org/a', url_norm: 'ftp://example.org/a' }),
    article('wechatarticle_x', { url_norm: null }),
    article('wechatarticle_x', { url: null }),
    article('wechatarticle_x', { imported_at: 'not a date' }),
    article('wechatarticle_x', { title: 'x'.repeat(1025) }),
  ]) fails(importSql(bad), /INVALID_IMA_IMPORT/);
  assert.deepEqual(counts(), before);

  // Concurrent deliveries of one article create one identity.
  const racer = article('wechatarticle_race');
  const raced = (await Promise.all([parallelSql(importSql(racer)), parallelSql(importSql(racer))])).map(line => JSON.parse(line.split('\n').at(-1)));
  assert.deepEqual(raced.map(r => r.status).sort(), ['duplicate', 'queued']);
  assert.equal(raced[0].saved_id, raced[1].saved_id);

  // Still works for an owner whose legacy write fence is active: the insert carries an exact permit.
  sql(`INSERT INTO knowledge_legacy_write_policies(user_id,activated_capture_epoch) SELECT ${q(user)},capture_epoch FROM knowledge_capture_account WHERE user_id=${q(user)}`);
  fails(`INSERT INTO saved_urls(user_id,url,title,content,channel) VALUES(${q(user)},'https://example.org/direct','t','b','ima')`, /KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  assert.equal(importIma(article('wechatarticle_fenced')).status, 'queued');

  sql(file(rollback));
  fails(importSql(article('wechatarticle_after_rollback')), /does not exist/);
  assert.equal(count('saved_urls'), 5, 'rollback keeps imported articles');
  console.log('PASS: IMA import creates historical-import shape accepted by Brain, dedupes by external id/URL/body, rolls back refusals, serializes races, honours the write fence.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
