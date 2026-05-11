// __tests__/powersync-token.test.js
// Phase E-4 — verify the /api/powersync-token endpoint:
//   * returns 401 without a valid session cookie or INBOX_TOKEN
//   * returns 503 when SUPABASE_JWT_SECRET or NEXT_PUBLIC_POWERSYNC_URL is missing
//   * returns a valid JWT signed with SUPABASE_JWT_SECRET on success
//
// The route is pure Node code with no Supabase round-trips, so we can
// invoke the handler directly with a synthesised Request.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jwtVerify } from 'jose';
import { GET } from '../app/api/powersync-token/route.js';

const TEST_SECRET = 'phase-e-test-secret-32-chars-min!';
const TEST_ENDPOINT = 'https://test-instance.powersync.journeyapps.com';
const TEST_SUPABASE_URL = 'https://pmdexudremfmsanuvnze.supabase.co';
const TEST_INBOX_TOKEN = 'test-inbox-bearer';

let saved;

beforeEach(() => {
  saved = {
    SUPABASE_JWT_SECRET: process.env.SUPABASE_JWT_SECRET,
    NEXT_PUBLIC_POWERSYNC_URL: process.env.NEXT_PUBLIC_POWERSYNC_URL,
    SUPABASE_URL: process.env.SUPABASE_URL,
    INBOX_TOKEN: process.env.INBOX_TOKEN,
  };
  process.env.SUPABASE_JWT_SECRET = TEST_SECRET;
  process.env.NEXT_PUBLIC_POWERSYNC_URL = TEST_ENDPOINT;
  process.env.SUPABASE_URL = TEST_SUPABASE_URL;
  process.env.INBOX_TOKEN = TEST_INBOX_TOKEN;
});

afterEach(() => {
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function buildRequest({ cookie, bearer } = {}) {
  const headers = new Headers();
  if (cookie) headers.set('cookie', cookie);
  if (bearer) headers.set('authorization', `Bearer ${bearer}`);
  return new Request('http://localhost/api/powersync-token', { method: 'GET', headers });
}

describe('GET /api/powersync-token', () => {
  it('returns 401 without auth', async () => {
    const res = await GET(buildRequest());
    expect(res.status).toBe(401);
  });

  it('accepts humaner_session cookie', async () => {
    const res = await GET(buildRequest({ cookie: 'humaner_session=abc123; other=1' }));
    expect(res.status).toBe(200);
  });

  it('accepts INBOX_TOKEN bearer', async () => {
    const res = await GET(buildRequest({ bearer: TEST_INBOX_TOKEN }));
    expect(res.status).toBe(200);
  });

  it('rejects wrong bearer', async () => {
    const res = await GET(buildRequest({ bearer: 'nope' }));
    expect(res.status).toBe(401);
  });

  it('returns 503 when SUPABASE_JWT_SECRET is missing', async () => {
    delete process.env.SUPABASE_JWT_SECRET;
    const res = await GET(buildRequest({ bearer: TEST_INBOX_TOKEN }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe('powersync_not_configured');
  });

  it('returns 503 when NEXT_PUBLIC_POWERSYNC_URL is missing', async () => {
    delete process.env.NEXT_PUBLIC_POWERSYNC_URL;
    const res = await GET(buildRequest({ bearer: TEST_INBOX_TOKEN }));
    expect(res.status).toBe(503);
  });

  it('returns a JWT verifiable with the shared secret', async () => {
    const res = await GET(buildRequest({ bearer: TEST_INBOX_TOKEN }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.endpoint).toBe(TEST_ENDPOINT);
    expect(body.user_id).toBe('osborn');
    expect(typeof body.token).toBe('string');

    const secret = new TextEncoder().encode(TEST_SECRET);
    const { payload } = await jwtVerify(body.token, secret, {
      issuer: `${TEST_SUPABASE_URL}/auth/v1`,
      audience: 'authenticated',
    });
    expect(payload.sub).toBe('osborn');
    expect(payload.role).toBe('authenticated');
    expect(typeof payload.exp).toBe('number');
    expect(typeof payload.iat).toBe('number');
    expect(payload.exp - payload.iat).toBeGreaterThan(0);
  });

  it('sets no-store cache header on success', async () => {
    const res = await GET(buildRequest({ bearer: TEST_INBOX_TOKEN }));
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });
});
