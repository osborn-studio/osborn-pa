// __tests__/knowledge-save-ima-personal-token.test.js — second-user phase 2, P2-a (spec §3.1/§3.3):
// a personal `ima_connector` token is dispatched first on /api/knowledge-save, to the IMA import only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captureEntry = vi.hoisted(() => vi.fn());
vi.mock('../app/api/lib/knowledge/capture-entry.js', () => ({
  createCaptureEntryHandler: () => captureEntry,
  captureError: (code, status) => Response.json({ error: code, code }, { status }),
}));
vi.mock('../app/api/lib/runtime/composition.js', () => ({ createKnowledgeService: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: vi.fn() }));
vi.mock('../app/api/lib/auth/principal-observation.js', () => ({ observePrincipal: vi.fn() }));
import { createKnowledgeService } from '../app/api/lib/runtime/composition.js';
import { getServerSupabase } from '../lib/supabase/server.js';
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';
import { hashToken } from '../app/api/lib/auth/api-token.js';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';
import { POST } from '../app/api/knowledge-save/route.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const tok = (c) => c.repeat(43);
const T = { b: tok('b'), a: tok('a'), clip: tok('c'), revoked: tok('r') };
const MEDIA = 'wechatarticle_de82146f39362de666cd25168adaa6d0_001d1f2fbef6fc4048efd3790d21e0b3';
const ORIGIN = 'https://pa.example';

let session, rows, grants, imported, rpc, save;
const body = (o = {}) => ({ type: 'url', content: 'https://mp.weixin.qq.com/s/x', channel: 'ima',
  extracted: { title: 'T', content: 'A long enough markdown body.' }, external: { id: MEDIA, source_name: 'IMA' }, ...o });
const req = (b, headers = {}) => new Request(`${ORIGIN}/api/knowledge-save`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(b) });
const bearer = (t, extra = {}) => ({ Authorization: `Bearer ${t}`, ...extra });

beforeEach(() => {
  vi.clearAllMocks(); __resetFeatureCache();
  session = null; imported = new Map(); grants = new Set([`${A}:knowledge_capture`, `${B}:knowledge_capture`]);
  for (const [k, v] of Object.entries({ OWNER_USER_ID: A, INTEGRATION_TOKEN: 'synthetic-private', INBOX_TOKEN: 'synthetic-public',
    IMA_CONNECTOR_TOKEN: '', BRAIN_AUTO_ANALYSIS: '', KNOWLEDGE_CAPTURE_V2: 'owner' })) vi.stubEnv(k, v);
  rows = {
    [hashToken(T.b)]: { ok: true, id: '33333333-3333-4333-8333-333333333333', user_id: B, kind: 'ima_connector' },
    [hashToken(T.a)]: { ok: true, id: '44444444-4444-4444-8444-444444444444', user_id: A, kind: 'ima_connector' },
    [hashToken(T.clip)]: { ok: true, id: '55555555-5555-4555-8555-555555555555', user_id: B, kind: 'clipper' },
  };
  rpc = vi.fn(async (name, p) => {
    if (name === 'resolve_api_token') return { data: rows[p.p_hash] ?? { ok: false, code: 'NOT_FOUND' }, error: null };
    if (name === 'has_feature') return { data: grants.has(`${p.p_user}:${p.p_feature}`), error: null };
    if (name === 'knowledge_ima_import') {
      const key = `${p.p_user}:${p.p_article.external_id}`;
      if (imported.has(key)) return { data: { ok: true, status: 'duplicate', reason: 'external_id', saved_id: imported.get(key) }, error: null };
      const id = `saved-${imported.size + 1}`; imported.set(key, id);
      return { data: { ok: true, status: 'queued', saved_id: id, item_id: 'i', canonical_id: 'c', revision_id: 'r' }, error: null };
    }
    if (name === 'brain_machine_access') return p.p_action === 'source'
      ? { data: { ok: true, pins: { saved_id: 'x', revision_id: '66666666-6666-4666-8666-666666666666' } }, error: null }
      : { data: { ok: true, job: { id: 'job-1' } }, error: null };
    return { data: null, error: { message: 'unknown' } };
  });
  getServiceSupabase.mockReturnValue({ rpc });
  getServerSupabase.mockImplementation(async () => ({ auth: { getUser: async () => ({ data: { user: session ? { id: session } : null } }) } }));
  save = vi.fn(async () => ({ result: { ok: true, status: 'saved' } }));
  createKnowledgeService.mockReturnValue({ save });
});
afterEach(() => vi.unstubAllEnvs());

