import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';

// Disposable local PostgreSQL only (same harness as test-knowledge-channel-import-db). All articles are
// synthetic. Proves imported (capture-unverified) bodies materialize: eligibility, labelled rendering,
// the pending scan per device, the 90-day device grant, and a real Python write + fenced ACK.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_materialize_imported_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const fails = (statement, pattern) => {
  let failure; try { sql(statement); } catch (error) { failure = error; }
  assert.ok(failure, 'Expected SQL failure'); assert.match(String(failure.stderr || failure.message), pattern);
};
const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
const user = randomUUID();
const literal = value => value === null ? 'null' : typeof value === 'number' ? String(value)
  : typeof value === 'object' ? `${q(JSON.stringify(value))}::jsonb`
  : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? `${q(value)}::uuid` : q(value);
const rpcSql = (name, params) => `SET ROLE service_role; SELECT to_json(public.${name}(${Object.entries(params).map(([k, v]) => `${k} => ${literal(v)}`).join(',')}));`;
const rpc = (name, params) => JSON.parse(sql(rpcSql(name, params)));
const rpcFails = (name, params, pattern) => fails(rpcSql(name, params), pattern);
const importChannel = (article, channel = 'telegram') =>
  JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_channel_import(${q(user)}::uuid, ${q(channel)}, ${q(JSON.stringify(article))}::jsonb);`));
const page = id => ({ url: `https://example.org/articles/${id}`, url_norm: `https://example.org/articles/${id}`, title: `标题 ${id}`, body: `Synthetic 正文 ${id} 😀\n` });
const sorted = ids => [...ids].sort();

