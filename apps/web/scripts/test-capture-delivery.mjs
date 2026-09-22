import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freezeDelivery, deliverCaptureBatch } from './capture-delivery.mjs';
import { runDeliveryCli } from './capture-delivery-cli.mjs';

const principal = randomUUID(), endpoint = 'https://pa.example/api/knowledge-save';
const entry = () => ({ source_id: randomUUID(), request: { type: 'url', content: 'https://publisher.example/' + randomUUID(), channel: 'ima', capture: {
  contract_version: 2, client_event_uuid: randomUUID(), capture_epoch: 1, captured_at: '2026-09-21T00:00:00Z', intent: 'import', processing_mode: 'async',
  supplied_body: { text: 'PRIVATE_BODY', format: 'markdown', coverage: 'unknown' },
} } });
const manifest = (count = 2) => freezeDelivery({ endpoint, principal, capture_epoch: 1, entries: Array.from({ length: count }, entry) });
const ack = (event) => ({ ok: true, status: 'queued', capture: { client_event_uuid: event, durable: true, receipt_id: randomUUID(), first_manual_collection: false },
  canonical: { content_item_id: randomUUID(), canonical_id: randomUUID(), id: randomUUID() },
  materialization: { pending_queue_id: randomUUID() }, processing: { scoring: 'not_requested' }, title: 'PRIVATE_TITLE' });
const response = (body, status = 200, user = principal) => Response.json(body, { status, headers: { 'X-PA-Principal': user } });
const metadata = (epoch = 1) => response({ protocol: 'capture-v2', contract_version: 2, capture_epoch: epoch,
  max_capture_bytes: 2 * 1024 * 1024, expected_principal_required: true, accepted_intents: ['import'] });
const options = m => ({ manifest: m, endpoint, principal, token: 'private-token', checkpoint: async () => {} });

test('freeze requires explicit import identity, rejects extras and preserves bytes', () => {
  const m = manifest(1);
  assert.equal(m.entries[0].request.capture.supplied_body.text, 'PRIVATE_BODY');
  assert.throws(() => freezeDelivery({ ...m, entries: [{ ...entry(), request: { ...entry().request, external: { id: 'silently-lost' } } }] }), /INVALID_DELIVERY/);
  const manual = entry(); manual.request.capture.intent = 'manual';
  assert.throws(() => freezeDelivery({ ...m, entries: [manual] }), /INVALID_DELIVERY/);
});

test('durable acknowledgement is checkpointed before the next POST; summary never claims score or sync', async () => {
  const m = manifest(), order = [];
  const result = await deliverCaptureBatch({ ...options(m), fetchImpl: async (_url, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['X-PA-Expected-Principal'], principal);
    if (init.method === 'GET') return metadata();
    order.push('post'); return response(ack(JSON.parse(init.body).capture.client_event_uuid));
  }, checkpoint: async state => { order.push('checkpoint'); assert.equal(state.manifest_digest, m.digest); } });
  assert.deepEqual(order, ['post', 'checkpoint', 'post', 'checkpoint']);
  assert.equal(result.accepted, 2);
  assert.equal(result.remaining, 0);
  for (const privateText of ['PRIVATE_BODY', 'PRIVATE_TITLE', 'private-token']) assert.equal(JSON.stringify(result).includes(privateText), false);
  assert.equal(result.scope, 'capture_receipts_only');
});

test('lost reply stops the batch and retries the identical frozen event after restart', async () => {
  const m = manifest(), requests = [], receipt = ack(m.entries[0].request.capture.client_event_uuid); let dropped = false, checkpoint;
  const fetchImpl = async (_url, init) => {
    if (init.method === 'GET') return metadata();
    requests.push(init.body);
    if (!dropped) { dropped = true; throw Error('secret provider body'); }
    return response(JSON.parse(init.body).capture.client_event_uuid === m.entries[0].request.capture.client_event_uuid ? receipt : ack(JSON.parse(init.body).capture.client_event_uuid));
  };
  const first = await deliverCaptureBatch({ ...options(m), fetchImpl });
  assert.equal(first.stop_code, 'DELIVERY_UNCERTAIN');
  assert.equal(first.remaining, 2);
  const second = await deliverCaptureBatch({ ...options(m), fetchImpl, maxItems: 1, checkpoint: async s => { checkpoint = s; } });
  assert.equal(requests[0], requests[1]);
  assert.equal(second.accepted, 1);
  const third = await deliverCaptureBatch({ ...options(m), state: checkpoint, fetchImpl, maxItems: 1 });
  assert.equal(third.remaining, 0);
  assert.equal(JSON.parse(requests[2]).capture.client_event_uuid, m.entries[1].request.capture.client_event_uuid);
});

