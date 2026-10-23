// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://pa.example/"}
// W2 diagnosis experiment (2026-10-23): the REAL /auth/callback route + REAL @supabase/ssr server client (GoTrue
// stubbed at fetch) produce a redirect whose Set-Cookie headers, applied to a browser cookie jar (jsdom), let the
// REAL browser client read the session. This is a serialization-compatibility experiment: it does not cover real
// HTTP cookie acceptance or the proxy, see docs/operations/2026-10-20-second-user-invite.md.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../app/api/lib/audit.js', () => ({ recordAudit: vi.fn(async () => {}) }));
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (sub, exp) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, exp, aud: 'authenticated', role: 'authenticated' })}.sig`;
const UID = '22222222-2222-4222-8222-222222222222';
const sessionBody = (pad = 0) => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: jwt(UID, exp), refresh_token: 'r'.repeat(12), expires_in: 3600, expires_at: exp, token_type: 'bearer',
    user: { id: UID, aud: 'authenticated', role: 'authenticated', email: 'invitee@example.com', app_metadata: {}, user_metadata: { pad: 'x'.repeat(pad) }, created_at: '2026-10-22T00:00:00Z' } };
};

let body;
beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
  body = sessionBody();
  vi.stubGlobal('fetch', vi.fn(async url => String(url).includes('/auth/v1/verify') ? Response.json(body) : Response.json({}, { status: 404 })));
  for (const c of document.cookie.split(';')) document.cookie = `${c.split('=')[0].trim()}=; max-age=0; path=/`;
});
afterEach(() => vi.unstubAllGlobals());

async function verifyThenReadInBrowser() {
  const { GET } = await import('../app/auth/callback/route.js');
  const res = await GET(new Request('https://pa.example/auth/callback?token_hash=h&type=invite&next=%2Fauth%2Fset-password'));
  expect(res.headers.get('location')).toBe('https://pa.example/auth/set-password?from=invite');
  const setCookies = res.headers.getSetCookie();
  for (const line of setCookies) document.cookie = line; // the browser accepting each Set-Cookie
  const { createBrowserClient } = await import('@supabase/ssr');
  const browser = createBrowserClient('https://proj.supabase.co', 'anon', { isSingleton: false, auth: { autoRefreshToken: false, detectSessionInUrl: false } });
  const { data } = await browser.auth.getSession();
  return { setCookies, session: data.session };
}

describe('callback cookie hand-off to the browser client', () => {
  it('a small session: the browser client sees the verified invitee', async () => {
    const { setCookies, session } = await verifyThenReadInBrowser();
    expect(setCookies.length).toBeGreaterThan(0);
    expect(setCookies.join('\n')).toMatch(/Path=\//i);
    expect(setCookies.join('\n')).toMatch(/SameSite=lax/i);
    expect(session?.user?.id).toBe(UID);
  });
  it('a large session (chunked cookies .0/.1) is reassembled by the browser client', async () => {
    body = sessionBody(9000);
    const { setCookies, session } = await verifyThenReadInBrowser();
    expect(setCookies.filter(c => /auth-token\.\d+=/.test(c)).length).toBeGreaterThan(1);
    expect(session?.user?.id).toBe(UID);
  });
});