let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(user)});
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
    '20260921010000_knowledge_legacy_write_fence.sql', '20260923180000_brain_machine_analysis.sql',
    '20260924230000_materializer_device_grants.sql', '20261006130000_knowledge_channel_import.sql',
    '20261006140000_knowledge_channel_import_hardening.sql']) {
    sql(file('../../../supabase/migrations/' + name));
  }
  const a = importChannel(page('a')), b = importChannel(page('b'));
  const note = importChannel({ url: null, url_norm: null, title: null, body: '一条没有链接的笔记。' }, 'mobile_clip');
  const epoch = Number(sql(`SELECT capture_epoch FROM knowledge_capture_account WHERE user_id=${q(user)}`));
  const scope = { p_user: user, p_epoch: epoch };
  // Before: imported bodies are never eligible.
  assert.deepEqual(rpc('knowledge_materialization_list', { ...scope, p_after: null, p_limit: 25 }), []);
  rpcFails('knowledge_materialization_snapshot', { ...scope, p_item: a.item_id }, /MATERIALIZATION_UNAVAILABLE/);

  const migration = '../../../supabase/migrations/20261006150000_knowledge_materialization_imported.sql';
  const rollback = '../../../supabase/rollbacks/20261006150000_knowledge_materialization_imported.sql';
  sql(file(migration)); sql(file(migration));
  for (const role of ['anon', 'authenticated']) {
    for (const fn of ['knowledge_materialization_list_pending(uuid,bigint,uuid,uuid,integer)', 'knowledge_materialization_eligible(uuid,content_item,knowledge_content_revision)']) {
      assert.equal(sql(`SELECT has_function_privilege('${role}','public.${fn}','EXECUTE')`), 'f');
    }
  }
  assert.equal(sql(`SELECT has_function_privilege('service_role','public.knowledge_materialization_eligible(uuid,content_item,knowledge_content_revision)','EXECUTE')`), 'f');

  // Imported URL and note bodies are eligible; documents are deterministic and labelled.
  const all = sorted([a.item_id, b.item_id, note.item_id]);
  assert.deepEqual(rpc('knowledge_materialization_list', { ...scope, p_after: null, p_limit: 100 }), all);
  const doc = rpc('knowledge_materialization_snapshot', { ...scope, p_item: a.item_id });
  assert.deepEqual(rpc('knowledge_materialization_snapshot', { ...scope, p_item: a.item_id }), doc);
  assert.equal(doc.extraction_state, 'partial'); assert.equal(doc.revision_id, a.revision_id);
  assert.equal(doc.document_hash, sha(doc.markdown)); assert.equal(doc.canonical_path, a.canonical_path);
  assert.match(doc.markdown, /extractor_version: "capture-unverified-v1"/);
  assert.match(doc.markdown, /extraction_state: "partial"/);
  assert.match(doc.markdown, /\n> 正文来自导入或剪藏，尚未经 PA 核实；以 PA 为准。\n\nSynthetic 正文 a 😀\n$/);
  assert.ok(!doc.markdown.includes('正文尚不完整'), 'imports get their own label');
  assert.match(rpc('knowledge_materialization_snapshot', { ...scope, p_item: note.item_id }).markdown, /一条没有链接的笔记。$/);

  // A same-version queue row (other than this revision's own synced projection) keeps the item out.
  sql(`INSERT INTO articles_queue(user_id,title,content,folder,filename,status,canonical_item_id,canonical_revision_id,canonical_row_version,available_after)
    SELECT ${q(user)},'w','KEEP','00-inbox','w.md','waiting_for_body',id,current_revision_id,row_version,now() FROM content_item WHERE id=${q(b.item_id)}`);
  assert.deepEqual(rpc('knowledge_materialization_list', { ...scope, p_after: null, p_limit: 100 }), sorted([a.item_id, note.item_id]));
  rpcFails('knowledge_materialization_snapshot', { ...scope, p_item: b.item_id }, /MATERIALIZATION_UNAVAILABLE/);
  sql(`DELETE FROM articles_queue WHERE canonical_item_id=${q(b.item_id)}`); // disposable fixture
  // Removed items stay out.
  sql(`UPDATE content_item SET removed_at=now() WHERE id=${q(b.item_id)}`);
  assert.ok(!rpc('knowledge_materialization_list', { ...scope, p_after: null, p_limit: 100 }).includes(b.item_id));
  sql(`UPDATE content_item SET removed_at=null WHERE id=${q(b.item_id)}`);

  // Real Python writer on a temporary disk, then the fenced ACK; ACK replays stay valid afterwards.
  const device = randomUUID(), other = randomUUID();
  const writer = `import importlib.util,json,sys,tempfile,pathlib
spec=importlib.util.spec_from_file_location('m','apps/web/scripts/knowledge-materialize.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
s=json.load(sys.stdin)
with tempfile.TemporaryDirectory() as temp:
 root=str(pathlib.Path(temp).resolve())
 with m.vault_session(root,{'user_id':s['user_id'],'device_id':'test-device','project':'disposable-postgres'}) as fd:
  assert m.write_snapshot(fd,s,s['user_id'],s['capture_epoch'],s['item_id'])=='created'
  assert (pathlib.Path(root)/s['canonical_path']).read_bytes()==s['markdown'].encode('utf-8')
print('verified imported Markdown on temporary disk')`;
  assert.match(execFileSync('python3', ['-c', writer], { input: JSON.stringify(doc), encoding: 'utf8' }), /verified imported/);
  const ackArgs = { ...scope, p_device: device, p_item: a.item_id, p_snapshot_token: doc.snapshot_token, p_document_hash: doc.document_hash };
  const pending = (dev, after = null) => rpc('knowledge_materialization_list_pending', { ...scope, p_device: dev, p_after: after, p_limit: 100 });
  assert.deepEqual(pending(device), all);
  const ack = rpc('knowledge_materialization_ack', ackArgs);
  assert.equal(ack.status, 'verified_at_ack');
  assert.equal(rpc('knowledge_materialization_ack', ackArgs).queue_id, ack.queue_id, 'replayed ACK is idempotent');
  const projected = JSON.parse(sql(`SELECT row_to_json(x) FROM articles_queue x WHERE id=${q(ack.queue_id)}`));
  assert.equal(projected.status, 'synced'); assert.equal(projected.content, doc.markdown);
  assert.deepEqual(rpc('knowledge_materialization_snapshot', { ...scope, p_item: a.item_id }), doc, 'own synced projection keeps the item eligible');
  // The pending scan is per device and returns after any revision/version/path change.
  assert.deepEqual(pending(device), sorted([b.item_id, note.item_id]));
  assert.deepEqual(pending(other), all);
  assert.deepEqual(rpc('knowledge_materialization_list', { ...scope, p_after: null, p_limit: 100 }), all, 'full audit still lists acknowledged items');
  const version = Number(sql(`SELECT row_version FROM content_item WHERE id=${q(a.item_id)}`));
  sql(`UPDATE content_item SET row_version=row_version+1 WHERE id=${q(a.item_id)}`);
  assert.ok(pending(device).includes(a.item_id));
  sql(`UPDATE content_item SET row_version=${version} WHERE id=${q(a.item_id)}`);
  assert.ok(!pending(device).includes(a.item_id));
  rpcFails('knowledge_materialization_list_pending', { ...scope, p_device: null, p_after: null, p_limit: 10 }, /MATERIALIZATION_DEVICE_REQUIRED/);
  assert.deepEqual(pending(device, sorted([b.item_id, note.item_id])[0]), [sorted([b.item_id, note.item_id])[1]], 'keyset pagination');

  // 90-day device grants: enrollable, longer refused, list_pending bound to the granted device, limit 100.
  const grant = (hash, days) => (`INSERT INTO pa_materializer_private.device_grant(token_hash,user_id,device_id,capture_epoch,not_before,expires_at)
    SELECT ${q(hash)},${q(user)},${q(device)},${epoch},t,t+interval '${days} days' FROM (SELECT clock_timestamp()-interval '1 minute' t) x`);
  fails(grant('c'.repeat(64), 91), /device_grant_window_check/);
  sql(grant('b'.repeat(64), 90));
  const access = (operation, params) => rpc('knowledge_materialization_device_access', { p_token_hash: 'b'.repeat(64), p_operation: operation, p_params: params });
  const accessFails = (operation, params, pattern) => rpcFails('knowledge_materialization_device_access', { p_token_hash: 'b'.repeat(64), p_operation: operation, p_params: params }, pattern);
  assert.deepEqual(access('list_pending', { ...scope, p_device: device, p_after: null, p_limit: 100 }), sorted([b.item_id, note.item_id]));
  assert.deepEqual(access('list', { ...scope, p_after: null, p_limit: 100 }), all);
  accessFails('list_pending', { ...scope, p_device: other, p_after: null, p_limit: 100 }, /MATERIALIZATION_SCOPE_MISMATCH/);
  accessFails('list_pending', { ...scope, p_device: device, p_after: null, p_limit: 101 }, /MATERIALIZATION_INPUT_INVALID/);
  accessFails('list_pending', { ...scope, p_after: null, p_limit: 10 }, /MATERIALIZATION_INPUT_INVALID/);
  accessFails('list', { ...scope, p_after: null, p_limit: 101 }, /MATERIALIZATION_INPUT_INVALID/);
  const bDoc = access('snapshot', { ...scope, p_item: b.item_id });
  assert.equal(access('ack', { ...scope, p_device: device, p_item: b.item_id, p_snapshot_token: bDoc.snapshot_token, p_document_hash: bDoc.document_hash }).status, 'verified_at_ack');
  sql(`UPDATE pa_materializer_private.device_grant SET revoked_at=clock_timestamp()`);
  accessFails('list_pending', { ...scope, p_device: device, p_after: null, p_limit: 10 }, /MATERIALIZATION_GRANT_INACTIVE/);

  // ── canonical-markdown-v2 (2026-10-07): additive deterministic frontmatter, in-place v1 -> v2 ──
  const v2 = '../../../supabase/migrations/20261007120000_knowledge_canonical_markdown_v2.sql';
  const v2Rollback = '../../../supabase/rollbacks/20261007120000_knowledge_canonical_markdown_v2.sql';
  sql(file(v2)); sql(file(v2));
  assert.equal(sql(`SELECT has_function_privilege('service_role','public.knowledge_materialization_render(uuid,content_item,knowledge_content_revision,text)','EXECUTE')`), 'f');
  // Every frontmatter value is a JSON scalar or array (valid YAML, no retyping by YAML loaders).
  const frontmatter = markdown => Object.fromEntries(markdown.split('\n---\n')[0].split('\n').slice(1).map(line => {
    const at = line.indexOf(': '); return [line.slice(0, at), JSON.parse(line.slice(at + 2))];
  }));
  const keysV2 = ['materializer_version', 'type', 'title', 'canonical_id', 'content_item_id', 'revision_id', 'body_hash', 'canonical_path', 'source_ref',
    'source', 'source_url', 'channel', 'source_type', 'saved_url_id', 'saved', 'saved_at', 'created', 'tags', 'extraction_state', 'extractor_version', 'corpus_state'];
  const a2 = rpc('knowledge_materialization_snapshot', { ...scope, p_item: a.item_id });
  assert.equal(a2.version, 'canonical-markdown-v2');
  assert.deepEqual(rpc('knowledge_materialization_snapshot', { ...scope, p_item: a.item_id }), a2, 'deterministic');
  assert.equal(a2.replaces_document_hash, doc.document_hash, 'v1 of the same revision');
  const fa = frontmatter(a2.markdown);
  assert.deepEqual(Object.keys(fa), keysV2);
  const firstSeen = JSON.parse(sql(`SELECT json_build_object('created',to_char(first_seen_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD'),
    'saved_at',to_char(date_trunc('milliseconds',first_seen_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM content_item WHERE id=${q(a.item_id)}`));
  assert.deepEqual({ type: fa.type, source_url: fa.source_url, channel: fa.channel, source_type: fa.source_type, saved_url_id: fa.saved_url_id,
    tags: fa.tags, created: fa.created, saved_at: fa.saved_at, source_ref: fa.source_ref, materializer_version: fa.materializer_version },
  { type: 'knowledge-item', source_url: 'https://example.org/articles/a', channel: 'telegram', source_type: 'webpage', saved_url_id: a.saved_id,
    tags: ['source/telegram'], created: firstSeen.created, saved_at: firstSeen.saved_at, source_ref: `${a.canonical_id}@${a.revision_id}`, materializer_version: 'canonical-markdown-v2' });
  assert.match(fa.saved_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  // v1 keys keep their meaning and value.
  const fv1 = frontmatter(doc.markdown);
  for (const key of Object.keys(fv1).filter(k => k !== 'materializer_version')) assert.deepEqual(fa[key], fv1[key], key);
  assert.ok(a2.markdown.endsWith(doc.markdown.split('\n---\n').slice(1).join('\n---\n')), 'body and banner unchanged');
  const fn = frontmatter(rpc('knowledge_materialization_snapshot', { ...scope, p_item: note.item_id }).markdown);
  assert.equal(fn.type, 'note-clip'); assert.equal('source_url' in fn, false); assert.equal(fn.source, null); assert.deepEqual(fn.tags, ['source/mobile_clip']);

  // Real database v1 then v2 documents through the real Python writer: v1 is migrated in place with a backup.
  const migrate = `import importlib.util,json,sys,tempfile,pathlib,hashlib
spec=importlib.util.spec_from_file_location('m','apps/web/scripts/knowledge-materialize.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
v1,v2=json.load(sys.stdin)
with tempfile.TemporaryDirectory() as temp:
 root=str(pathlib.Path(temp).resolve())
 with m.vault_session(root,{'user_id':v1['user_id'],'device_id':'test-device','project':'disposable-postgres'}) as fd:
  assert m.write_snapshot(fd,v1,v1['user_id'],v1['capture_epoch'],v1['item_id'])=='created'
  assert m.write_snapshot(fd,v2,v2['user_id'],v2['capture_epoch'],v2['item_id'])=='replaced'
  assert (pathlib.Path(root)/v2['canonical_path']).read_bytes()==v2['markdown'].encode('utf-8')
  backup=pathlib.Path(root)/'.pa-materializer-replaced'/v1['item_id']/(v1['document_hash']+'.md')
  assert backup.read_bytes()==v1['markdown'].encode('utf-8')
print('migrated v1 to v2 on temporary disk')`;
  assert.match(execFileSync('python3', ['-c', migrate], { input: JSON.stringify([doc, a2]), encoding: 'utf8' }), /migrated v1 to v2/);

  // v1-acknowledged items return to this device's pending scan once, then leave after the v2 ACK.
  assert.ok(pending(device).includes(a.item_id) && pending(device).includes(b.item_id));
  const aAck = rpc('knowledge_materialization_ack', { ...scope, p_device: device, p_item: a.item_id, p_snapshot_token: a2.snapshot_token, p_document_hash: a2.document_hash });
  assert.equal(aAck.queue_id, ack.queue_id, 'same projection row, upgraded in place');
  assert.equal(sql(`SELECT encode(sha256(convert_to(content,'UTF8')),'hex') FROM articles_queue WHERE id=${q(ack.queue_id)}`), a2.document_hash);
  assert.equal(sql(`SELECT materializer_version FROM knowledge_materialization_receipt WHERE device_id=${q(device)} AND item_id=${q(a.item_id)}`), 'canonical-markdown-v2');
  assert.ok(!pending(device).includes(a.item_id));
  assert.equal(rpc('knowledge_materialization_ack', { ...scope, p_device: device, p_item: a.item_id, p_snapshot_token: a2.snapshot_token, p_document_hash: a2.document_hash }).queue_id, ack.queue_id);
  // Only the exact v1 rendering may be upgraded: a forged prefix or foreign bytes still conflict.
  const b2 = rpc('knowledge_materialization_snapshot', { ...scope, p_item: b.item_id });
  assert.equal(b2.replaces_document_hash, bDoc.document_hash);
  const bQueue = sql(`SELECT id FROM articles_queue WHERE canonical_item_id=${q(b.item_id)} AND status='synced'`);
  const bAck = { ...scope, p_device: device, p_item: b.item_id, p_snapshot_token: b2.snapshot_token, p_document_hash: b2.document_hash };
  sql(`UPDATE articles_queue SET content=content||'tampered' WHERE id=${q(bQueue)}`);
  rpcFails('knowledge_materialization_ack', bAck, /MATERIALIZATION_QUEUE_CONFLICT/);
  sql(`UPDATE articles_queue SET content=${q(bDoc.markdown)} WHERE id=${q(bQueue)}`);
  // Under an active legacy write fence the exact permit still upgrades; an unpermitted writer is refused.
  sql(`INSERT INTO knowledge_legacy_write_policies(user_id,activated_capture_epoch) SELECT ${q(user)},capture_epoch FROM knowledge_capture_account WHERE user_id=${q(user)}`);
  fails(`UPDATE articles_queue SET content='legacy writer' WHERE id=${q(bQueue)}`, /KNOWLEDGE_CANONICAL_WRITE_REQUIRED/);
  const before = JSON.parse(sql(`SELECT to_jsonb(x) FROM articles_queue x WHERE id=${q(bQueue)}`));
  assert.equal(rpc('knowledge_materialization_ack', bAck).queue_id, bQueue);
  const after = JSON.parse(sql(`SELECT to_jsonb(x) FROM articles_queue x WHERE id=${q(bQueue)}`));
  assert.equal(sha(after.content), b2.document_hash);
  assert.deepEqual({ ...after, content: null, synced_at: null }, { ...before, content: null, synced_at: null }, 'only content and synced_at change');
  sql(file(v2Rollback));
  fails(rpcSql('knowledge_materialization_render', {}), /does not exist/);
  assert.equal(rpc('knowledge_materialization_snapshot', { ...scope, p_item: note.item_id }).version, 'canonical-markdown-v1');

  // Rollback restores the original rules (needs no grant longer than 24 hours).
  fails(file(rollback), /device_grant_check/);
  sql('DELETE FROM pa_materializer_private.device_grant');
  sql(file(rollback));
  fails(rpcSql('knowledge_materialization_list_pending', { ...scope, p_device: device, p_after: null, p_limit: 10 }), /does not exist/);
  assert.deepEqual(rpc('knowledge_materialization_list', { ...scope, p_after: null, p_limit: 25 }), []);
  fails(grant('d'.repeat(64), 2), /device_grant_check/);
  console.log('PASS: imported bodies materialize (labelled, deterministic), same-version queue rows and removed items stay out, per-device pending scan, 90-day revocable grants, real Python write + fenced ACK, rollback.');
} finally { if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`); }
