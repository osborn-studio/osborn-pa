// Shared fixtures for the agent gateway tests: two synthetic users with their own agent tokens, a recording fake database,
// and wire-format samples. Everything is generated here; nothing is a real credential.
import { randomBytes, randomUUID } from 'node:crypto';
import { vi } from 'vitest';

export const A = '11111111-1111-4111-8111-111111111111';
export const B = '22222222-2222-4222-8222-222222222222';
export const TOKEN_A = '33333333-3333-4333-8333-333333333333';
export const TOKEN_B = '44444444-4444-4444-8444-444444444444';
export const GOAL_ID = '55555555-5555-4555-8555-555555555555';
export const EVENT_ID = '66666666-6666-4666-8666-666666666666';
export const ITEM_ID = '77777777-7777-4777-8777-777777777777';
export const CANON_ID = '88888888-8888-4888-8888-888888888888';
export const GRAIN_ID = '99999999-9999-4999-8999-999999999999';
export const ALL_SCOPES = ['knowledge:read', 'knowledge:capture', 'life:read', 'life:write'];
export const FUTURE = '2030-01-01T00:00:00Z';
export const NOW = new Date('2026-10-23T03:00:00.000Z');

export const principalFor = (userId, tokenId, scopes = ALL_SCOPES) => ({ ok: true, userId, tokenId, scopes, expiresAt: FUTURE });
export const principalA = (scopes) => principalFor(A, TOKEN_A, scopes);
export const principalB = (scopes) => principalFor(B, TOKEN_B, scopes);

/** A fresh 43-char base64url token (the shape isTokenShape accepts). */
export const newToken = () => randomBytes(32).toString('base64url');

export const goalWire = (over = {}) => ({
  id: GOAL_ID, text: 'Ship the gateway', column: 'this_week', done: false, doneAt: null, archived: false, archivedAt: null, status: 'todo', note: 'a note',
  targetDate: '2026-10-28', dueAt: '2026-10-28T09:00:00+00:00', timezone: 'Asia/Shanghai', rolloverPolicy: 'automatic', priorityScore: 3, priorityReason: null,
  pinnedPriority: false, parentGoalId: null, scheduledAt: null, startAt: null, endAt: null, color: null, createdAt: '2026-10-01T00:00:00.123456+00:00',
  updatedAt: '2026-10-22T08:15:30.123456+00:00', notionPageId: 'secret-notion-id', ...over,
});

export const eventWire = (over = {}) => ({
  id: EVENT_ID, title: 'Gateway work', date: '2026-10-24', timeStart: '09:00', timeEnd: '10:00', category: 'work', done: false, notes: 'private notes', status: 'scheduled',
  timezone: 'Asia/Shanghai', notionPageId: 'secret-notion-id', createdAt: '2026-10-22T00:00:00+00:00', updatedAt: '2026-10-22T08:15:30.654321+00:00', ...over,
});

export const hitRow = (over = {}) => ({
  grainId: GRAIN_ID, contentItemId: ITEM_ID, ordinal: 2, kind: 'claim', text: 'A passage about gateways.', quote: 'secret quote', rank: 0.42,
  item: { title: 'Gateway article', url: 'https://example.org/a', canonicalId: CANON_ID }, ...over,
});

export const captureReply = (over = {}) => ({
  ok: true, status: 'queued', item_id: ITEM_ID, canonical_id: CANON_ID, canonical_url: 'https://example.org/a', canonical_path: 'Knowledge/a.md', title: 'Saved',
  saved_at: '2026-10-23T03:00:00+00:00', deep_links: { web_reader: `/knowledge/reader?item=${ITEM_ID}`, source_url: 'https://example.org/a' },
  materialization: { status: 'pending', sync_status: 'queued' }, ...over,
});

/**
 * A recording fake of the service-role Supabase client. `rpc` answers from `replies` (name -> value or (params) => value);
 * `from()` records the table and every chained operation so a test can prove what was (not) written.
 */
export function makeDb(replies = {}) {
  const calls = { rpc: [], ops: [] };
  const defaults = {
    agent_rate_take: () => ({ ok: true, count: 1, limit: 120, remaining: 119 }),
    agent_call_observe: () => ({ ok: true }),
  };
  const db = {
    calls,
    rpc: vi.fn(async (name, params) => {
      calls.rpc.push([name, params]);
      const reply = Object.hasOwn(replies, name) ? replies[name] : defaults[name];
      const value = typeof reply === 'function' ? await reply(params) : reply;
      if (value && value.__error) return { data: null, error: value.__error };
      return { data: value ?? null, error: null };
    }),
    from(table) {
      const rows = replies.__tables?.[table] ?? [];
      const record = op => (...args) => { calls.ops.push([table, op, ...args]); return builder; };
      const builder = {
        select: record('select'), insert: record('insert'), update: record('update'), upsert: record('upsert'), delete: record('delete'),
        eq: record('eq'), in: record('in'), order: record('order'), limit: record('limit'), maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        single: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve) => resolve({ data: rows, error: null }),
      };
      return builder;
    },
  };
  return db;
}

export const rpcCalls = (db, name) => db.calls.rpc.filter(([n]) => n === name).map(([, p]) => p);
export const newId = () => randomUUID();
