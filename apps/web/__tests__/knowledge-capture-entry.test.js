import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../app/api/lib/runtime/composition.js', () => ({ createKnowledgeService: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: vi.fn() }));
import { createKnowledgeService } from '../app/api/lib/runtime/composition.js';
import { getServerSupabase } from '../lib/supabase/server.js';
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';
import * as route from '../app/api/knowledge-save/route.js';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const body = () => ({ type: 'url', content: 'https://example.com/capture', channel: 'manual', capture: {
  contract_version: 2, client_event_uuid: randomUUID(), capture_epoch: 1,
  captured_at: '2026-09-13T01:00:00Z', intent: 'manual',
  supplied_body: { format: 'text', text: 'Unverified original', coverage: 'full_page' },
} });
const request = (value = body(), headers = {}, method = 'POST') => new Request('https://pa.example/api/knowledge-save', {
  method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-private', ...headers },
  ...(method === 'POST' ? { body: JSON.stringify(value) } : {}),
});
const save = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  for (const [key, value] of Object.entries({ NODE_ENV: 'test', OWNER_USER_ID: owner,
    INTEGRATION_TOKEN: 'synthetic-private', INBOX_TOKEN: 'synthetic-public', NEXT_PUBLIC_INBOX_TOKEN: 'synthetic-public',
    KNOWLEDGE_CAPTURE_V2: '', KNOWLEDGE_CAPTURE_ALLOWLIST: '', MULTI_TENANT_READS: '' })) vi.stubEnv(key, value);
  createKnowledgeService.mockReturnValue({ save });
  save.mockResolvedValue({ result: { ok: true, status: 'saved' } });
  getServerSupabase.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: null } }) } });
});
afterEach(() => vi.unstubAllEnvs());

describe('knowledge-save protocol dispatch', () => {
  it.each(['saved', 'queued', 'duplicate'])('retains ordinary public-token legacy service %s', async status => {
    save.mockResolvedValue({ result: { ok: true, status } });
    const response = await route.POST(request({ type: 'text', content: 'legacy' }, { Authorization: 'Bearer synthetic-public' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, status });
    expect(save).toHaveBeenCalledOnce();
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('rejects a capture contract without protocol instead of stripping it into legacy save', async () => {
    const response = await route.POST(request(body()));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'CAPTURE_PROTOCOL_REQUIRED' });
    expect(save).not.toHaveBeenCalled();
  });
});

import { createCaptureEntryHandler } from '../app/api/lib/knowledge/capture-entry.js';
import { knowledgeCaptureEnabled } from '../app/api/lib/knowledge/capture-rollout.js';
import { MAX_CAPTURE_BYTES, parseCapture } from '../app/api/lib/knowledge/capture-contract.js';
const v2headers = { 'X-PA-Capture-Protocol': 'capture-v2', 'X-PA-Expected-Principal': owner };
const receipt = () => ({ ok: true, status: 'queued', capture: { receipt_id: randomUUID(), durable: true },
  canonical: { content_item_id: randomUUID(), canonical_id: randomUUID(), id: randomUUID() },
  processing: { extraction_state: 'partial', scoring: 'not_requested' },
  materialization: { pending_queue_id: randomUUID(), sync_status: 'pending_sync', queue_state: 'waiting_for_body' } });
function client(data = receipt()) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  return { rpc: vi.fn().mockResolvedValue({ data, error: null }), from: vi.fn(() => ({ select })), eq, select, maybeSingle };
}
function session(id = owner) {
  getServerSupabase.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: id ? { id } : null } }) } });
}
const expectError = async (res, status, code) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('cache-control')).toBe('private, no-store');
  expect(await res.json()).toEqual({ ok: false, status, code });
};