const imports = () => rpc.mock.calls.filter(([n]) => n === 'knowledge_ima_import');

describe('personal ima_connector token dispatch', () => {
  it('imports as the token user (B), never the owner, and never through the legacy save', async () => {
    const res = await POST(req(body(), bearer(T.b)));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'queued', channel: 'ima' });
    expect(imports()).toHaveLength(1);
    expect(imports()[0][1].p_user).toBe(B);
    expect(save).not.toHaveBeenCalled(); expect(captureEntry).not.toHaveBeenCalled();
  });
  it('A and B importing the same media_id get two independent records; the same user is idempotent', async () => {
    const b1 = await (await POST(req(body(), bearer(T.b)))).json();
    const a1 = await (await POST(req(body(), bearer(T.a)))).json();
    expect(b1.status).toBe('queued'); expect(a1.status).toBe('queued'); expect(a1.id).not.toBe(b1.id);
    expect(imports().map(([, p]) => p.p_user)).toEqual([B, A]);
    expect((await (await POST(req(body(), bearer(T.b)))).json()).status).toBe('duplicate');
  });
  it('the same-user cookie does not downgrade the token: still the IMA import', async () => {
    session = B;
    const res = await POST(req(body(), bearer(T.b, { Origin: ORIGIN })));
    expect(res.status).toBe(200); expect(imports()[0][1].p_user).toBe(B); expect(save).not.toHaveBeenCalled();
  });
  it('same-user cookie + token + non-IMA payload -> 400 IMA_PAYLOAD_REQUIRED', async () => {
    session = B;
    const res = await POST(req(body({ channel: 'telegram' }), bearer(T.b, { Origin: ORIGIN })));
    expect(res.status).toBe(400); expect((await res.json()).code).toBe('IMA_PAYLOAD_REQUIRED');
    expect(save).not.toHaveBeenCalled(); expect(imports()).toHaveLength(0);
  });
  it('a different user\'s cookie + token -> 409 and no write', async () => {
    session = A;
    const res = await POST(req(body(), bearer(T.b, { Origin: ORIGIN })));
    expect(res.status).toBe(409); expect((await res.json()).code).toBe('PRINCIPAL_CONFLICT');
    expect(imports()).toHaveLength(0); expect(save).not.toHaveBeenCalled();
  });
  it('capture-v2 header + ima token -> 400 IMA_LEGACY_ONLY, capture entry untouched', async () => {
    const res = await POST(req(body(), bearer(T.b, { 'X-PA-Capture-Protocol': '2' })));
    expect(res.status).toBe(400); expect((await res.json()).code).toBe('IMA_LEGACY_ONLY');
    expect(captureEntry).not.toHaveBeenCalled(); expect(imports()).toHaveLength(0);
  });
  it('capture-v2 header with other credentials still goes to the capture entry', async () => {
    captureEntry.mockResolvedValue(Response.json({ ok: true }));
    await POST(req(body(), bearer(T.clip, { 'X-PA-Capture-Protocol': '2' })));
    expect(captureEntry).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['another channel', body({ channel: 'telegram' })],
    ['no external', body({ external: undefined })],
    ['empty external id', body({ external: { id: '' } })],
    ['blank external id', body({ external: { id: '  ' } })],
  ])('refuses %s with 400 IMA_PAYLOAD_REQUIRED', async (_, b) => {
    const res = await POST(req(b, bearer(T.b)));
    expect(res.status).toBe(400); expect((await res.json()).code).toBe('IMA_PAYLOAD_REQUIRED');
    expect(imports()).toHaveLength(0);
  });
  it('keeps the connector scope: extra fields and bad media ids are 403', async () => {
    expect((await POST(req({ ...body(), folder: 'x' }, bearer(T.b)))).status).toBe(403);
    expect((await POST(req(body({ external: { id: '../etc' } }), bearer(T.b)))).status).toBe(403);
    expect(imports()).toHaveLength(0);
  });
  it('403 when the token user lacks (or lost) knowledge_capture', async () => {
    grants.delete(`${B}:knowledge_capture`);
    const res = await POST(req(body(), bearer(T.b)));
    expect(res.status).toBe(403); expect(imports()).toHaveLength(0);
  });
  it('a revoked / unknown token is 401', async () => {
    expect((await POST(req(body(), bearer(T.revoked)))).status).toBe(401);
    expect(imports()).toHaveLength(0);
  });
  it('a clipper token sending an IMA payload -> 400 IMA_TOKEN_REQUIRED; non-IMA still saves', async () => {
    const res = await POST(req(body(), bearer(T.clip)));
    expect(res.status).toBe(400); expect((await res.json()).code).toBe('IMA_TOKEN_REQUIRED');
    expect(imports()).toHaveLength(0); expect(save).not.toHaveBeenCalled();
    expect((await POST(req({ type: 'text', content: 'note', channel: 'mobile_clip' }, bearer(T.clip)))).status).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: B }));
  });
  it('no credentials -> 401; env IMA_CONNECTOR_TOKEN still works as the owner', async () => {
    expect((await POST(req(body()))).status).toBe(401);
    vi.stubEnv('IMA_CONNECTOR_TOKEN', 'synthetic-env-ima');
    const res = await POST(req(body(), bearer('synthetic-env-ima')));
    expect(res.status).toBe(200); expect(imports()[0][1].p_user).toBe(A);
  });
});

