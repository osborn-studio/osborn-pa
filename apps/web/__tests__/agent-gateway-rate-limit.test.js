// Fixed-window quotas (spec §4.3) as the gateway applies them.
import { describe, expect, it } from 'vitest';
import { RATE_LIMITS, takeRate, windowStart } from '../app/api/lib/agent-gateway/rate-limit.js';
import { A, TOKEN_A, makeDb, principalA, rpcCalls } from './helpers/agent-gateway-fixtures.js';
import { makeGateway } from './helpers/agent-gateway-harness.js';

describe('window alignment', () => {
  it('read / write windows start on the UTC minute, search_day on the UTC day', () => {
    const at = new Date('2026-10-23T03:07:42.987Z');
    expect(windowStart('read', at).toISOString()).toBe('2026-10-23T03:07:00.000Z');
    expect(windowStart('write', at).toISOString()).toBe('2026-10-23T03:07:00.000Z');
    expect(windowStart('search_day', at).toISOString()).toBe('2026-10-23T00:00:00.000Z');
  });
  it('rolls at the boundary', () => {
    expect(windowStart('read', new Date('2026-10-23T03:07:59.999Z')).toISOString()).toBe('2026-10-23T03:07:00.000Z');
    expect(windowStart('read', new Date('2026-10-23T03:08:00.000Z')).toISOString()).toBe('2026-10-23T03:08:00.000Z');
    expect(windowStart('search_day', new Date('2026-10-23T23:59:59.999Z')).toISOString()).toBe('2026-10-23T00:00:00.000Z');
    expect(windowStart('search_day', new Date('2026-10-24T00:00:00.000Z')).toISOString()).toBe('2026-10-24T00:00:00.000Z');
  });
  it('the quotas are the spec constants', () => {
    expect([RATE_LIMITS.read.limit, RATE_LIMITS.write.limit, RATE_LIMITS.search_day.limit]).toEqual([120, 30, 2000]);
  });
});

describe('takeRate', () => {
  const take = (replies, cls = 'read') => { const db = makeDb(replies); return takeRate(db, principalA(), cls, new Date('2026-10-23T03:07:42Z')).then(() => ({ db }), error => ({ db, error })); };
  it('passes user, token, class, the aligned window and the limit', async () => {
    const { db, error } = await take({ agent_rate_take: { ok: true } }, 'write');
    expect(error).toBeUndefined();
    expect(rpcCalls(db, 'agent_rate_take')).toEqual([{ p_user: A, p_token: TOKEN_A, p_class: 'write', p_window_start: '2026-10-23T03:07:00.000Z', p_limit: 30 }]);
  });
  it('maps a spent window to RATE_LIMITED with retry_after_s', async () => {
    const { error } = await take({ agent_rate_take: { ok: false, code: 'RATE_LIMITED', retry_after_s: 17, count: 121, limit: 120 } });
    expect([error.code, error.status, error.retry_after_s]).toEqual(['RATE_LIMITED', 429, 17]);
  });
  it.each([
    ['an RPC error', { agent_rate_take: { __error: { code: '57014', message: 'timeout' } } }],
    ['an RPC that throws', { agent_rate_take: () => { throw new Error('socket'); } }],
    ['an empty answer', { agent_rate_take: null }],
    ['an unexpected refusal', { agent_rate_take: { ok: false, code: 'SOMETHING' } }],
    ['a refusal without retry_after_s', { agent_rate_take: { ok: false, code: 'RATE_LIMITED' } }],
    ['an INVALID_INPUT raise', { agent_rate_take: { __error: { code: '22023', message: 'INVALID_INPUT' } } }],
  ])('fails closed on %s', async (_label, replies) => {
    const { error } = await take(replies);
    expect([error.code, error.status]).toEqual(['TEMPORARILY_UNAVAILABLE', 503]);
  });
});

describe('through invokeTool', () => {
  it('a spent quota answers 429 + retry_after_s, never runs the handler, and is audited', async () => {
    const gw = makeGateway({ replies: { agent_rate_take: { ok: false, code: 'RATE_LIMITED', retry_after_s: 9 } } });
    const out = await gw.call(principalA(), 'pa.goals.list', {});
    await gw.flush();
    expect(out).toMatchObject({ ok: false, code: 'RATE_LIMITED', status: 429, retry_after_s: 9 });
    expect(gw.services.listGoalsReadOnly).not.toHaveBeenCalled();
    expect(rpcCalls(gw.db, 'agent_call_observe')[0]).toMatchObject({ p_ok: false, p_code: 'RATE_LIMITED' });
  });
  it('a write that is rate limited never reaches its RPC', async () => {
    const gw = makeGateway({ replies: { agent_rate_take: { ok: false, code: 'RATE_LIMITED', retry_after_s: 4 } } });
    const out = await gw.call(principalA(), 'pa.goals.create', { text: 'x', idempotency_key: 'k' });
    expect(out.code).toBe('RATE_LIMITED');
    expect(rpcCalls(gw.db, 'agent_goal_create')).toEqual([]);
  });
  it('an unavailable limiter blocks every tool (fail closed), reads included', async () => {
    const gw = makeGateway({ replies: { agent_rate_take: () => { throw new Error('down'); } } });
    for (const [name, args] of [['pa.whoami', {}], ['pa.goals.list', {}], ['pa.knowledge.search', { q: 'x' }], ['pa.goals.create', { text: 'x', idempotency_key: 'k' }]]) {
      expect((await gw.call(principalA(), name, args)).code).toBe('TEMPORARILY_UNAVAILABLE');
    }
    expect(gw.services.listGoalsReadOnly).not.toHaveBeenCalled();
    expect(gw.services.searchGrains).not.toHaveBeenCalled();
  });
  it('search takes the per-minute read quota and the per-day search quota, day window aligned', async () => {
    const gw = makeGateway();
    await gw.call(principalA(), 'pa.knowledge.search', { q: 'x' });
    expect(rpcCalls(gw.db, 'agent_rate_take')).toEqual([
      { p_user: A, p_token: TOKEN_A, p_class: 'read', p_window_start: '2026-10-23T03:00:00.000Z', p_limit: 120 },
      { p_user: A, p_token: TOKEN_A, p_class: 'search_day', p_window_start: '2026-10-23T00:00:00.000Z', p_limit: 2000 },
    ]);
  });
  it('a spent search_day quota stops the search', async () => {
    const gw = makeGateway({ replies: { agent_rate_take: p => (p.p_class === 'search_day' ? { ok: false, code: 'RATE_LIMITED', retry_after_s: 3600 } : { ok: true }) } });
    const out = await gw.call(principalA(), 'pa.knowledge.search', { q: 'x' });
    expect([out.code, out.retry_after_s]).toEqual(['RATE_LIMITED', 3600]);
    expect(gw.services.searchGrains).not.toHaveBeenCalled();
  });
});
