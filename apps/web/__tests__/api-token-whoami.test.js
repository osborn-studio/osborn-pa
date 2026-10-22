// __tests__/api-token-whoami.test.js — GET /api/api-token/whoami (second-user phase 2 §3.1/§3.3).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: vi.fn() }));
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';
import { getServerSupabase } from '../lib/supabase/server.js';
import { hashToken } from '../app/api/lib/auth/api-token.js';
import { GET } from '../app/api/api-token/whoami/route.js';

const B = '22222222-2222-4222-8222-222222222222';
const ID = '33333333-3333-4333-8333-333333333333';
const ima = 'i'.repeat(43), clip = 'c'.repeat(43), gone = 'g'.repeat(43);
let rows, rpc;
const req = (headers = {}) => new Request('https://pa.example/api/api-token/whoami', { headers });

beforeEach(() => {
  vi.clearAllMocks();
  rows = {
    [hashToken(ima)]: { ok: true, id: ID, user_id: B, kind: 'ima_connector' },
    [hashToken(clip)]: { ok: true, id: '44444444-4444-4444-8444-444444444444', user_id: B, kind: 'clipper' },
  };
  rpc = vi.fn(async (_n, { p_hash }) => ({ data: rows[p_hash] ?? { ok: false, code: 'NOT_FOUND' }, error: null }));
  const query = { select: vi.fn(() => query), eq: vi.fn(() => query), maybeSingle: vi.fn(async () => ({ data: { label: 'Mac mini', name: 'ima_connector' }, error: null })) };
  getServiceSupabase.mockReturnValue({ rpc, from: vi.fn(() => query) });
  getServerSupabase.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: { id: B } } }) } });
  vi.stubEnv('INTEGRATION_TOKEN', 'synthetic-private');
});

describe('whoami', () => {
  it('returns exactly user_id, kind, label, token_id for an api_token bearer (any kind)', async () => {
    for (const [tok, kind] of [[ima, 'ima_connector'], [clip, 'clipper']]) {
      const res = await GET(req({ Authorization: `Bearer ${tok}` }));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Object.keys(body).sort()).toEqual(['kind', 'label', 'token_id', 'user_id']);
      expect(body).toMatchObject({ user_id: B, kind, label: 'Mac mini' });
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    }
  });
  it.each([
    ['no credential', {}],
    ['a legacy env bearer', { Authorization: 'Bearer synthetic-private' }],
    ['an unknown well-formed token', { Authorization: `Bearer ${gone}` }],
    ['a malformed bearer', { Authorization: 'Bearer short' }],
  ])('%s -> 401', async (_, headers) => {
    expect((await GET(req(headers))).status).toBe(401);
  });
  it('a session cookie alone is 401 (session is never consulted)', async () => {
    expect((await GET(req({ Cookie: 'sb=1' }))).status).toBe(401);
    expect(getServerSupabase).not.toHaveBeenCalled();
  });
  it('a database failure is 401, never a leak', async () => {
    rpc.mockRejectedValueOnce(new Error('boom'));
    expect((await GET(req({ Authorization: `Bearer ${ima}` }))).status).toBe(401);
  });
  it('still answers when the label lookup fails', async () => {
    getServiceSupabase.mockReturnValue({ rpc, from: () => { throw new Error('x'); } });
    const body = await (await GET(req({ Authorization: `Bearer ${ima}` }))).json();
    expect(body).toEqual({ user_id: B, kind: 'ima_connector', label: null, token_id: ID });
  });
});
