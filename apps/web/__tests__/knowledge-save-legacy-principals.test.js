// __tests__/knowledge-save-legacy-principals.test.js — P0-c: the legacy knowledge-save entry admits a
// personal clipper token (resolving to the token's user), the owner_integration service principal
// (the owner), the legacy env bearers (the owner, unchanged) and a same-origin signed-in session.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../app/api/lib/runtime/composition.js', () => ({ createKnowledgeService: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getServiceSupabase: vi.fn() }));
vi.mock('../app/api/lib/auth/principal-observation.js', () => ({ observePrincipal: vi.fn() }));
import { createKnowledgeService } from '../app/api/lib/runtime/composition.js';
import { getServerSupabase } from '../lib/supabase/server.js';
import { getServiceSupabase } from '../app/api/lib/knowledge/supabase.js';
import { observePrincipal } from '../app/api/lib/auth/principal-observation.js';
import { hashToken } from '../app/api/lib/auth/api-token.js';
import { LEGACY_ENTRY_PRINCIPALS, POST } from '../app/api/knowledge-save/route.js';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://pa.example';
// Test-only token values generated here; never real credentials.
const clipperToken = 'c'.repeat(43), botToken = 'b'.repeat(43), principalToken = 'p'.repeat(43), strangerToken = 's'.repeat(43);
const save = vi.fn();
let session = null;
const rows = { api: {}, principals: {} };

const request = (headers = {}, body = { type: 'text', content: 'legacy note', channel: 'mobile_clip' }) => new Request(`${ORIGIN}/api/knowledge-save`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks(); session = null;
  for (const [key, value] of Object.entries({ OWNER_USER_ID: owner, INTEGRATION_TOKEN: 'synthetic-private', INBOX_TOKEN: 'synthetic-public',
    NEXT_PUBLIC_INBOX_TOKEN: 'synthetic-public', MULTI_TENANT_READS: '', KNOWLEDGE_LEGACY_INGEST_V2: '', IMA_CONNECTOR_TOKEN: '' })) vi.stubEnv(key, value);
  createKnowledgeService.mockReturnValue({ save });
  save.mockResolvedValue({ result: { ok: true, status: 'saved' } });
  getServerSupabase.mockImplementation(async () => ({ auth: { getUser: async () => ({ data: { user: session ? { id: session } : null } }) } }));
  rows.api = { [hashToken(clipperToken)]: { ok: true, id: '33333333-3333-4333-8333-333333333333', user_id: other, kind: 'clipper' },
    [hashToken(botToken)]: { ok: true, id: '44444444-4444-4444-8444-444444444444', user_id: other, kind: 'bot' } };
  rows.principals = { [hashToken(principalToken)]: { ok: true, id: '55555555-5555-4555-8555-555555555555', kind: 'owner_integration', tenant_scope: { users: [owner] } } };
  getServiceSupabase.mockReturnValue({ rpc: vi.fn(async (name, { p_hash }) => {
    const table = name === 'resolve_api_token' ? rows.api : name === 'resolve_service_principal' ? rows.principals : null;
    return { data: table?.[p_hash] ?? { ok: false, code: 'NOT_FOUND' }, error: null };
  }) });
});
afterEach(() => vi.unstubAllEnvs());

describe('legacy entry principals', () => {
  it('declares exactly clipper tokens and the owner_integration principal', () => {
    expect(LEGACY_ENTRY_PRINCIPALS).toEqual({ api_token: ['clipper'], service_principal: ['owner_integration'] });
  });
  it('a session plus the same user\'s legacy bearer keeps resolving to that session user', async () => {
    vi.stubEnv('MULTI_TENANT_READS', ''); session = owner;
    const res = await POST(request({ Authorization: 'Bearer synthetic-public' }));
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: owner }));
  });
  it('a personal clipper token resolves to the token user, who is saved as that user', async () => {
    const res = await POST(request({ Authorization: `Bearer ${clipperToken}` }));
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ type: 'text' }), expect.objectContaining({ userId: other }));
    expect(createKnowledgeService).toHaveBeenCalledWith({ userId: other, scopeReads: false });
    expect(observePrincipal).not.toHaveBeenCalled();
  });
  it('a personal token of another kind (bot) is not a credential for the legacy entry', async () => {
    const res = await POST(request({ Authorization: `Bearer ${botToken}` }));
    expect(res.status).toBe(401); expect(save).not.toHaveBeenCalled();
  });
  it('an unknown well-formed token is refused and nothing is saved', async () => {
    const res = await POST(request({ Authorization: `Bearer ${strangerToken}` }));
    expect(res.status).toBe(401); expect(save).not.toHaveBeenCalled();
  });
  it('the owner_integration service principal acts as the owner', async () => {
    const res = await POST(request({ Authorization: `Bearer ${principalToken}` }));
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: owner }));
  });
  it('a service principal resolves to its single scoped tenant (never the owner by default); multi-tenant scopes do not resolve', async () => {
    rows.principals[hashToken(principalToken)].tenant_scope = { users: [other] };
    expect((await POST(request({ Authorization: `Bearer ${principalToken}` }))).status).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: other }));
    save.mockClear();
    rows.principals[hashToken(principalToken)].tenant_scope = { users: [owner, other] };
    expect((await POST(request({ Authorization: `Bearer ${principalToken}` }))).status).toBe(401);
    expect(save).not.toHaveBeenCalled();
  });
  it.each(['synthetic-private', 'synthetic-public'])('the legacy env bearer %s still resolves to the owner (unchanged)', async bearer => {
    const res = await POST(request({ Authorization: `Bearer ${bearer}` }));
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: owner }));
    expect(getServiceSupabase).not.toHaveBeenCalled(); // legacy values never hit the credential tables
  });
  it('a same-origin signed-in session saves as that user without any bearer', async () => {
    session = other;
    const res = await POST(request({ Origin: ORIGIN }));
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: other }));
    expect(observePrincipal).not.toHaveBeenCalled();
  });
  it('a session without a same-origin Origin header is refused', async () => {
    session = other;
    expect((await POST(request())).status).toBe(401);
    expect((await POST(request({ Origin: 'https://evil.invalid' }))).status).toBe(401);
    expect(save).not.toHaveBeenCalled();
  });
  it('no bearer and no session is 401 and is never observed as an owner fallback', async () => {
    const res = await POST(request({ Origin: ORIGIN }));
    expect(res.status).toBe(401); expect(save).not.toHaveBeenCalled();
    expect(observePrincipal).not.toHaveBeenCalled();
  });
  it('a session and a bearer naming different users is a 409 conflict (I9), whatever MULTI_TENANT_READS says', async () => {
    vi.stubEnv('MULTI_TENANT_READS', ''); session = owner;
    const res = await POST(request({ Authorization: `Bearer ${clipperToken}`, Origin: ORIGIN }));
    expect(res.status).toBe(409); expect(await res.json()).toMatchObject({ code: 'PRINCIPAL_CONFLICT' });
    expect(save).not.toHaveBeenCalled();
  });
});
