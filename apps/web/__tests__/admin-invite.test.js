// Second-user Phase 1 §4.1: POST/GET /api/admin/invite (admin session only, same origin, service RPCs,
// Supabase Auth Admin inviteUserByEmail with the set-password callback). Supabase is mocked.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createAdminInviteHandlers, inviteAdminGate } from '../app/api/lib/invite/admin-invite.js';
import { FEATURE_CATALOGUE, PHASE1_INVITE_GRANTS, normalizeInviteGrants } from '../app/api/lib/invite/grants.js';

const ADMIN = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const ID = '33333333-3333-4333-8333-333333333333';
const ORIGIN = 'https://pa.example';
const invite = (o = {}) => ({ id: ID, email: 'b@example.com', status: 'pending', invited_at: 't0', expires_at: 't1', user_created_at: null, accepted_at: null, grants: PHASE1_INVITE_GRANTS, ...o });
const post = (body, headers = {}) => new Request(`${ORIGIN}/api/admin/invite`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
const get = () => new Request(`${ORIGIN}/api/admin/invite`, { method: 'GET' });
let rpc, inviteUserByEmail, resetPasswordForEmail, adminGate, h;
beforeEach(() => {
  rpc = vi.fn(async (name) => ({ data: {
    admin_invite_create: { ok: true, invite: invite() },
    admin_invite_resend: { ok: true, invite: invite({ status: 'created' }) },
    admin_invite_revoke: { ok: true, invite: invite({ status: 'revoked' }) },
    admin_invite_list: { ok: true, invites: [invite()] },
  }[name], error: null }));
  inviteUserByEmail = vi.fn(async () => ({ data: { user: { id: 'u', email: 'b@example.com', confirmation_token: 'secret-link-token' } }, error: null }));
  adminGate = vi.fn(async () => ({ ok: true, userId: ADMIN }));
  resetPasswordForEmail = vi.fn(async () => ({ data: {}, error: null }));
  h = createAdminInviteHandlers({ adminGate, supabase: () => ({ rpc, auth: { admin: { inviteUserByEmail }, resetPasswordForEmail } }) });
});

describe('invite grant catalogue', () => {
  it('Phase 1 defaults are the §9 set and a subset of the §3.1 catalogue', () => {
    expect([...PHASE1_INVITE_GRANTS].sort()).toEqual(['article_quality', 'knowledge_capture', 'knowledge_reader', 'semantic_search']);
    expect(FEATURE_CATALOGUE).toHaveLength(18);
    for (const g of PHASE1_INVITE_GRANTS) expect(FEATURE_CATALOGUE).toContain(g);
    for (const g of ['translate', 'digest', 'brain_machine', 'knowledge_digest']) expect(PHASE1_INVITE_GRANTS).not.toContain(g);
  });
  it('normalizes: default when omitted, dedupe + sort, refuses anything outside the catalogue', () => {
    expect(normalizeInviteGrants(undefined)).toEqual([...PHASE1_INVITE_GRANTS].sort());
    expect(normalizeInviteGrants(['semantic_search', 'knowledge_reader', 'semantic_search'])).toEqual(['knowledge_reader', 'semantic_search']);
    expect(normalizeInviteGrants([])).toEqual([]);
    for (const bad of [['root'], 'knowledge_reader', [1], null, { a: 1 }]) expect(normalizeInviteGrants(bad)).toBeNull();
  });
});

describe('/api/admin/invite', () => {
  it('refuses non-admins before touching Supabase', async () => {
    for (const denial of [{ ok: false, status: 401, code: 'SESSION_REQUIRED' }, { ok: false, status: 403, code: 'ADMIN_REQUIRED' }]) {
      adminGate.mockResolvedValueOnce(denial).mockResolvedValueOnce(denial);
      expect((await h.POST(post({ email: 'b@example.com' }))).status).toBe(denial.status);
      expect((await h.GET(get())).status).toBe(denial.status);
    }
    expect(rpc).not.toHaveBeenCalled(); expect(inviteUserByEmail).not.toHaveBeenCalled();
  });
  it('refuses cross-site and foreign-origin posts, non-JSON and oversized bodies', async () => {
    expect((await h.POST(post({ email: 'b@example.com' }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await h.POST(post({ email: 'b@example.com' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await h.POST(new Request(`${ORIGIN}/api/admin/invite`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: ORIGIN }, body: '{}' }))).status).toBe(415);
    expect((await h.POST(post({ email: 'b@example.com', pad: 'x'.repeat(20000) }))).status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('create: records the invite, then sends the Supabase invite with the set-password callback', async () => {
    const res = await h.POST(post({ email: '  B@Example.com ' }));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('admin_invite_create', { p_actor: ADMIN, p_email: 'b@example.com', p_grants: [...PHASE1_INVITE_GRANTS].sort() });
    expect(inviteUserByEmail).toHaveBeenCalledWith('b@example.com', { redirectTo: `${ORIGIN}/auth/callback?next=%2Fauth%2Fset-password` });
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(inviteUserByEmail.mock.invocationCallOrder[0]);
    const body = await res.json();
    expect(body).toEqual({ ok: true, invite: invite(), delivery: 'invite' });
    expect(JSON.stringify(body)).not.toContain('secret-link-token');
    expect(res.headers.get('cache-control')).toContain('no-store');
  });
  it('create: explicit grants must stay inside the catalogue; bad email refused', async () => {
    await h.POST(post({ email: 'b@example.com', grants: ['knowledge_reader'] }));
    expect(rpc).toHaveBeenCalledWith('admin_invite_create', expect.objectContaining({ p_grants: ['knowledge_reader'] }));
    expect((await h.POST(post({ email: 'b@example.com', grants: ['knowledge_reader', 'root'] }))).status).toBe(422);
    expect((await h.POST(post({ email: 'nope' }))).status).toBe(422);
    expect((await h.POST(post({ email: 'a'.repeat(250) + '@x.io' }))).status).toBe(422);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('create: database refusals map to stable codes and never send an email', async () => {
    for (const [code, status] of [['INVITE_EXISTS', 409], ['INVITE_EMAIL_EXISTS', 409]]) {
      rpc.mockResolvedValueOnce({ data: { ok: false, code }, error: null });
      const res = await h.POST(post({ email: 'b@example.com' }));
      expect(res.status).toBe(status); expect(await res.json()).toEqual({ ok: false, code });
    }
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'ACCESS_ADMIN_REQUIRED' } });
    expect((await h.POST(post({ email: 'b@example.com' }))).status).toBe(403);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection refused to 10.0.0.1' } });
    const down = await h.POST(post({ email: 'b@example.com' }));
    expect(down.status).toBe(503); expect(JSON.stringify(await down.json())).not.toContain('10.0.0.1');
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });
  it('create: a failed email send keeps the pending invite and says so without provider text', async () => {
    inviteUserByEmail.mockResolvedValueOnce({ data: null, error: { message: 'SMTP 535 auth failed for smtp.secret.example', status: 500 } });
    const res = await h.POST(post({ email: 'b@example.com' }));
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toEqual({ ok: false, code: 'INVITE_EMAIL_FAILED', invite: invite() });
    expect(JSON.stringify(body)).not.toContain('smtp');
  });
  it('resend re-sends to the invite email; revoke sends nothing', async () => {
    const r = await h.POST(post({ action: 'resend', id: ID }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, invite: invite({ status: 'created' }), delivery: 'invite' });
    expect(rpc).toHaveBeenCalledWith('admin_invite_resend', { p_actor: ADMIN, p_invite: ID });
    expect(inviteUserByEmail).toHaveBeenCalledWith('b@example.com', { redirectTo: `${ORIGIN}/auth/callback?next=%2Fauth%2Fset-password` });
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    inviteUserByEmail.mockClear();
    const v = await h.POST(post({ action: 'revoke', id: ID }));
    expect(await v.json()).toEqual({ ok: true, invite: invite({ status: 'revoked' }) });
    expect(rpc).toHaveBeenCalledWith('admin_invite_revoke', { p_actor: ADMIN, p_invite: ID });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'INVITE_ACCEPTED' }, error: null });
    expect((await h.POST(post({ action: 'resend', id: ID }))).status).toBe(409);
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'NOT_FOUND' }, error: null });
    expect((await h.POST(post({ action: 'revoke', id: ID }))).status).toBe(404);
    // The database no longer infers "password set" from auth.users (2026-10-23): an unknown refusal is 503, never 409.
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'ACCOUNT_ACTIVE' }, error: null });
    expect((await h.POST(post({ action: 'resend', id: ID }))).status).toBe(503);
    expect((await h.POST(post({ action: 'resend', id: 'not-a-uuid' }))).status).toBe(422);
    expect((await h.POST(post({ action: 'delete', id: ID }))).status).toBe(422);
  });
  it('resend to an existing account: invite first, recovery link when GoTrue refuses the re-invite, 502 when both fail', async () => {
    const created = invite({ status: 'created', user_created_at: 't2', account_exists: true });
    rpc.mockResolvedValue({ data: { ok: true, invite: created }, error: null });
    // GoTrue still accepts the re-invite (address not yet confirmed): the invite link is the delivery.
    let r = await h.POST(post({ action: 'resend', id: ID }));
    expect(await r.json()).toEqual({ ok: true, invite: invite({ status: 'created', user_created_at: 't2' }), delivery: 'invite' });
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    // GoTrue refuses (confirmed address): the recovery link reaches the same password screen.
    inviteUserByEmail.mockResolvedValueOnce({ data: null, error: { message: 'A user with this email address has already been registered', status: 422 } });
    r = await h.POST(post({ action: 'resend', id: ID }));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toEqual({ ok: true, invite: invite({ status: 'created', user_created_at: 't2' }), delivery: 'recovery' });
    expect(JSON.stringify(body)).not.toContain('account_exists');
    expect(resetPasswordForEmail).toHaveBeenCalledWith('b@example.com', { redirectTo: `${ORIGIN}/auth/callback?next=%2Fauth%2Freset%3Fstage%3Dset` });
    // Both fail: stable code, no provider text.
    inviteUserByEmail.mockResolvedValueOnce({ data: null, error: { message: 'already registered at smtp.secret.example', status: 422 } });
    resetPasswordForEmail.mockResolvedValueOnce({ data: null, error: { message: 'SMTP 535 smtp.secret.example', status: 500 } });
    r = await h.POST(post({ action: 'resend', id: ID }));
    expect(r.status).toBe(502);
    const failed = await r.json();
    expect(failed).toEqual({ ok: false, code: 'INVITE_EMAIL_FAILED', invite: invite({ status: 'created', user_created_at: 't2' }) });
    expect(JSON.stringify(failed)).not.toContain('smtp');
    // A pending invite (no account) never falls back to a recovery link.
    rpc.mockResolvedValue({ data: { ok: true, invite: invite({ account_exists: false }) }, error: null });
    resetPasswordForEmail.mockClear();
    inviteUserByEmail.mockResolvedValueOnce({ data: null, error: { message: 'SMTP down', status: 500 } });
    r = await h.POST(post({ action: 'resend', id: ID }));
    expect(r.status).toBe(502);
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
  });
  it('GET lists invite rows plus the catalogue and defaults', async () => {
    const res = await h.GET(get());
    expect(rpc).toHaveBeenCalledWith('admin_invite_list', { p_actor: ADMIN });
    expect(await res.json()).toEqual({ ok: true, invites: [invite()], catalogue: FEATURE_CATALOGUE, defaults: PHASE1_INVITE_GRANTS });
  });
});

