import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { normalizeCaptureUrl } from '../app/api/lib/knowledge/capture-contract.js';

// Disposable local PostgreSQL only (same harness as test-brain-machine-db). No application
// environment, credentials, provider or production database. All articles are synthetic.
// Proves knowledge_channel_import gives Telegram/clipper saves with a body exactly the canonical
// shape of the IMA connector and 2026-09-21 historical imports, which Brain's `source` accepts.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_channel_import_test_${randomUUID().replaceAll('-', '')}`;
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
const migration = '../../../supabase/migrations/20261006130000_knowledge_channel_import.sql';
const rollback = '../../../supabase/rollbacks/20261006130000_knowledge_channel_import.sql';
const hardening = '../../../supabase/migrations/20261006140000_knowledge_channel_import_hardening.sql';
const hardeningRollback = '../../../supabase/rollbacks/20261006140000_knowledge_channel_import_hardening.sql';
const importSql = (article, channel = 'telegram', who = user, role = 'service_role') =>
  `SET ROLE ${role}; SELECT public.knowledge_channel_import(${q(who)}::uuid, ${q(channel)}, ${q(JSON.stringify(article))}::jsonb);`;
const importChannel = (article, channel, who) => JSON.parse(sql(importSql(article, channel, who)));
const access = (action, input, who = user) =>
  JSON.parse(sql(`SET ROLE service_role; SELECT public.brain_machine_access(${q(who)},${q(action)},${q(JSON.stringify(input))});`));
