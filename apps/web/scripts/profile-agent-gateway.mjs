// Local PostgreSQL + PostgREST. Record operation names only, never headers, query strings or payloads.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDatabase, q } from './trust-boundary/lib/pg.mjs';
import { startLocalSupabase } from './trust-boundary/lib/supabase-local.mjs';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';

const metered = !process.argv.includes('--standalone');
const database = await createDatabase(new URL('../../../', import.meta.url).pathname);
const originalFetch = globalThis.fetch;
let local;
try {
  const uid = randomUUID();
  database.sql(`INSERT INTO auth.users(id,email) VALUES (${q(uid)}, 'profile@synthetic.test');
    INSERT INTO public.knowledge_capture_account(user_id,capture_epoch) VALUES (${q(uid)},1) ON CONFLICT DO NOTHING;
    INSERT INTO public.feature_grant(user_id,feature) SELECT ${q(uid)}, unnest(ARRAY['life_completion','knowledge_capture','knowledge_reader']) ON CONFLICT DO NOTHING;`);
  const { token } = database.asUserJson(uid, 'authenticated', `SELECT public.issue_api_token('agent','profile',
    ARRAY['life:read','life:write','knowledge:read','knowledge:capture'],3600)`);
  assert.ok(token);
  local = await startLocalSupabase({ database: database.name });
  Object.assign(process.env, { SUPABASE_URL: local.url, SUPABASE_SERVICE_ROLE_KEY: local.serviceKey, SUPABASE_ANON_KEY: local.anonKey });
  const trace = [];
  globalThis.fetch = (input, options) => {
    const url = new URL(input.url ?? input);
    assert.equal(url.origin, new URL(local.url).origin);
    trace.push(url.pathname.split('/').pop());
    return originalFetch(input, options);
  };
  const { handleMcp } = await import('../app/api/lib/agent-gateway/mcp.js');
  async function measure(name, args, cache) {
    const deferred = [];
    trace.length = 0;
    const request = new Request('https://profile.invalid/api/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name, arguments: args } }),
    });
    const response = await handleMcp(request, { invoke: { metered, schedule: fn => deferred.push(fn) } });
    const { result } = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result?.isError, false, name);
    const foreground = trace.splice(0);
    assert.equal(foreground[0], 'resolve_api_token');
    if (metered && name !== 'pa.whoami') {
      assert.deepEqual(foreground.slice(1), [
        ...(cache === 'cold' ? ['has_feature'] : []), 'agent_metered_call',
        ...(name === 'pa.knowledge.save' ? ['agent_capture'] : []),
      ]);
    }
    for (const fn of deferred) await fn();
    assert.deepEqual(trace, ['agent_call_observe']);
    console.log(name, cache, foreground.length, foreground.join(' -> '), '+', trace.join(','));
    return result.structuredContent;
  }
  async function pair(name, args = {}) {
    __resetFeatureCache();
    const first = await measure(name, args, 'cold');
    const next = await measure(name, args, 'warm');
    if (args.idempotency_key) assert.deepEqual(next, first);
    return first;
  }
  const { goal } = await pair('pa.goals.create', { text: 'Profile', idempotency_key: 'create' });
  await pair('pa.goals.list');
  await pair('pa.priorities.today');
  const date = '2026-12-20';
  await pair('pa.schedule.list', { date });
  const { event } = await pair('pa.schedule.place', { date, goal_id: goal.id, time_start: '09:00', idempotency_key: 'place' });
  await pair('pa.schedule.list', { date });
  await pair('pa.schedule.move', { event_id: event.id, date: '2026-12-21', if_unmodified_since: event.updated_at, idempotency_key: 'move' });
  const updated = await pair('pa.goals.update', { goal_id: goal.id, text: 'Updated', if_unmodified_since: goal.updated_at, idempotency_key: 'update' });
  await pair('pa.goals.complete', { goal_id: goal.id, done: true, if_unmodified_since: updated.goal.updated_at, idempotency_key: 'complete' });
  await pair('pa.knowledge.search', { q: 'profile' });
  await pair('pa.knowledge.save', { type: 'text', content: 'Synthetic profile', idempotency_key: 'capture' });
  await pair('pa.whoami');
} finally {
  globalThis.fetch = originalFetch;
  try { await local?.stop(); } finally { database.drop(); }
}