// The real gate: ownerAdmin (integration-auth.js) narrowed to an admin browser session. profiles.role is
// read through the service client, as in __tests__/owner-admin.test.js.
describe('inviteAdminGate (ownerAdmin, session only)', () => {
  const GUEST = '00000000-0000-4000-8000-00000000000b';
  const INTEG = 'synthetic-integration-token';
  const serviceWith = (roles, { error = null, throws = false } = {}) => {
    const calls = [];
    const db = { from(table) {
      calls.push(['from', table]);
      const chain = {
        select(c) { calls.push(['select', c]); return chain; },
        eq(k, v) { calls.push(['eq', k, v]); chain.value = v; return chain; },
        async maybeSingle() {
          if (throws) throw new Error('network');
          if (error) return { data: null, error };
          return { data: chain.value in roles ? { role: roles[chain.value] } : null, error: null };
        },
      };
      return chain;
    } };
    return { getServiceSupabaseImpl: async () => db, calls };
  };
  const as = (userId, source) => vi.fn(async () => ({ userId, source }));
  const bare = (auth) => new Request(`${ORIGIN}/api/admin/invite`, { headers: auth ? { authorization: auth } : {} });
  beforeEach(() => { vi.stubEnv('INTEGRATION_TOKEN', INTEG); });

  it('admits an admin session and reads profiles.role through the service client', async () => {
    const { getServiceSupabaseImpl, calls } = serviceWith({ [ADMIN]: 'admin' });
    expect(await inviteAdminGate(bare(), { resolveAuthorizedUserImpl: as(ADMIN, 'session'), getServiceSupabaseImpl })).toEqual({ ok: true, userId: ADMIN });
    expect(calls).toEqual([['from', 'profiles'], ['select', 'role'], ['eq', 'id', ADMIN]]);
  });
  it('401 SESSION_REQUIRED without a principal or when resolution throws', async () => {
    const getServiceSupabaseImpl = vi.fn();
    expect(await inviteAdminGate(bare(), { resolveAuthorizedUserImpl: as(null, null), getServiceSupabaseImpl })).toEqual({ ok: false, status: 401, code: 'SESSION_REQUIRED' });
    expect(await inviteAdminGate(bare(), { resolveAuthorizedUserImpl: async () => { throw new Error('x'); } })).toMatchObject({ status: 401 });
    expect(getServiceSupabaseImpl).not.toHaveBeenCalled();
  });
  it('403 ADMIN_REQUIRED for a non-admin, a missing profile, or a failed lookup', async () => {
    for (const [roles, opts, user] of [[{ [GUEST]: 'user' }, {}, GUEST], [{}, {}, ADMIN], [{ [ADMIN]: 'admin' }, { error: { message: 'down' } }, ADMIN], [{ [ADMIN]: 'admin' }, { throws: true }, ADMIN]]) {
      const { getServiceSupabaseImpl } = serviceWith(roles, opts);
      expect(await inviteAdminGate(bare(), { resolveAuthorizedUserImpl: as(user, 'session'), getServiceSupabaseImpl })).toEqual({ ok: false, status: 403, code: 'ADMIN_REQUIRED' });
    }
  });
  it('403 for the server-to-server credentials ownerAdmin admits: invites need a person as p_actor', async () => {
    const resolver = vi.fn();
    expect(await inviteAdminGate(bare(`Bearer ${INTEG}`), { resolveAuthorizedUserImpl: resolver })).toEqual({ ok: false, status: 403, code: 'ADMIN_REQUIRED' });
    expect(resolver).not.toHaveBeenCalled();
    const { getServiceSupabaseImpl } = serviceWith({ [ADMIN]: 'admin' });
    expect(await inviteAdminGate(bare('Bearer x'), { resolveAuthorizedUserImpl: as(ADMIN, 'service_principal'), getServiceSupabaseImpl })).toMatchObject({ ok: false, status: 403 });
    expect(await inviteAdminGate(bare('Bearer x'), { resolveAuthorizedUserImpl: as(ADMIN, 'api_token'), getServiceSupabaseImpl })).toMatchObject({ ok: false, status: 403 });
  });
  it('handlers built on the real gate refuse before touching Supabase', async () => {
    const { getServiceSupabaseImpl } = serviceWith({ [GUEST]: 'user' });
    const real = createAdminInviteHandlers({ adminGate: r => inviteAdminGate(r, { resolveAuthorizedUserImpl: as(GUEST, 'session'), getServiceSupabaseImpl }), supabase: () => ({ rpc, auth: { admin: { inviteUserByEmail } } }) });
    expect((await real.GET(get())).status).toBe(403);
    expect((await real.POST(post({ email: 'b@example.com' }))).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});