const count = table => Number(sql(`SELECT count(*) FROM ${table}`));
const counts = () => ({ saved: count('saved_urls'), items: count('content_item'), revisions: count('knowledge_content_revision'), imports: count('knowledge_legacy_import') });
const page = (id, overrides = {}) => ({
  url: `https://example.org/articles/${id}?utm_source=x`,
  url_norm: `https://example.org/articles/${id}`,
  title: `标题 ${id}`,
  body: `Synthetic 正文 for ${id} 😀`,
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
  sql(file(hardening)); sql(file(hardening));
  fails("SET ROLE service_role; SELECT public.knowledge_legacy_url_norm('https://example.org/')");

  // The SQL approximation of PA's URL normalization agrees with capture-contract on the cases
  // legacy rows actually contain (case, default port, fragment, UTM, empty parts).
  for (const raw of ['https://Example.org/a', 'HTTPS://example.org:443/a/?b=1&utm_source=x#h', 'http://example.org:80',
    'http://example.org:8080/x?utm_id=1&utm_campaign=2', 'https://example.org/a?x=1&&utm_term=t&y',
    'https://example.org/?utm_source=a&', 'https://mp.weixin.qq.com/s?__biz=MzA&mid=1&idx=1&sn=abc&chksm=1#rd',
    'https://example.org/a?UTM_SOURCE=x&keep=1']) {
    assert.equal(sql(`SELECT public.knowledge_legacy_url_norm(${q(raw)})`), normalizeCaptureUrl(raw), raw);
  }
  assert.equal(sql("SELECT coalesce(public.knowledge_legacy_url_norm('https://u:p@example.org/a'),'null')"), 'null');
  assert.equal(sql("SELECT coalesce(public.knowledge_legacy_url_norm('note://telegram/abc'),'null')"), 'null');
  for (const role of ['anon', 'authenticated']) fails(importSql(page('denied'), 'telegram', user, role));

  // New web article from Telegram: legacy row + identity + unverified revision + import receipt.
  const first = importChannel(page('a'));
  assert.equal(first.ok, true); assert.equal(first.status, 'queued');
  assert.equal(first.canonical_id, sql(`SELECT canonical_id FROM content_item WHERE id=${q(first.item_id)}`));
  const saved = JSON.parse(sql(`SELECT to_jsonb(s) FROM saved_urls s WHERE id=${q(first.saved_id)}`));
  assert.equal(saved.channel, 'telegram'); assert.equal(saved.external_id, null); assert.equal(saved.source_type, 'webpage');
  assert.equal(saved.url, 'https://example.org/articles/a?utm_source=x'); assert.deepEqual(saved.tags, ['source/telegram']);
  assert.equal(saved.content, 'Synthetic 正文 for a 😀'); assert.equal(saved.obsidian_path, null);
  const item = JSON.parse(sql(`SELECT to_jsonb(i) FROM content_item i WHERE id=${q(first.item_id)}`));
  assert.equal(item.saved_url_id, first.saved_id); assert.equal(item.current_revision_id, first.revision_id);
  assert.equal(first.canonical_path, item.canonical_path); assert.match(first.canonical_path, /^00-inbox\/[0-9a-f-]{36}\.md$/);
  assert.ok(Date.parse(first.saved_at) > 0, 'save time returned');
  assert.equal(sql(`SELECT count(*) FROM knowledge_legacy_import WHERE saved_url_id=${q(first.saved_id)}`), '1');
  assert.equal(sql("SELECT count(*) FROM knowledge_job"), '0', 'no network, scoring or extraction job is fabricated');
  const source = access('source', { saved_id: first.saved_id });
  assert.equal(source.ok, true, 'Brain accepts it'); assert.equal(source.pins.body_hash, sha(saved.content));

  // URL identity is shared across channels (an IMA or clipper save of the same page is a duplicate).
  let before = counts();
  const sameUrl = importChannel(page('a2', { url: 'https://example.org/articles/a#frag', url_norm: 'https://example.org/articles/a' }), 'chrome_clipper');
  assert.deepEqual([sameUrl.status, sameUrl.reason, sameUrl.item_id], ['duplicate', 'url', first.item_id]);
  assert.equal(sameUrl.imported, true, 'the reused item carries a canonical body');
  assert.equal(sameUrl.canonical_path, item.canonical_path, 'duplicate reports the reused canonical path');
  assert.deepEqual(counts(), before);
  assert.equal(importChannel(page('a'), 'telegram', other).status, 'queued', 'identity is scoped by owner');

  // External ids dedupe within their channel.
  const ext = importChannel(page('ext', { external_id: 'msg_42' }), 'discord');
  assert.equal(ext.status, 'queued');
  const extReplay = importChannel(page('ext-other', { external_id: 'msg_42' }), 'discord');
  assert.deepEqual([extReplay.status, extReplay.reason, extReplay.item_id], ['duplicate', 'external_id', ext.item_id]);
  assert.equal(importChannel(page('ext-third', { external_id: 'msg_42' }), 'wechat').status, 'queued', 'external ids are per channel');
  assert.equal(extReplay.imported, true);
  // A legacy row with the external id but no canonical item is a duplicate, honestly not imported.
  sql(`INSERT INTO saved_urls(user_id,url,title,content,channel,external_id) VALUES(${q(user)},'https://example.org/legacy-ext','t','b','discord','legacy_1')`);
  const legacyExt = importChannel(page('legacy-ext', { external_id: 'legacy_1' }), 'discord');
  assert.deepEqual([legacyExt.status, legacyExt.reason, legacyExt.item_id, legacyExt.imported], ['duplicate', 'external_id', null, false]);
  sql("DELETE FROM saved_urls WHERE external_id='legacy_1'");

  // An upper-case scheme is a valid URL (the canonical form is lower case).
  assert.equal(importChannel(page('upper', { url: 'HTTPS://Example.org/articles/upper' })).status, 'queued');

  // Text notes: note_clip representation; identity is the exact body.
  const noteBody = 'Synthetic note body without a link.';
  const note = importChannel({ url: null, url_norm: null, title: null, body: noteBody }, 'mobile_clip');
  assert.equal(note.status, 'queued');
  assert.equal(sql(`SELECT url || '|' || source_type FROM saved_urls WHERE id=${q(note.saved_id)}`), `note://mobile_clip/${sha(noteBody)}|note_clip`);
  assert.equal(access('source', { saved_id: note.saved_id }).ok, true);
  before = counts();
  const sameNote = importChannel({ url: null, url_norm: null, title: 'x', body: noteBody }, 'telegram');
  assert.deepEqual([sameNote.status, sameNote.reason, sameNote.item_id], ['duplicate', 'body', note.item_id]);
  assert.deepEqual(counts(), before);

  // An old, never-imported row with this exact URL needs review; it is never adopted or overwritten.
  sql(`INSERT INTO saved_urls(user_id,url,title,content,channel) VALUES(${q(user)},'https://example.org/articles/old','old','old body','telegram')`);
  before = counts();
  assert.deepEqual(importChannel(page('old', { url: 'https://example.org/articles/old', url_norm: 'https://example.org/articles/old' })), { ok: false, code: 'LEGACY_IDENTITY_REVIEW_REQUIRED' });
  assert.deepEqual(counts(), before);
  // ...and so does an old row whose URL is only canonically equivalent (case, port, UTM, fragment).
  sql(`INSERT INTO saved_urls(user_id,url,title,content,channel) VALUES(${q(user)},'https://Example.org:443/articles/variant?utm_source=old&utm_medium=x#f','v','v body','telegram')`);
  before = counts();
  assert.deepEqual(importChannel(page('variant')), { ok: false, code: 'LEGACY_IDENTITY_REVIEW_REQUIRED' });
  // Including one whose bodyless legacy item was keyed by the older normalizer (no trailing slash).
  const slashRow = sql(`INSERT INTO saved_urls(user_id,url,title,content,channel) VALUES(${q(user)},'https://example.org/articles/slash/','s','','telegram') RETURNING id`).split('\n').at(-1);
  sql(`INSERT INTO content_item(canonical_id,user_id,url_norm,saved_url_id) VALUES(${q(randomUUID())},${q(user)},'https://example.org/articles/slash',${q(slashRow)})`);
  before = counts();
  assert.deepEqual(importChannel(page('slash', { url: 'https://example.org/articles/slash/?utm_source=z', url_norm: 'https://example.org/articles/slash/' })), { ok: false, code: 'LEGACY_IDENTITY_REVIEW_REQUIRED' });
  assert.deepEqual(counts(), before);
  // A different real query string is a different page, not a variant.
  sql(`INSERT INTO saved_urls(user_id,url,title,content,channel) VALUES(${q(user)},'https://example.org/articles/q?id=1','q','q body','telegram')`);
  assert.equal(importChannel(page('q2', { url: 'https://example.org/articles/q?id=2', url_norm: 'https://example.org/articles/q?id=2' })).status, 'queued');
  sql(`DELETE FROM content_item WHERE saved_url_id=${q(slashRow)}`);
  sql("DELETE FROM saved_urls WHERE url IN ('https://example.org/articles/slash/','https://example.org/articles/q?id=1') OR url LIKE 'https://Example.org:443/%'");
  before = counts();

  // Refusals roll back; removed items are never revived.
  const tooLarge = importChannel(page('big', { body: 'x'.repeat(2 * 1024 * 1024 + 1) }));
  assert.deepEqual(tooLarge, { ok: false, code: 'LEGACY_BODY_TOO_LARGE' });
  sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(first.item_id)}`);
  assert.deepEqual(importChannel(page('again', { url: 'https://example.org/articles/a', url_norm: 'https://example.org/articles/a' })), { ok: false, code: 'ITEM_REMOVED' });
  sql(`UPDATE content_item SET removed_at=null WHERE id=${q(first.item_id)}`);
  assert.deepEqual(counts(), before);

  // Closed input and channel allowlist (IMA keeps its own scoped connector import).
  for (const [bad, channel] of [
    [{ ...page('x'), folder: 'Secret' }, 'telegram'],
    [page('x', { body: '   ' }), 'telegram'],
    [page('x', { url: 'ftp://example.org/a', url_norm: 'ftp://example.org/a' }), 'telegram'],
    [page('x', { url_norm: null }), 'telegram'],
    [page('x', { external_id: '../etc' }), 'telegram'],
    [page('x', { title: 'x'.repeat(1025) }), 'telegram'],
    [page('x'), 'ima'],
    [page('x'), 'evil'],
  ]) fails(importSql(bad, channel), /INVALID_CHANNEL_IMPORT/);
  assert.deepEqual(counts(), before);

  // Concurrent deliveries create one identity.
  const racer = page('race');
  const raced = (await Promise.all([parallelSql(importSql(racer)), parallelSql(importSql(racer))])).map(line => JSON.parse(line.split('\n').at(-1)));
  assert.deepEqual(raced.map(r => r.status).sort(), ['duplicate', 'queued']);

  // Works under an active legacy write fence (exact permit).
  sql(`DELETE FROM saved_urls WHERE url='https://example.org/articles/old'`); // fence activation requires every row imported
  sql(`INSERT INTO knowledge_legacy_write_policies(user_id,activated_capture_epoch) SELECT ${q(user)},capture_epoch FROM knowledge_capture_account WHERE user_id=${q(user)}`);
  assert.equal(importChannel(page('fenced')).status, 'queued');

  sql(file(hardeningRollback));
  fails("SELECT public.knowledge_legacy_url_norm('https://example.org/')", /does not exist/);
  const restored = importChannel(page('after_hardening_rollback'));
  assert.equal(restored.status, 'queued'); assert.equal('imported' in restored, false, 'the 2026-10-06 13:00 function is restored');
  sql(file(rollback));
  fails(importSql(page('after_rollback')), /does not exist/);
  console.log('PASS: channel import gives legacy-channel saves the IMA/historical-import shape Brain accepts, dedupes by external id/URL/body, refuses old rows and removed items, validates input, serializes races, honours the fence.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
