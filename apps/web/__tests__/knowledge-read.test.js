import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ session: vi.fn(), db: vi.fn(), rpc: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: async () => ({ auth: { getUser: mocks.session } }) }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: mocks.db }));
import { PATCH, KNOWLEDGE_STATUS_EVENTS } from '../app/api/knowledge-read/route.js';
const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', event_uuid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const body = (status = 'read') => ({ id, event_uuid, status });
const request = (payload = body(), token, headers = {}) => new Request('http://localhost/api/knowledge-read', {
  method: 'PATCH', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  body: typeof payload === 'string' ? payload : JSON.stringify(payload),
});
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('OWNER_USER_ID', owner); vi.stubEnv('INTEGRATION_TOKEN', 'private');
  vi.stubEnv('INBOX_TOKEN', 'public'); vi.stubEnv('MULTI_TENANT_READS', 'off'); vi.stubEnv('KNOWLEDGE_READER_V2', 'owner');
  mocks.session.mockResolvedValue({ data: { user: { id: owner } } });
  mocks.db.mockReturnValue({ rpc: mocks.rpc }); mocks.rpc.mockResolvedValue({ data: { ok: true, ...body(), canonical: { content_item_id: other } } });
});
afterEach(() => vi.unstubAllEnvs());

describe('owner legacy reader command API', () => {
  it.each(Object.keys(KNOWLEDGE_STATUS_EVENTS))('sends %s through exactly one scoped service RPC', async status => {
    const result = await PATCH(request({ ...body(status), user_id: other }));
    expect(result.status).toBe(200); expect(await result.json()).toMatchObject({ ok: true, id, canonical: { content_item_id: other } });
    expect(mocks.db).toHaveBeenCalledTimes(1); expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('knowledge_legacy_reader_status', {
      p_user: owner, p_saved: id, p_event: event_uuid, p_status: status,
    });
  });
  it('rejects public inbox, unresolved, foreign session, and unconfigured owner', async () => {
    mocks.session.mockResolvedValue({ data: { user: null } });
    for (const token of ['public', undefined]) expect((await PATCH(request(body(), token))).status).toBe(401);
    mocks.session.mockResolvedValue({ data: { user: { id: other } } });
    expect((await PATCH(request(body(), 'private'))).status).toBe(401); // another user's session + owner bearer: PRINCIPAL_CONFLICT refusal
    expect((await PATCH(request(body(), 'public'))).status).toBe(403); // signed in, but KNOWLEDGE_READER_V2=owner does not admit them
    mocks.session.mockResolvedValue({ data: { user: { id: owner } } }); vi.stubEnv('OWNER_USER_ID', '');
    expect((await PATCH(request())).status).toBe(403); expect(mocks.db).not.toHaveBeenCalled();
  });
  it('accepts private integration without an optional scoping flag', async () => {
    mocks.session.mockResolvedValue({ data: { user: null } });
    expect((await PATCH(request(body(), 'private'))).status).toBe(200);
  });
  it('accepts retained browser owner session with its public inbox header', async () => {
    expect((await PATCH(request(body(), 'public'))).status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1].p_user).toBe(owner);
  });
  it.each([null, [], 'broken', { ...body(), id: 'bad' }, { ...body(), event_uuid: null }, { ...body(), event_uuid: 1 },
    { ...body(), status: 'toString' }, { ...body(), status: 'completed' }])('rejects malformed body %j', async payload => {
    expect((await PATCH(request(payload))).status).toBe(400); expect(mocks.db).not.toHaveBeenCalled();
  });
  it('requires old clients to upgrade before any mutation', async () => {
    const response = await PATCH(request({ id, status: 'read' }));
    expect(response.status).toBe(426); expect(await response.json()).toEqual({ error: 'READER_CLIENT_UPGRADE_REQUIRED' });
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it('bounds actual streamed bytes as well as declared length', async () => {
    expect((await PATCH(request(body(), undefined, { 'content-length': '5000' }))).status).toBe(413);
    expect((await PATCH(request(JSON.stringify({ ...body(), extra: '你'.repeat(1500) })))) .status).toBe(413);
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it.each([['READER_NOT_FOUND', 'P0002', 404], ['CANONICAL_IMPORT_REQUIRED', 'P0001', 409],
    ['LEGACY_READER_DRIFT', 'P0001', 409], ['IDEMPOTENCY_CONFLICT', 'P0001', 409], ['READER_MAPPING_CONFLICT', 'P0001', 409],
    ['secret SQL details', '55P03', 503], ['secret table name', '42P01', 503]])('maps %s safely', async (message, code, status) => {
    mocks.rpc.mockResolvedValue({ error: { message, code, details: 'secret' } });
    const response = await PATCH(request()); expect(response.status).toBe(status);
    expect(JSON.stringify(await response.json())).not.toContain('secret');
  });
});