test('epoch and account changes stop before POST without rebasing', async () => {
  for (const meta of [metadata(2), response({ protocol: 'capture-v2' }, 200, randomUUID())]) {
    let posts = 0;
    const result = await deliverCaptureBatch({ ...options(manifest()), fetchImpl: async (_url, init) => { if (init.method === 'POST') posts++; return meta; } });
    assert.equal(posts, 0); assert.equal(result.remaining, 2); assert.ok(result.stop_code);
  }
});

test('unavailable metadata is not misreported as an account mismatch', async () => {
  const result = await deliverCaptureBatch({ ...options(manifest()), fetchImpl: async () =>
    Response.json({ ok: false, status: 503, code: 'CAPTURE_UNAVAILABLE' }, { status: 503 }) });
  assert.equal(result.stop_code, 'METADATA_UNAVAILABLE');
});

test('a durable duplicate acknowledgement is accepted without claiming a new article', async () => {
  const result = await deliverCaptureBatch({ ...options(manifest(1)), fetchImpl: async (_url, init) =>
    init.method === 'GET' ? metadata() : response({ ...ack(JSON.parse(init.body).capture.client_event_uuid), status: 'duplicate' }) });
  assert.equal(result.accepted, 1);
  assert.equal(Object.values(result.state.receipts)[0].status, 'duplicate');
});

test('pending short-link identity remains an accepted capture, not a completed extraction', async () => {
  const m = manifest(1), answer = ack(m.entries[0].request.capture.client_event_uuid); answer.capture.first_manual_collection = null; answer.processing.identity_state = 'pending_resolution';
  const result = await deliverCaptureBatch({ ...options(m), fetchImpl: async (_url, init) => init.method === 'GET' ? metadata() : response(answer) });
  assert.equal(result.accepted, 1); assert.equal(result.scope, 'capture_receipts_only');
});

test('malformed or cross-principal ACK never advances progress', async () => {
  for (const [answer, code] of [[response({ status: 'saved' }), 'RECEIPT_UNRECOGNIZED'],
    [response(ack(), 200, randomUUID()), 'RECEIPT_PRINCIPAL_MISMATCH'],
    [response({ ok: false, code: 'CAPTURE_UNAVAILABLE' }, 503), 'DELIVERY_UNCERTAIN']]) {
    let checkpoints = 0;
    const result = await deliverCaptureBatch({ ...options(manifest()), fetchImpl: async (_url, init) => init.method === 'GET' ? metadata() : answer,
      checkpoint: async () => { checkpoints++; } });
    assert.equal(checkpoints, 0); assert.equal(result.remaining, 2); assert.equal(result.stop_code, code);
  }
});

test('checkpoint failure stops immediately, allowing same receipt replay', async () => {
  let posts = 0;
  await assert.rejects(deliverCaptureBatch({ ...options(manifest()), fetchImpl: async (_url, init) => {
    if (init.method === 'GET') return metadata(); posts++; return response(ack(JSON.parse(init.body).capture.client_event_uuid));
  }, checkpoint: async () => { throw Error('PRIVATE_PATH'); } }), /CHECKPOINT_FAILED/);
  assert.equal(posts, 1);
});

test('a receipt recycled for a different event is not counted twice', async () => {
  const receipt = ack();
  const result = await deliverCaptureBatch({ ...options(manifest()), fetchImpl: async (_url, init) => init.method === 'GET' ? metadata() : response({ ...receipt, capture: { ...receipt.capture, client_event_uuid: JSON.parse(init.body).capture.client_event_uuid } }) });
  assert.equal(result.accepted, 1); assert.equal(result.remaining, 1); assert.equal(result.stop_code, 'RECEIPT_REUSED');
});

test('disabled admission and oversized responses stop without advancing a receipt', async () => {
  let posts = 0;
  const disabled = await deliverCaptureBatch({ ...options(manifest()), fetchImpl: async (_url, init) => {
    if (init.method === 'POST') posts++;
    return response({ ok: false, status: 503, code: 'CAPTURE_DISABLED' }, 503);
  } });
  assert.equal(disabled.stop_code, 'CAPTURE_DISABLED'); assert.equal(posts, 0);
  const large = await deliverCaptureBatch({ ...options(manifest()), fetchImpl: async (_url, init) =>
    init.method === 'GET' ? metadata() : response({ ...ack(), title: 'x'.repeat(65536) }) });
  assert.equal(large.stop_code, 'DELIVERY_UNCERTAIN'); assert.equal(large.accepted, 0);
});

