// W1 design §3.4: lib/supabase/middleware.js updateSession enforces app_metadata.password_change_required
// (read from getUser(), i.e. GoTrue's current value) after an admin issued a temporary password.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let user;
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getUser: async () => ({ data: { user }, error: null }) } }),
}));
const { updateSession } = await import('../lib/supabase/middleware.js');

const request = (pathname, search = '') => ({
  nextUrl: { pathname, search, searchParams: new URLSearchParams(search) },
  url: `https://pa.example${pathname}${search}`,
  headers: new Headers(),
  cookies: { getAll: () => [], set: () => {} },
});
const FLAG = '/settings/account?reason=password_change_required';
const flagged = (v = true) => ({ id: 'u', app_metadata: { password_change_required: v } });
const location = res => { const l = res.headers.get('location'); return l ? new URL(l).pathname + new URL(l).search : null; };
const passes = res => res.status === 200 && !res.headers.get('location');

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.example');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
});
afterEach(() => vi.unstubAllEnvs());

describe('password change gate', () => {
  it('flag true: pages redirect to /settings/account with the reason', async () => {
    user = flagged(true);
    for (const path of ['/', '/settings', '/settings/users', '/knowledge', '/clip', '/settings/account/extra']) {
      const res = await updateSession(request(path));
      expect(res.status, path).toBe(307);
      expect(location(res), path).toBe(FLAG);
    }
  });
  it('flag true: the change page, auth pages and /api/account/* pass', async () => {
    user = flagged(true);
    for (const path of ['/settings/account', '/auth/callback', '/auth/set-password', '/auth/reset', '/api/account/password']) {
      expect(passes(await updateSession(request(path))), path).toBe(true);
    }
    // the same page with its query (the redirect target) must not loop
    expect(passes(await updateSession(request('/settings/account', '?reason=password_change_required')))).toBe(true);
  });
  it('flag true: /login and /register keep their signed-in behaviour (redirect away), not the gate', async () => {
    user = flagged(true);
    const res = await updateSession(request('/login'));
    expect(location(res)).toBe('/');            // existing rule; the next hop is gated
    const again = await updateSession(request('/'));
    expect(location(again)).toBe(FLAG);
  });
  it('flag true: other /api/* are refused with a recoverable JSON 403, never reaching the route', async () => {
    user = flagged(true);
    for (const path of ['/api/knowledge-save', '/api/admin/invite', '/api/invite/accept', '/api/accountant', '/api/account']) {
      const res = await updateSession(request(path));
      expect(res.status, path).toBe(403);
      expect(res.headers.get('cache-control')).toContain('no-store');
      expect(await res.json()).toEqual({ ok: false, code: 'PASSWORD_CHANGE_REQUIRED', error: '请先修改临时密码', redirect_to: FLAG });
    }
  });
  it('flag false / missing / non-true: nothing changes', async () => {
    for (const u of [flagged(false), { id: 'u', app_metadata: {} }, { id: 'u' }, { id: 'u', app_metadata: null }, flagged('true'), flagged(1)]) {
      user = u;
      for (const path of ['/', '/settings/users', '/api/knowledge-save']) expect(passes(await updateSession(request(path))), `${path} ${JSON.stringify(u)}`).toBe(true);
    }
  });
  it('no user: unchanged (pages go to /login, /api and /auth stay public)', async () => {
    user = null;
    expect(location(await updateSession(request('/settings/users')))).toBe('/login?next=%2Fsettings%2Fusers');
    expect(passes(await updateSession(request('/api/knowledge-save')))).toBe(true);
    expect(passes(await updateSession(request('/auth/set-password')))).toBe(true);
  });
});
