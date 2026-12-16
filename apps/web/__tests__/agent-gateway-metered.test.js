import { describe, expect, it } from 'vitest';
import { StormEvidence } from '../scripts/load/storm-evidence.js';
import { makeGateway } from './helpers/agent-gateway-harness.js';
import { A, TOKEN_A, goalWire, principalA, rpcCalls } from './helpers/agent-gateway-fixtures.js';

function metered(reply, options = {}) {
  const gw = makeGateway({ replies: { agent_metered_call: reply }, ...options });
  gw.deps.metered = true;
  return gw;
}
const args = { text: 'metered', idempotency_key: 'one' };

describe('MCP metered operations', () => {
  it('preserves scope, feature and validation refusals without spending quota', async () => {
    const gw = metered(null);
    const tool = 'pa.goals.create';
    expect((await gw.call({ ...principalA(), scopes: [] }, tool, args)).code).toBe('SCOPE_REQUIRED');
    expect((await gw.call(principalA(), tool, {})).code).toBe('INVALID_INPUT');
    gw.granted.clear();
    expect((await gw.call(principalA(), tool, {})).code).toBe('FEATURE_NOT_GRANTED');
    expect(rpcCalls(gw.db, 'agent_metered_call')).toHaveLength(0);
  });
  it('combines the quota and canonical write without a second debit or raw write', async () => {
    const gw = metered({ ok: true, result: { ok: true, goal: goalWire() } });
    expect((await gw.call(principalA(), 'pa.goals.create', args)).ok).toBe(true);
    expect(rpcCalls(gw.db, 'agent_metered_call')).toMatchObject([{
      p_user: A, p_token: TOKEN_A, p_limit: 30, p_op: 'agent_goal_create',
      p_args: { p_key: 'one', p_text: 'metered', p_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    }]);
    expect(rpcCalls(gw.db, 'agent_rate_take')).toHaveLength(0);
    expect(rpcCalls(gw.db, 'agent_goal_create')).toHaveLength(0);
    await gw.flush();
    expect(rpcCalls(gw.db, 'agent_call_observe')).toHaveLength(1);
  });
  it.each([
    [null, 'TEMPORARILY_UNAVAILABLE'],
    [{ ok: true }, 'TEMPORARILY_UNAVAILABLE'],
    [{ ok: false, code: 'RATE_LIMITED' }, 'TEMPORARILY_UNAVAILABLE'],
    [{ ok: false, code: 'RATE_LIMITED', retry_after_s: 10 }, 'RATE_LIMITED'],
    [{ ok: false, sqlstate: '40001' }, 'IDEMPOTENCY_PENDING'],
    [{ ok: true, result: { ok: false, code: 'IDEMPOTENCY_MISMATCH' } }, 'IDEMPOTENCY_MISMATCH'],
  ])('fails closed without retrying the write on %j', async (reply, code) => {
    const gw = metered(reply);
    expect((await gw.call(principalA(), 'pa.goals.create', args)).code).toBe(code);
    expect(rpcCalls(gw.db, 'agent_goal_create')).toHaveLength(0);
  });
  it('never starts capture on a refused epoch lookup', async () => {
    const gw = metered({ ok: false, code: 'RATE_LIMITED', retry_after_s: 30 });
    const out = await gw.call(principalA(), 'pa.knowledge.save', { type: 'text', content: 'test', idempotency_key: 'one' });
    expect(out).toMatchObject({ code: 'RATE_LIMITED', retry_after_s: 30 });
    expect(gw.services.buildLegacyCaptureInput).not.toHaveBeenCalled();
    expect(rpcCalls(gw.db, 'agent_capture')).toHaveLength(0);
  });
});

describe('same-key storm evidence', () => {
  const success = id => ({ ok: true, result: { goal: { id } } });
  it('recovers a lost reply, counts distinct IDs, and stops retrying on proof', () => {
    const state = new StormEvidence();
    expect(state.observe({ code: 'HTTP_0' })).toBe('HTTP_0');
    expect(state.shouldRetry(0)).toBe(true);
    state.observe(success('a'));
    state.observe(success('a'));
    expect(state.ids.size).toBe(1);
    expect(state.shouldRetry(1)).toBe(false);
    state.observe(success('b'));
    expect(state.ids.size).toBe(2);
  });
  it('bounds retries and keeps unresolved groups separate from duplicates', () => {
    const state = new StormEvidence();
    state.observe({ code: 'IDEMPOTENCY_PENDING' });
    expect(state.shouldRetry(4)).toBe(true);
    expect(state.shouldRetry(5)).toBe(false);
    expect(state.ids.size).toBe(0);
    state.observe({ code: 'RATE_LIMITED' });
    expect(state.shouldRetry(0)).toBe(false);
  });
});