test('an explicit server conflict is preserved and never changes the frozen operation', async () => {
  const m = manifest(), before = JSON.stringify(m);
  const result = await deliverCaptureBatch({ ...options(m), fetchImpl: async (_url, init) => init.method === 'GET' ? metadata()
    : response({ ok: false, status: 409, code: 'IDEMPOTENCY_CONFLICT', error: 'PRIVATE_SERVER_TEXT' }, 409) });
  assert.equal(result.stop_code, 'IDEMPOTENCY_CONFLICT'); assert.equal(JSON.stringify(m), before);
  assert.equal(JSON.stringify(result).includes('PRIVATE_SERVER_TEXT'), false);
});

test('modifying the caller manifest while metadata is in flight cannot change the POST', async () => {
  const m = manifest(1), expected = JSON.stringify(m.entries[0].request);
  const result = await deliverCaptureBatch({ ...options(m), fetchImpl: async (_url, init) => {
    if (init.method === 'GET') { m.entries[0].request.capture.supplied_body.text = 'tampered'; return metadata(); }
    assert.equal(init.body, expected); return response(ack(JSON.parse(init.body).capture.client_event_uuid));
  } });
  assert.equal(result.accepted, 1);
});

test('wrong binding, tampered manifests and cross-batch state perform no network', async () => {
  const m = manifest(); let calls = 0; const fetchImpl = async () => { calls++; };
  for (const patch of [{ principal: randomUUID() }, { state: { manifest_digest: 'other', receipts: {} } },
    { state: { manifest_digest: m.digest, receipts: { [randomUUID()]: {} } } },
    { state: { manifest_digest: m.digest, receipts: { [m.entries[0].request.capture.client_event_uuid]: {} } } },
    { manifest: { ...m, entries: [entry()] } }, { endpoint: 'http://pa.example/api/knowledge-save' }]) {
    await assert.rejects(deliverCaptureBatch({ ...options(m), ...patch, fetchImpl }), /INVALID_DELIVERY/);
  }
  assert.equal(calls, 0);
});

