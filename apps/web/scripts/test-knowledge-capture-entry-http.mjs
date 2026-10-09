import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import { createCaptureEntryHandler } from '../app/api/lib/knowledge/capture-entry.js';
import { freezeDelivery, deliverCaptureBatch } from './capture-delivery.mjs';

// Same disposable PG17 fixture/migration pattern as test-knowledge-capture-db.
// No URLs, env files, providers, Supabase sessions or application credentials.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') ||
    (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_capture_http_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439',
  ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env,
  maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const users = [randomUUID(), randomUUID(), randomUUID()];
const policy = { NODE_ENV: 'test', KNOWLEDGE_CAPTURE_V2: 'allowlist', KNOWLEDGE_CAPTURE_ALLOWLIST: users.slice(0, 2).join(','),
  OWNER_USER_ID: users[0], INTEGRATION_TOKEN: 'synthetic-private-http', INBOX_TOKEN: 'synthetic-public-http' };
let databaseCalls = 0;
const adapter = {
  async rpc(name, { p_user, p_capture, p_origin_kind }) {
    assert.equal(name, 'knowledge_capture');
    // Run the actual service-role RPC; no JS replica of its transaction.
    return { data: JSON.parse(sql(`SET ROLE service_role; SELECT public.knowledge_capture(
      ${quote(p_user)}::uuid,${quote(JSON.stringify(p_capture))}::jsonb,${quote(p_origin_kind)});`)), error: null };
  },
  from(table) {
    assert.equal(table, 'knowledge_capture_account');
    return { select(columns) {
      assert.equal(columns, 'capture_epoch');
      return { eq(key, user) {
        assert.equal(key, 'user_id');
        return { async maybeSingle() {
          const value = sql(`SET ROLE service_role; SELECT json_build_object('capture_epoch',capture_epoch)
            FROM knowledge_capture_account WHERE user_id=${quote(user)}::uuid`);
          return { data: value ? JSON.parse(value) : null, error: null };
        } };
      } };
    } };
  },
};
// Explicit synthetic authentication seam. This harness proves handler + store +
// PostgreSQL integration, NOT real Supabase session or production acceptance.
const handler = createCaptureEntryHandler({ env: () => policy, database: () => { databaseCalls++; return adapter; },
  resolveIdentity: async (request, options) => {
    assert.equal(options.checkSession, true); assert.equal(options.inboxToken, null); assert.equal(options.cronSecret, null);
    // P0-c: the entry declares the native kinds it accepts (personal clipper/ima_connector/bot tokens,
    // the owner_integration principal); a personal clipper token resolves to ITS user.
    assert.deepEqual(options.principals, { api_token: ['clipper', 'ima_connector', 'bot'], service_principal: ['owner_integration'] });
    const auth = request.headers.get('Authorization');
    if (auth === 'Bearer synthetic-clipper-token-b') {
      return { userId: users[1], source: 'api_token', principal: { principal_type: 'api_token', kind: 'clipper', user_id: users[1], provenance: 'native' } };
    }
    const index = ['synthetic-session-a', 'synthetic-session-b', 'synthetic-session-denied'].findIndex(token => auth === `Bearer ${token}`);
    if (index >= 0) return { userId: users[index], source: 'session' };
    if (options.integrationToken && auth === `Bearer ${options.integrationToken}`) return { userId: users[0], source: 'integration_token' };
    return { userId: null, source: null };
  },
});
let origin;
const server = createServer(async (incoming, outgoing) => {
  try {
    assert.equal(incoming.url, '/api/knowledge-save');
    const request = new Request(`${origin}${incoming.url}`, { method: incoming.method, headers: incoming.headers,
      ...(['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Readable.toWeb(incoming), duplex: 'half' }) });
    const response = await handler(request);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500); outgoing.end('LOCAL_HARNESS_FAILURE');
  }
});
const input = () => ({ type: 'url', content: 'https://example.invalid/http-capture', channel: 'manual', capture: {
  contract_version: 2, client_event_uuid: randomUUID(), capture_epoch: 1, captured_at: '2026-09-13T01:00:00Z',
  capture_timezone: 'UTC', intent: 'manual', supplied_body: { format: 'text', text: '原文\n"unverified"', coverage: 'full_page' },
} });
const send = async (body, { token = 'synthetic-session-a', principal = users[0], method = 'POST', headers = {} } = {}) => {
  const res = await fetch(`${origin}/api/knowledge-save`, { method, signal: AbortSignal.timeout(10000), headers: {
    'Content-Type': 'application/json', 'X-PA-Capture-Protocol': 'capture-v2', 'X-PA-Expected-Principal': principal,
    Authorization: `Bearer ${token}`, Origin: origin, ...headers,
  }, ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  return { status: res.status, principal: res.headers.get('X-PA-Principal'), body: await res.json() };
};
const tables = ['knowledge_capture_account', 'content_item', 'knowledge_identity_alias', 'knowledge_content_revision',
  'knowledge_capture_receipt', 'knowledge_collection_event', 'knowledge_job', 'saved_urls', 'articles_queue'];
const snapshot = () => tables.map(table => sql(`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) FROM ${table} t`));
const noChange = async (action, status, code, noDatabase = false) => {
  const before = snapshot(), calls = databaseCalls;
  const result = await action();
  assert.equal(result.status, status); assert.equal(result.body.code, code);
  assert.deepEqual(snapshot(), before);
  if (noDatabase) assert.equal(databaseCalls, calls);
  return result;
};
let created = false;
try {
  assert.equal(Math.floor(Number(call('postgres', 'SHOW server_version_num')) / 10000), 17, 'Requires local PostgreSQL 17');
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  assert.equal(sql('SHOW server_encoding'), 'UTF8');
  // Keep this minimal legacy fixture aligned with test-knowledge-capture-db.mjs.
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES (${quote(users[0])}),(${quote(users[1])}),(${quote(users[2])});
    CREATE TABLE saved_urls(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),url text NOT NULL UNIQUE,user_id uuid NOT NULL,
      created_at timestamptz DEFAULT now(),obsidian_path text,title text,content text,source_type text,channel text,tags text[],
      corpus_state text DEFAULT 'pending',action_state text DEFAULT 'pending',review_priority integer DEFAULT 50);
    CREATE TABLE articles_queue(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),title text NOT NULL,content text NOT NULL,
      folder text NOT NULL,filename text NOT NULL,user_id uuid NOT NULL,source_url text,status text DEFAULT 'pending',
      tags text[],input_type text CHECK(input_type IN ('article','note_clip')),channel text,retry_count integer DEFAULT 0,
      CONSTRAINT articles_queue_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'synced'::text, 'failed'::text]))));`);
  sql(file('migrations/0020-knowledge-canonical-tables.sql'));
  for (const migration of ['20260913160000_knowledge_foundation.sql', '20260913161000_knowledge_reader_commands.sql',
    '20260913162000_knowledge_score_jobs.sql', '20260913163000_knowledge_activity.sql',
    '20260913163500_knowledge_revision_hash_guard.sql', '20260913164000_knowledge_read_policy.sql']) {
    sql(file('../../../supabase/migrations/' + migration));
  }
  sql(file('migrations/0018-saved-urls-user-unique.sql'));
  sql(file('../../../supabase/migrations/20260913164500_knowledge_queue_status.sql'));
  sql(file('../../../supabase/migrations/20260913165000_knowledge_capture.sql'));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;

  const beforeMetadata = snapshot();
  const metadata = await send(undefined, { method: 'GET' });
  assert.equal(metadata.status, 200); assert.equal(metadata.body.capture_epoch, 1); assert.equal(metadata.principal, users[0]);
  assert.deepEqual(snapshot(), beforeMetadata);
  policy.KNOWLEDGE_CAPTURE_V2 = 'off';
  await noChange(() => send(input()), 503, 'CAPTURE_DISABLED', true);
  policy.KNOWLEDGE_CAPTURE_V2 = 'allowlist';
  await noChange(() => send(input(), { token: 'synthetic-public-http' }), 401, 'UNAUTHORIZED', true);
  await noChange(() => send(input(), { token: 'synthetic-session-denied', principal: users[2] }), 403, 'CAPTURE_FORBIDDEN', true);
  await noChange(() => send(input(), { principal: users[1] }), 409, 'PRINCIPAL_MISMATCH', true);
  await noChange(() => send(input(), { headers: { Origin: 'http://evil.invalid' } }), 403, 'ORIGIN_REJECTED', true);
  await noChange(() => send('{"private":'), 400, 'INVALID_JSON', true);
  await noChange(() => send(input(), { headers: { 'X-PA-Capture-Protocol': 'capture-v3' } }), 400, 'UNSUPPORTED_CAPTURE_PROTOCOL', true);
  const adoption = input(); adoption.capture.intent = 'discovery_adoption';
  await noChange(() => send(adoption), 403, 'CAPTURE_INTENT_FORBIDDEN', true);

  const frozen = input();
  const first = await send(frozen);
  assert.equal(first.status, 200); assert.equal(first.body.status, 'queued'); assert.equal(first.principal, users[0]);
  assert.equal(first.body.capture.durable, true); assert.equal(first.body.capture.first_manual_collection, true);
  assert.equal(first.body.processing.extraction_state, 'partial'); assert.equal(first.body.processing.scoring, 'not_requested');
  assert.equal(first.body.materialization.queue_state, 'waiting_for_body');
  const afterFirst = snapshot();
  for (let retry = 0; retry < 2; retry++) assert.deepEqual(await send(frozen), first);
  assert.deepEqual(snapshot(), afterFirst);
  assert.equal(sql('SELECT count(*) FROM knowledge_capture_receipt'), '1');
  assert.equal(sql('SELECT count(*) FROM knowledge_collection_event'), '1');
  assert.equal(sql("SELECT count(*) FROM knowledge_job WHERE kind='score'"), '0');
  const revision = JSON.parse(sql(`SELECT row_to_json(r) FROM knowledge_content_revision r WHERE id=${quote(first.body.canonical.revision_id)}`));
  assert.equal(revision.extraction_state, 'partial'); assert.equal(revision.extractor_version, 'capture-unverified-v1');
  assert.equal(revision.source_metadata.claimed_coverage, 'full_page'); assert.equal(revision.body_text, frozen.capture.supplied_body.text);

  const changed = structuredClone(frozen); changed.capture.supplied_body.text += 'changed';
  const conflict = await noChange(() => send(changed), 409, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(conflict.body, { ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT', receipt_id: first.body.capture.receipt_id });
  const duplicate = await send(input());
  assert.equal(duplicate.body.status, 'duplicate'); assert.equal(duplicate.body.canonical.content_item_id, first.body.canonical.content_item_id);
  assert.equal(sql('SELECT count(*) FROM knowledge_collection_event'), '1');
  const second = await send(frozen, { token: 'synthetic-session-b', principal: users[1] });
  assert.equal(second.status, 200); assert.equal(second.principal, users[1]);
  assert.notEqual(second.body.capture.receipt_id, first.body.capture.receipt_id);
  assert.notEqual(second.body.canonical.content_item_id, first.body.canonical.content_item_id);
  assert.equal(sql('SELECT count(*) FROM knowledge_collection_event'), '2');

  // A personal clipper token (P0-c): the capture belongs to the token's user, as a manual collection,
  // and the expected-principal check binds the clipper to that user — never to the owner.
  await noChange(() => send(input(), { token: 'synthetic-clipper-token-b', principal: users[0] }), 409, 'PRINCIPAL_MISMATCH', true);
  const clipperInput = input(); clipperInput.content += '/personal-clipper';
  const clipped = await send(clipperInput, { token: 'synthetic-clipper-token-b', principal: users[1], headers: { Origin: 'https://clipper.invalid' } });
  assert.equal(clipped.status, 200); assert.equal(clipped.principal, users[1]); assert.equal(clipped.body.status, 'queued');
  assert.equal(sql(`SELECT origin_kind FROM knowledge_capture_receipt WHERE id=${quote(clipped.body.capture.receipt_id)}`), 'manual');
  assert.equal(sql(`SELECT user_id FROM content_item WHERE id=${quote(clipped.body.canonical.content_item_id)}`), users[1]);
  const clipperImport = structuredClone(clipperInput); clipperImport.content += '/import'; clipperImport.capture.intent = 'import';
  await noChange(() => send(clipperImport, { token: 'synthetic-clipper-token-b', principal: users[1] }), 403, 'CAPTURE_INTENT_FORBIDDEN', true);

  const integration = input(); integration.content += '/integration'; integration.capture.intent = 'discovery_adoption';
  integration.capture.origin_kind = 'manual'; integration.user_id = users[1];
  const imported = await send(integration, { token: 'synthetic-private-http' });
  assert.equal(imported.status, 200); assert.equal(imported.body.capture.first_manual_collection, false);
  assert.equal(sql(`SELECT origin_kind FROM knowledge_capture_receipt WHERE id=${quote(imported.body.capture.receipt_id)}`), 'legacy_unknown');

  // Actual HTTP/PG receipt recovery after the server commits but its response is lost.
  const deliveryInput = input(); deliveryInput.content += '/durable-delivery'; deliveryInput.capture.intent = 'import';
  const deliveryEndpoint = 'https://capture-harness.invalid/api/knowledge-save';
  const manifest = freezeDelivery({ endpoint: deliveryEndpoint, principal: users[0], capture_epoch: 1,
    entries: [{ source_id: 'synthetic-import-one', request: deliveryInput }] });
  let discardResponse = true, checkpoint;
  const deliveryOptions = { manifest, endpoint: deliveryEndpoint, principal: users[0], token: 'synthetic-private-http',
    checkpoint: async state => { checkpoint = state; }, fetchImpl: async (url, options) => {
      assert.equal(url, deliveryEndpoint);
      const result = await fetch(`${origin}/api/knowledge-save`, options);
      if (options.method === 'POST' && discardResponse) {
        discardResponse = false; await result.arrayBuffer(); throw Error('synthetic response lost after commit');
      }
      return result;
    } };
  const eventsBeforeImport = sql('SELECT count(*) FROM knowledge_collection_event');
  const lost = await deliverCaptureBatch(deliveryOptions);
  assert.equal(lost.stop_code, 'DELIVERY_UNCERTAIN'); assert.equal(lost.accepted, 0); assert.equal(checkpoint, undefined);
  const committedAfterLostReply = snapshot();
  const replayed = await deliverCaptureBatch(deliveryOptions);
  assert.equal(replayed.accepted, 1); assert.equal(replayed.remaining, 0);
  assert.deepEqual(snapshot(), committedAfterLostReply, 'replay must create no second revision/receipt/job/queue');
  assert.equal(sql('SELECT count(*) FROM knowledge_collection_event'), eventsBeforeImport, 'imports do not create manual heatmap activity');
  assert.equal((await deliverCaptureBatch({ ...deliveryOptions, state: checkpoint, fetchImpl: () => { throw Error('no network after local receipt'); } })).remaining, 0);

  const secondEvent = structuredClone(deliveryInput); secondEvent.capture.client_event_uuid = randomUUID();
  const repeatedUrl = freezeDelivery({ endpoint: deliveryEndpoint, principal: users[0], capture_epoch: 1,
    entries: [{ source_id: 'synthetic-import-two', request: secondEvent }] });
  const duplicateDelivery = await deliverCaptureBatch({ ...deliveryOptions, manifest: repeatedUrl });
  assert.equal(duplicateDelivery.accepted, 1);
  const duplicateReceipt = Object.values(duplicateDelivery.state.receipts)[0];
  const originalReceipt = Object.values(replayed.state.receipts)[0];
  assert.equal(originalReceipt.client_event_uuid, deliveryInput.capture.client_event_uuid);
  assert.equal(duplicateReceipt.status, 'duplicate');
  assert.equal(duplicateReceipt.item_id, originalReceipt.item_id);
  assert.notEqual(duplicateReceipt.receipt_id, originalReceipt.receipt_id);
  assert.equal(duplicateReceipt.client_event_uuid, secondEvent.capture.client_event_uuid);

  const shortLink = structuredClone(deliveryInput); shortLink.content = 'https://xhslink.com/delivery-fixture'; shortLink.capture.client_event_uuid = randomUUID();
  const shortManifest = freezeDelivery({ endpoint: deliveryEndpoint, principal: users[0], capture_epoch: 1,
    entries: [{ source_id: 'synthetic-short-link', request: shortLink }] });
  assert.equal((await deliverCaptureBatch({ ...deliveryOptions, manifest: shortManifest })).accepted, 1);
  assert.equal(sql('SELECT count(*) FROM knowledge_collection_event'), eventsBeforeImport);
  assert.equal(sql('SELECT count(*) FROM knowledge_collection_event'), '3'); // two sessions + the personal clipper token

  sql(`UPDATE knowledge_capture_account SET capture_epoch=2 WHERE user_id=${quote(users[0])}`);
  const stale = await noChange(() => send(frozen), 409, 'CAPTURE_EPOCH_CHANGED');
  assert.deepEqual(stale.body, { ok: false, status: 409, code: 'CAPTURE_EPOCH_CHANGED' });
  assert.equal((await send(undefined, { method: 'GET' })).body.capture_epoch, 2);
  assert.equal((await send(undefined, { method: 'GET', token: 'synthetic-session-b', principal: users[1] })).body.capture_epoch, 1);

  // Real transactional failure must surface as bounded 503 and roll back all rows.
  sql(`CREATE FUNCTION fail_http_projection() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic private failure'; END $$;
    CREATE TRIGGER fail_http_projection BEFORE INSERT ON articles_queue FOR EACH ROW EXECUTE FUNCTION fail_http_projection()`);
  const broken = input(); broken.content += '/failure'; broken.capture.capture_epoch = 2;
  const failed = await noChange(() => send(broken), 503, 'CAPTURE_UNAVAILABLE');
  assert.deepEqual(failed.body, { ok: false, status: 503, code: 'CAPTURE_UNAVAILABLE' });
  console.log(JSON.stringify({ passed: true, target: 'disposable PG17 127.0.0.1:55439; HTTP loopback ephemeral port',
    authentication: 'explicitly synthetic; no real Supabase session/production acceptance', checks: [
      'metadata default/current epoch without writes', 'denials without database access or side effects',
      'actual HTTP + capture handler + persistCapture + service-role knowledge_capture RPC',
      'frozen retry one receipt/event', 'changed content conflict unchanged', 'stale epoch before replay',
      'separate identities', 'duplicate semantics', 'full_page stays unverified; no score',
      'private integration cannot self-attest adoption', 'database failure rollback and bounded 503',
      'durable delivery recovery after committed response loss without duplicate rows or manual heatmap activity',
    ] }));
} finally {
  if (server.listening) {
    const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections(); await closed;
  }
  if (created) call('postgres', `DROP DATABASE ${database} WITH (FORCE)`);
}
