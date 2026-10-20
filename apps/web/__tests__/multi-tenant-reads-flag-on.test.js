// __tests__/multi-tenant-reads-flag-on.test.js
// PR4 flag-ON e2e (blueprint v2 §18) — with MULTI_TENANT_READS=on and a
// resolved user (INBOX_TOKEN → owner), every scoped route must send a
// `user_id` filter down to Supabase on read. This is the integration
// counterpart to the per-service scope tests: it proves the route
// handlers actually call buildScope + applyReadScope end-to-end, so the
// coordinated flip (RLS on + flag on) will not accidentally return
// empty sets from a route that skipped scoping.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const INBOX_TOKEN = 'test-inbox-token';
const INTEGRATION_TOKEN = 'test-integration-token';

// A minimal chainable stub that records every .eq() call across every
// query built off the same "from" chain, so nested queries (e.g.
// knowledge-list's tag/folder helper queries) all get inspected.
function makeSupabaseSpy(rows = []) {
  const eqCalls = [];
  const builder = {
    select() { return builder; },
    abortSignal() { return builder; },
    order() { return builder; },
    range() { return builder; },
    limit() { return builder; },
    like() { return builder; },
    ilike() { return builder; },
    contains() { return builder; },
    is() { return builder; },
    not() { return builder; },
    gte() { return builder; },
    lte() { return builder; },
    insert() { return builder; },
    update() { return builder; },
    delete() { return builder; },
    upsert() { return builder; },
    eq(col, val) { eqCalls.push([col, val]); return builder; },
    single() { return Promise.resolve({ data: rows[0] ?? null, error: null, count: rows.length }); },
    maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null, count: rows.length }); },
    then(resolve) { return resolve({ data: rows, error: null, count: rows.length }); },
  };
  const sb = { from() { return builder; } };
  return { sb, eqCalls };
}

let spy;
vi.mock('../app/api/lib/knowledge/supabase.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getSupabase: () => spy.sb,
    // P0-b2: knowledge-list is behind the knowledge_reader grant; the owner holds it.
    getServiceSupabase: () => ({ rpc: async (name) => (name === 'has_feature' ? { data: true, error: null } : { data: null, error: { message: 'unexpected' } }) }),
  };
});

// Prevent the resolve-user Supabase session lookup from touching the
// server-cookie helper (there is no request context in unit tests).
vi.mock('../lib/supabase/server.js', () => ({
  getServerSupabase: async () => ({
    auth: { getUser: async () => ({ data: { user: null } }) },
  }),
}));

function bearerGet(url) {
  return new Request(url, {
    method: 'GET',
    headers: { authorization: `Bearer ${INTEGRATION_TOKEN}` },
  });
}

const prevEnv = {};
beforeEach(() => {
  prevEnv.MULTI_TENANT_READS = process.env.MULTI_TENANT_READS;
  prevEnv.INBOX_TOKEN = process.env.INBOX_TOKEN;
  prevEnv.INTEGRATION_TOKEN = process.env.INTEGRATION_TOKEN;
  prevEnv.OWNER_USER_ID = process.env.OWNER_USER_ID;
  prevEnv.LOCAL_FIRST_CANONICAL = process.env.LOCAL_FIRST_CANONICAL;
  process.env.MULTI_TENANT_READS = 'on';
  process.env.INBOX_TOKEN = INBOX_TOKEN;
  process.env.INTEGRATION_TOKEN = INTEGRATION_TOKEN;
  process.env.OWNER_USER_ID = OWNER;
  process.env.LOCAL_FIRST_CANONICAL = 'enabled';
  spy = makeSupabaseSpy([]);
});

afterEach(() => {
  for (const k of Object.keys(prevEnv)) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
  vi.resetModules();
});

describe('flag-ON reaches Supabase as user_id filter', () => {
  it('knowledge-list applies .eq("user_id", OWNER)', async () => {
    const { GET } = await import('../app/api/knowledge-list/route.js');
    const res = await GET(bearerGet('http://localhost/api/knowledge-list?page=1&limit=5'));
    expect(res.status).toBe(200);
    expect(spy.eqCalls).toContainEqual(['user_id', OWNER]);
  });

  it('notion-schedule GET applies .eq("user_id", OWNER)', async () => {
    const { GET } = await import('../app/api/notion-schedule/route.js');
    await GET(bearerGet('http://localhost/api/notion-schedule?date=2026-07-03'));
    expect(spy.eqCalls).toContainEqual(['user_id', OWNER]);
  });
});

describe('the retired flag no longer turns scoping off (P0-b2)', () => {
  it('knowledge-list still filters by user_id when MULTI_TENANT_READS is off', async () => {
    process.env.MULTI_TENANT_READS = 'off';
    const { GET } = await import('../app/api/knowledge-list/route.js');
    const res = await GET(bearerGet('http://localhost/api/knowledge-list?page=1&limit=5'));
    expect(res.status).toBe(200);
    expect(spy.eqCalls).toContainEqual(['user_id', OWNER]);
  });
});