describe('v2 boundary using real authorization resolver with synthetic auth/DB clients', () => {
  let db;
  beforeEach(() => {
    vi.stubEnv('KNOWLEDGE_CAPTURE_V2', 'owner');
    db = client(); getServiceSupabase.mockReturnValue(db);
  });
  it('dispatches the complete capture before SDK normalization, with one RPC and no legacy save', async () => {
    const input = body(); input.channel = 'device-future'; input.user_id = other;
    const res = await route.POST(request(input, v2headers));
    expect(res.status).toBe(200);
    expect(res.headers.get('X-PA-Principal')).toBe(owner);
    const stored = (await db.rpc.mock.results[0].value).data;
    expect(await res.json()).toEqual({ ...stored, capture: { ...stored.capture, client_event_uuid: input.capture.client_event_uuid.toLowerCase() } });
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('knowledge_capture', {
      p_user: owner, p_capture: parseCapture(input), p_origin_kind: 'legacy_unknown',
    });
    expect(save).not.toHaveBeenCalled();
  });
  it.each(['', 'capture-v1', 'capture-v3', 'capture-v2, capture-v3'])('refuses supplied unsupported protocol %j before auth/DB/legacy', async protocol => {
    await expectError(await route.POST(request(body(), { ...v2headers, 'X-PA-Capture-Protocol': protocol })), 400, 'UNSUPPORTED_CAPTURE_PROTOCOL');
    expect(getServerSupabase).not.toHaveBeenCalled(); expect(getServiceSupabase).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  });
  it.each([null, {}, { contract_version: 9 }])('does not silently strip supplied capture %j without header', async capture => {
    await expectError(await route.POST(request({ type: 'text', content: 'legacy', capture })), 400, 'CAPTURE_PROTOCOL_REQUIRED');
    expect(save).not.toHaveBeenCalled();
  });
  it.each(['', 'off', 'invalid'])('disabled policy %j never resolves identity or DB', async mode => {
    vi.stubEnv('KNOWLEDGE_CAPTURE_V2', mode);
    for (const method of ['GET', 'POST']) await expectError(await route[method](request(body(), v2headers, method)), 503, 'CAPTURE_DISABLED');
    expect(getServiceSupabase).not.toHaveBeenCalled(); expect(getServerSupabase).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  });
  it('rejects blanket on in production before any DB access', async () => {
    vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('KNOWLEDGE_CAPTURE_V2', 'on');
    await expectError(await route.POST(request(body(), v2headers)), 503, 'CAPTURE_DISABLED');
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it.each(['synthetic-public', 'wrong', ''])('rejects unauthenticated public/unknown bearer %j without owner fallback', async token => {
    await expectError(await route.POST(request(body(), { ...v2headers, Authorization: `Bearer ${token}` })), 401, 'UNAUTHORIZED');
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it.each(['INBOX_TOKEN', 'NEXT_PUBLIC_INBOX_TOKEN'])('explicitly disables integration token colliding with %s', async key => {
    vi.stubEnv(key, ' synthetic-private ');
    await expectError(await route.POST(request(body(), v2headers)), 401, 'UNAUTHORIZED');
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('explicit null blank credential and disabled inbox/cron reach the resolver', async () => {
    const resolveIdentity = vi.fn().mockResolvedValue({ userId: null });
    const handler = createCaptureEntryHandler({ resolveIdentity, database: getServiceSupabase });
    vi.stubEnv('INTEGRATION_TOKEN', '   ');
    await expectError(await handler(request(body(), v2headers)), 401, 'UNAUTHORIZED');
    expect(resolveIdentity.mock.calls[0][1]).toEqual({ checkSession: true, inboxToken: null, cronSecret: null, integrationToken: null, ownerUserId: owner });
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it.each(['', 'not-uuid'])('requires a valid resolved identity when owner is %j', async id => {
    vi.stubEnv('OWNER_USER_ID', id);
    await expectError(await route.POST(request(body(), v2headers)), 401, 'UNAUTHORIZED');
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('rejects cron/query credentials and unsupported identity sources', async () => {
    vi.stubEnv('CRON_SECRET', 'synthetic-cron');
    const req = new Request('https://pa.example/api/knowledge-save?secret=synthetic-cron', {
      method: 'GET', headers: { 'X-PA-Capture-Protocol': 'capture-v2', 'X-Cron-Secret': 'synthetic-cron' },
    });
    await expectError(await route.GET(req), 401, 'UNAUTHORIZED');
    for (const source of ['owner_fallback', 'inbox_token', 'cron', null]) {
      const handler = createCaptureEntryHandler({ resolveIdentity: async () => ({ userId: owner, source }), database: getServiceSupabase });
      await expectError(await handler(request(body(), v2headers)), 401, 'UNAUTHORIZED');
    }
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('requires matching principal, even with a forged body user', async () => {
    for (const expected of ['', 'malformed', other]) {
      const input = body(); input.user_id = expected;
      await expectError(await route.POST(request(input, { ...v2headers, 'X-PA-Expected-Principal': expected })),
        expected === other ? 409 : 400, expected === other ? 'PRINCIPAL_MISMATCH' : 'EXPECTED_PRINCIPAL_REQUIRED');
    }
    await expectError(await route.POST(request(body(), { 'X-PA-Capture-Protocol': 'capture-v2' })), 400, 'EXPECTED_PRINCIPAL_REQUIRED');
    expect(getServiceSupabase).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  });
  it.each([undefined, 'null', 'https://evil.example', 'https://pa.example.evil', 'http://pa.example', 'https://pa.example/'])('session origin must exactly match: %j', async origin => {
    session();
    await expectError(await route.POST(request(body(), { ...v2headers, ...(origin ? { Origin: origin } : {}) })), 403, 'ORIGIN_REJECTED');
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('verified session wins over bearer and permits explicit manual only', async () => {
    session();
    const headers = { ...v2headers, Origin: 'https://pa.example', Authorization: 'Bearer synthetic-public' };
    expect((await route.POST(request(body(), headers))).status).toBe(200);
    expect(db.rpc.mock.calls[0][1].p_origin_kind).toBe('manual');
    getServiceSupabase.mockClear();
    for (const intent of ['import', 'discovery_adoption']) {
      const input = body(); input.capture.intent = intent;
      await expectError(await route.POST(request(input, headers)), 403, 'CAPTURE_INTENT_FORBIDDEN');
    }
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it.each(['manual', 'import', 'discovery_adoption'])('private integration %s remains legacy_unknown despite spoofed provenance/channel', async intent => {
    const input = body(); input.capture.intent = intent; input.channel = 'manual';
    input.provenance = { source: 'session', originKind: 'manual' }; input.capture.origin_kind = 'discovery_adoption';
    expect((await route.POST(request(input, v2headers))).status).toBe(200);
    expect(db.rpc.mock.calls[0][1].p_origin_kind).toBe('legacy_unknown');
    expect(db.rpc.mock.calls[0][1].p_capture.intent).toBe(intent);
  });
  it('gates two identities independently and never uses the principal header as auth', async () => {
    session(other);
    await expectError(await route.POST(request(body(), { ...v2headers, Origin: 'https://pa.example' })), 403, 'CAPTURE_FORBIDDEN');
    expect(getServiceSupabase).not.toHaveBeenCalled();
    vi.stubEnv('KNOWLEDGE_CAPTURE_V2', 'allowlist'); vi.stubEnv('KNOWLEDGE_CAPTURE_ALLOWLIST', `${owner}, ${other}`);
    await expectError(await route.POST(request(body(), { ...v2headers, Origin: 'https://pa.example' })), 409, 'PRINCIPAL_MISMATCH');
    for (const id of [owner, other]) {
      session(id);
      const res = await route.POST(request(body(), { ...v2headers, 'X-PA-Expected-Principal': id, Origin: 'https://pa.example' }));
      expect(res.headers.get('X-PA-Principal')).toBe(id);
      expect(db.rpc.mock.lastCall[1].p_user).toBe(id);
    }
  });
  it.each(['IDEMPOTENCY_CONFLICT', 'CAPTURE_EPOCH_CHANGED', 'LEGACY_CAPTURE_DISABLED', 'LEGACY_IDENTITY_BACKFILL_REQUIRED',
    'LEGACY_PROJECTION_BACKFILL_REQUIRED', 'IDENTITY_REVIEW_REQUIRED', 'ITEM_REMOVED'])('preserves known 409 %s unchanged', async code => {
    const conflict = { ok: false, status: 409, code, receipt_id: randomUUID() };
    db.rpc.mockResolvedValue({ data: conflict, error: null });
    const res = await route.POST(request(body(), v2headers));
    expect(res.status).toBe(409); expect(await res.json()).toEqual(conflict); expect(save).not.toHaveBeenCalled();
  });
  it('sanitizes failed/malformed DB responses, never logs private content or falls back to legacy', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const result of [undefined, { data: null, error: { message: 'SECRET body' } }, { data: {} }, { data: { ok: false, status: 409, code: 'SECRET' } }]) {
        db.rpc.mockResolvedValue(result);
        await expectError(await route.POST(request(body(), v2headers)), 503, 'CAPTURE_UNAVAILABLE');
      }
      db.rpc.mockRejectedValue(new Error('SECRET body'));
      await expectError(await route.POST(request(body(), v2headers)), 503, 'CAPTURE_UNAVAILABLE');
      for (const failure of [new Error('SECRET configuration'), null, 'SECRET']) {
        getServiceSupabase.mockImplementation(() => { throw failure; });
        await expectError(await route.POST(request(body(), v2headers)), 503, 'CAPTURE_UNAVAILABLE');
      }
      expect(log).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });
  it('bounds streamed bytes without Content-Length and cancels the producer', async () => {
    let cancelled = false;
    const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(65536)); }, cancel() { cancelled = true; } });
    const req = new Request('https://pa.example/api/knowledge-save', { method: 'POST', duplex: 'half',
      headers: { ...v2headers, 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-private' }, body: stream });
    await expectError(await route.POST(req), 413, 'CAPTURE_TOO_LARGE');
    expect(cancelled).toBe(true); expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('rejects malformed JSON, UTF8, content type, and capture before DB access', async () => {
    for (const [raw, contentType] of [['{"private":', 'application/json'], [new Uint8Array([0xff]), 'application/json'], ['{}', 'text/plain']]) {
      const req = new Request('https://pa.example/api/knowledge-save', { method: 'POST', headers: { ...v2headers,
        'Content-Type': contentType, Authorization: 'Bearer synthetic-private' }, body: raw });
      await expectError(await route.POST(req), 400, 'INVALID_JSON');
    }
    for (const input of [{}, { ...body(), capture: null }, { ...body(), content: '' }]) {
      await expectError(await route.POST(request(input, v2headers)), 400, 'INVALID_CAPTURE');
    }
    expect(getServiceSupabase).not.toHaveBeenCalled();
  });
  it('passes frozen event, epoch and timestamp through; never generates or rebases them', async () => {
    const input = body(); input.capture.capture_epoch = 0;
    expect((await route.POST(request(input, v2headers))).status).toBe(200);
    expect(db.rpc.mock.lastCall[1].p_capture).toMatchObject({ capture_epoch: 0, client_event_uuid: input.capture.client_event_uuid, captured_at: input.capture.captured_at });
    for (const key of ['client_event_uuid', 'capture_epoch', 'captured_at']) {
      const missing = body(); delete missing.capture[key];
      await expectError(await route.POST(request(missing, v2headers)), 400, 'INVALID_CAPTURE');
    }
  });
});

describe('read-only capture metadata and CORS', () => {
  let db;
  beforeEach(() => { vi.stubEnv('KNOWLEDGE_CAPTURE_V2', 'owner'); db = client(); getServiceSupabase.mockReturnValue(db); });
  it('returns absent-account default epoch 1, then current epoch; no writes', async () => {
    for (const epoch of [null, 0, 7]) {
      db.maybeSingle.mockResolvedValue({ data: epoch === null ? null : { capture_epoch: epoch }, error: null });
      const res = await route.GET(request(undefined, v2headers, 'GET'));
      expect(res.status).toBe(200); expect(res.headers.get('X-PA-Principal')).toBe(owner);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await res.json()).toMatchObject({ protocol: 'capture-v2', capture_epoch: epoch ?? 1, max_capture_bytes: MAX_CAPTURE_BYTES, origin_kind: 'legacy_unknown' });
      expect(db.eq).toHaveBeenLastCalledWith('user_id', owner);
    }
    expect(db.rpc).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  });
  it('metadata is scoped to each authenticated identity, including sessions without write Origin', async () => {
    vi.stubEnv('KNOWLEDGE_CAPTURE_V2', 'allowlist'); vi.stubEnv('KNOWLEDGE_CAPTURE_ALLOWLIST', `${owner},${other}`);
    for (const [id, epoch] of [[owner, 3], [other, 8]]) {
      session(id); db.maybeSingle.mockResolvedValue({ data: { capture_epoch: epoch }, error: null });
      const res = await route.GET(request(undefined, v2headers, 'GET'));
      expect(res.headers.get('X-PA-Principal')).toBe(id);
      expect(await res.json()).toMatchObject({ capture_epoch: epoch, accepted_intents: ['manual'] });
      expect(db.eq).toHaveBeenLastCalledWith('user_id', id);
    }
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it.each([undefined, {}, { error: null }, { data: null, error: { message: 'SECRET' } },
    ...['1', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, null, undefined].map(capture_epoch => ({ data: { capture_epoch }, error: null }))])('fails closed on malformed epoch response %j', async value => {
    db.maybeSingle.mockResolvedValue(value);
    await expectError(await route.GET(request(undefined, v2headers, 'GET')), 503, 'CAPTURE_UNAVAILABLE');
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it('requires GET protocol and exposes principal/preflight headers without wildcard credentials', async () => {
    await expectError(await route.GET(request(undefined, {}, 'GET')), 400, 'CAPTURE_PROTOCOL_REQUIRED');
    const res = await route.OPTIONS();
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, OPTIONS');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('X-PA-Capture-Protocol');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('X-PA-Expected-Principal');
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('X-PA-Principal');
  });
});

it('capture rollout uses independent flags and explicit UUID membership', () => {
  expect(knowledgeCaptureEnabled(owner, { KNOWLEDGE_READER_V2: 'on' })).toBe(false);
  expect(knowledgeCaptureEnabled(owner, { KNOWLEDGE_CAPTURE_V2: 'owner', OWNER_USER_ID: owner })).toBe(true);
  expect(knowledgeCaptureEnabled(other, { KNOWLEDGE_CAPTURE_V2: 'owner', OWNER_USER_ID: owner })).toBe(false);
  expect(knowledgeCaptureEnabled(owner, { KNOWLEDGE_CAPTURE_V2: 'allowlist', KNOWLEDGE_CAPTURE_ALLOWLIST: `invalid, ${owner}` })).toBe(true);
  expect(knowledgeCaptureEnabled(other, { KNOWLEDGE_CAPTURE_V2: 'allowlist', KNOWLEDGE_CAPTURE_ALLOWLIST: owner })).toBe(false);
  expect(knowledgeCaptureEnabled(owner, { KNOWLEDGE_CAPTURE_V2: 'on', NODE_ENV: 'development' })).toBe(true);
  expect(knowledgeCaptureEnabled(owner, { KNOWLEDGE_CAPTURE_V2: 'on', NODE_ENV: 'test', VERCEL_ENV: 'production' })).toBe(false);
  expect(knowledgeCaptureEnabled(owner, { KNOWLEDGE_CAPTURE_V2: 'on' })).toBe(false);
});
