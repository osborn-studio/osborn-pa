// __tests__/life-canonical-flag.test.js
// Phase C prep — verify the new /api/life/goals and /api/life/calendar
// routes correctly stay disabled until LOCAL_FIRST_CANONICAL=enabled.
//
// We don't talk to Supabase in these tests; the disabled path returns
// 503 before any DB call, so we can run the route handlers directly with
// a mocked auth header.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  isCanonicalEnabled,
  canonicalDisabledResponse,
  CANONICAL_FLAG_ENV,
} from '../app/api/life/_canonical-flag.js';

let saved;
beforeEach(() => {
  saved = process.env[CANONICAL_FLAG_ENV];
  delete process.env[CANONICAL_FLAG_ENV];
  process.env.INTEGRATION_TOKEN = 'test-token';
});

afterEach(() => {
  if (saved === undefined) delete process.env[CANONICAL_FLAG_ENV];
  else process.env[CANONICAL_FLAG_ENV] = saved;
});

describe('isCanonicalEnabled', () => {
  it('returns false when env var is unset', () => {
    expect(isCanonicalEnabled()).toBe(false);
  });
  it('returns false when env var is anything other than "enabled"', () => {
    process.env[CANONICAL_FLAG_ENV] = 'true';
    expect(isCanonicalEnabled()).toBe(false);
    process.env[CANONICAL_FLAG_ENV] = '1';
    expect(isCanonicalEnabled()).toBe(false);
    process.env[CANONICAL_FLAG_ENV] = '';
    expect(isCanonicalEnabled()).toBe(false);
  });
  it('returns true only on the exact string "enabled"', () => {
    process.env[CANONICAL_FLAG_ENV] = 'enabled';
    expect(isCanonicalEnabled()).toBe(true);
  });
});

describe('canonicalDisabledResponse', () => {
  it('returns a 503 with a clear pointer to the migration + flag', async () => {
    const res = canonicalDisabledResponse();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe('canonical_disabled');
    expect(body.message).toMatch(/migration/i);
    expect(body.message).toMatch(/LOCAL_FIRST_CANONICAL/);
    expect(body.docs).toContain('16_LOCAL_FIRST_ARCHITECTURE');
  });
});

describe('/api/life/goals (flag off)', () => {
  it('GET returns 503 when flag disabled', async () => {
    const { GET } = await import('../app/api/life/goals/route.js');
    const req = new Request('http://localhost/api/life/goals', {
      headers: { Authorization: 'Bearer test-token' },
    });
    const res = await GET(req);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe('canonical_disabled');
  });

  it('GET returns 401 without Bearer token (auth runs first)', async () => {
    const { GET } = await import('../app/api/life/goals/route.js');
    const req = new Request('http://localhost/api/life/goals');
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it('PATCH without id returns 400 only after passing auth + flag — so flag-off short-circuits', async () => {
    const { PATCH } = await import('../app/api/life/goals/route.js');
    const req = new Request('http://localhost/api/life/goals', {
      method: 'PATCH',
      headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ done: true }),
    });
    const res = await PATCH(req);
    expect(res.status).toBe(503); // flag off short-circuits before id check
  });
});

describe('/api/life/calendar (flag off)', () => {
  it('GET returns 503 when flag disabled', async () => {
    const { GET } = await import('../app/api/life/calendar/route.js');
    const req = new Request('http://localhost/api/life/calendar?from=2026-05-09&to=2026-05-15', {
      headers: { Authorization: 'Bearer test-token' },
    });
    const res = await GET(req);
    expect(res.status).toBe(503);
  });

  it('POST returns 503 when flag disabled', async () => {
    const { POST } = await import('../app/api/life/calendar/route.js');
    const req = new Request('http://localhost/api/life/calendar', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x', date: '2026-05-10' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
  });
});
