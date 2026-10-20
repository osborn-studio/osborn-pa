// requireAdmin (second-user §4.1): a verified browser session whose profiles.role is 'admin'. Fails closed.
import { describe, it, expect, vi } from 'vitest';
import { requireAdmin } from '../app/api/lib/auth/admin-only.js';

const U = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const req = new Request('https://pa.example/api/admin/invite');
const db = (result) => {
  const calls = [];
  const chain = { select: (c) => { calls.push(['select', c]); return chain; }, eq: (k, v) => { calls.push(['eq', k, v]); return chain; }, maybeSingle: async () => (typeof result === 'function' ? result() : result) };
  return { client: { from: (t) => { calls.push(['from', t]); return chain; } }, calls };
};

describe('requireAdmin', () => {
  it('admits a session whose profile role is admin, and asks with the integration token disabled', async () => {
    const { client, calls } = db({ data: { role: 'admin' }, error: null });
    const authenticate = vi.fn(async () => ({ userId: U, source: 'session' }));
    expect(await requireAdmin(req, { authenticate, supabase: () => client })).toEqual({ ok: true, userId: U });
    expect(calls).toEqual([['from', 'profiles'], ['select', 'role'], ['eq', 'id', U]]);
  });
  it('401 without a verified session (bearer principals, conflicts, malformed ids, throws)', async () => {
    const { client } = db({ data: { role: 'admin' }, error: null });
    for (const identity of [{ userId: null, source: null }, { userId: U, source: 'integration_token' }, { userId: U, source: 'service_principal' },
      { userId: null, source: null, error: { code: 'PRINCIPAL_CONFLICT' } }, { userId: 'x', source: 'session' }]) {
      expect(await requireAdmin(req, { authenticate: async () => identity, supabase: () => client })).toMatchObject({ ok: false, status: 401 });
    }
    expect(await requireAdmin(req, { authenticate: async () => { throw new Error('boom'); }, supabase: () => client })).toMatchObject({ ok: false, status: 401 });
  });
  it('403 when the role is not admin, the profile is missing, or the lookup fails', async () => {
    const authenticate = async () => ({ userId: U, source: 'session' });
    for (const result of [{ data: { role: 'user' }, error: null }, { data: null, error: null }, { data: null, error: { message: 'down' } }, () => { throw new Error('x'); }]) {
      expect(await requireAdmin(req, { authenticate, supabase: () => db(result).client })).toMatchObject({ ok: false, status: 403, code: 'ADMIN_REQUIRED' });
    }
  });
});