test('concurrent stale checkpoints recover through same-event replay', async () => {
  const m = manifest(), committed = new Map(); let disk;
  const fetchImpl = async (_url, init) => {
    if (init.method === 'GET') return metadata();
    const event = JSON.parse(init.body).capture.client_event_uuid;
    if (!committed.has(event)) committed.set(event, ack(event));
    return response(committed.get(event));
  };
  let release, reached;
  const parked = new Promise(resolve => { reached = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const slow = deliverCaptureBatch({ ...options(m), fetchImpl, maxItems: 1,
    checkpoint: async state => { reached(); await wait; disk = state; } });
  await parked;
  await deliverCaptureBatch({ ...options(m), fetchImpl, checkpoint: async state => { disk = state; } });
  assert.equal(Object.keys(disk.receipts).length, 2);
  release(); await slow;
  assert.equal(Object.keys(disk.receipts).length, 1);
  const recovered = await deliverCaptureBatch({ ...options(m), fetchImpl, state: disk, checkpoint: async state => { disk = state; } });
  assert.equal(recovered.accepted, 2); assert.equal(committed.size, 2);
});

test('CLI persists receipts and resumes from disk without re-sending accepted events', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'capture-delivery-'));
  try {
    // realpath is explicit because macOS /var is a symlink; storage policy rejects it.
    const { realpath } = await import('node:fs/promises');
    const root = await realpath(directory), input = join(root, 'input.json'), output = join(root, 'manifest.json');
    const m = manifest(6);
    await writeFile(input, JSON.stringify(m), { mode: 0o600 });
    const prepared = await runDeliveryCli(['prepare', input, output], {});
    assert.equal(prepared.entries, 6);
    await assert.rejects(runDeliveryCli(['prepare', input, output], {}), { code: 'EEXIST' });
    let posts = 0;
    const fetchImpl = async (_url, init) => { if (init.method === 'GET') return metadata(); posts++; return response(ack(JSON.parse(init.body).capture.client_event_uuid)); };
    await assert.rejects(runDeliveryCli(['apply', output, root], {}, fetchImpl), /CAPTURE_DELIVERY_DISABLED/);
    assert.equal(posts, 0);
    const env = { KNOWLEDGE_CAPTURE_DELIVERY: 'apply', KNOWLEDGE_DELIVERY_ENDPOINT: endpoint, KNOWLEDGE_DELIVERY_PRINCIPAL: principal, INTEGRATION_TOKEN: 'private-token' };
    await writeFile(join(root, '.capture-orphan.tmp'), 'retained crash evidence', { mode: 0o600 });
    const first = await runDeliveryCli(['apply', output, root], env, fetchImpl);
    assert.equal(first.accepted, 5); assert.equal(first.remaining, 1);
    const next = await runDeliveryCli(['apply', output, root], env, fetchImpl);
    assert.equal(next.accepted, 6); assert.equal(next.remaining, 0); assert.equal(posts, 6);
    assert.deepEqual(await runDeliveryCli(['apply', output, root], env, () => { throw Error('already delivered'); }), next);
    const files = await readdir(root); assert.deepEqual(files.filter(file => file.endsWith('.tmp')), ['.capture-orphan.tmp']);
    const progress = await readFile(join(root, `capture-${m.digest}.json`), 'utf8');
    for (const secret of ['PRIVATE_BODY', 'PRIVATE_TITLE', 'private-token']) assert.equal(progress.includes(secret), false);
    await chmod(output, 0o644);
    await assert.rejects(runDeliveryCli(['apply', output, root], env, fetchImpl), /INVALID_PRIVATE_FILE/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('freeze rejects unsafe or noncanonical endpoint URLs directly', () => {
  const m = manifest(1);
  for (const endpoint of ['http://pa.example/api/knowledge-save', 'https://u:p@pa.example/api/knowledge-save',
    'https://pa.example/api/knowledge-save?a=1', 'https://pa.example/api/knowledge-save#f',
    'https://pa.example/api/other', 'https://pa.example/api/knowledge-save/']) {
    assert.throws(() => freezeDelivery({ ...m, endpoint }), /INVALID_DELIVERY/);
  }
});

test('unrecognized receipts and missing or mismatched event binding never checkpoint', async () => {
  const m = manifest(1), event = m.entries[0].request.capture.client_event_uuid;
  for (const [answer, code] of [[{ status: 'saved' }, 'RECEIPT_UNRECOGNIZED'],
    [ack(), 'RECEIPT_EVENT_MISMATCH'], [ack(randomUUID()), 'RECEIPT_EVENT_MISMATCH']]) {
    let writes = 0;
    const result = await deliverCaptureBatch({ ...options(m), checkpoint: async () => { writes++; },
      fetchImpl: async (_url, init) => init.method === 'GET' ? metadata() : response(answer) });
    assert.equal(result.stop_code, code); assert.equal(result.accepted, 0); assert.equal(writes, 0);
  }
  const good = await deliverCaptureBatch({ ...options(m), fetchImpl: async (_url, init) => init.method === 'GET' ? metadata() : response(ack(event)) });
  assert.equal(good.state.receipts[event].client_event_uuid, event);
  for (const value of [undefined, randomUUID()]) {
    const bad = structuredClone(good.state); bad.receipts[event].client_event_uuid = value;
    await assert.rejects(deliverCaptureBatch({ ...options(m), state: bad, fetchImpl: () => { throw Error('must not request'); } }), /INVALID_DELIVERY/);
  }
});

test('real redirects are refused for metadata and POST without forwarding credentials or content', async () => {
  let targetHits = 0, originPosts = 0, phase;
  const target = createServer((_req, res) => { targetHits++; res.end('unexpected'); });
  const origin = createServer((req, res) => {
    if (req.method === 'POST') originPosts++;
    if (phase === 'metadata' || req.method === 'POST') {
      res.writeHead(302, { Location: `http://127.0.0.1:${target.address().port}/leak` }); res.end();
    } else {
      res.setHeader('X-PA-Principal', principal); res.setHeader('Content-Type', 'application/json');
      metadata().text().then(body => res.end(body));
    }
  });
  target.listen(0, '127.0.0.1'); await once(target, 'listening');
  origin.listen(0, '127.0.0.1'); await once(origin, 'listening');
  try {
    for (phase of ['metadata', 'post']) {
      let checkpoints = 0;
      const result = await deliverCaptureBatch({ ...options(manifest(1)), checkpoint: async () => { checkpoints++; },
        fetchImpl: (_url, init) => fetch(`http://127.0.0.1:${origin.address().port}/api/knowledge-save`, init) });
      assert.equal(result.stop_code, phase === 'metadata' ? 'METADATA_UNAVAILABLE' : 'DELIVERY_UNCERTAIN');
      assert.equal(result.accepted, 0); assert.equal(checkpoints, 0); assert.equal(targetHits, 0);
      assert.equal(originPosts, phase === 'metadata' ? 0 : 1);
    }
  } finally {
    origin.closeAllConnections(); target.closeAllConnections();
    await Promise.all([new Promise(r => origin.close(r)), new Promise(r => target.close(r))]);
  }
});