describe('legacy entry for non-IMA requests with an ima_connector token', () => {
  it('a non-IMA payload with an ima token never reaches the legacy save', async () => {
    const res = await POST(req({ type: 'text', content: 'n', channel: 'mobile_clip' }, bearer(T.b)));
    expect(res.status).toBe(400); expect(save).not.toHaveBeenCalled();
  });
});

describe('afterImaImport (shared by both token kinds)', () => {
  const on = () => { vi.stubEnv('BRAIN_AUTO_ANALYSIS', 'ima'); vi.stubEnv('BRAIN_MACHINE_ENABLED', 'allowlist'); vi.stubEnv('BRAIN_MACHINE_ENABLED_ALLOWLIST', `${A},${B}`); };
  const analysisCalls = () => rpc.mock.calls.filter(([n]) => n === 'brain_machine_access').map(([, p]) => p.p_action);
  it('A on a personal token with the grant -> queued for analysis', async () => {
    on(); grants.add(`${A}:brain_auto_analysis`); grants.add(`${A}:brain_machine`);
    const out = await (await POST(req(body(), bearer(T.a)))).json();
    expect(out.analysis).toMatchObject({ state: 'queued' }); expect(analysisCalls()).toEqual(['source', 'enqueue']);
  });
  it('import permission kept but brain_auto_analysis revoked -> imported, not queued', async () => {
    on(); grants.add(`${A}:brain_machine`);
    const out = await (await POST(req(body(), bearer(T.a)))).json();
    expect(out.status).toBe('queued'); expect(out).not.toHaveProperty('analysis'); expect(analysisCalls()).toEqual([]);
  });
  it('B without authorization -> imported, not queued', async () => {
    on();
    const out = await (await POST(req(body(), bearer(T.b)))).json();
    expect(out.status).toBe('queued'); expect(out).not.toHaveProperty('analysis'); expect(analysisCalls()).toEqual([]);
  });
  it('a duplicate import triggers analysis only once', async () => {
    on(); grants.add(`${A}:brain_auto_analysis`); grants.add(`${A}:brain_machine`);
    await POST(req(body(), bearer(T.a)));
    const second = await (await POST(req(body(), bearer(T.a)))).json();
    expect(second.status).toBe('duplicate'); expect(second).not.toHaveProperty('analysis');
    expect(analysisCalls().filter(a => a === 'enqueue')).toHaveLength(1);
  });
});
