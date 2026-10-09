// Feature grants (second-user design §3.1, P0-a1): featureEnabled asks the database once per
// user+feature per minute and fails closed on every error. Nothing in the routes uses it yet.
import { beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { FEATURE_CACHE_TTL_MS, __resetFeatureCache, featureEnabled } from '../app/api/lib/auth/feature-grant.js';

const user = randomUUID(), other = randomUUID();
const db = replies => ({ rpc: vi.fn(async (name, params) => {
  const reply = typeof replies === 'function' ? replies(name, params) : replies;
  if (reply instanceof Error) throw reply;
  return reply;
}) });

beforeEach(() => __resetFeatureCache());

it('calls has_feature with the user and feature and caches the answer per user+feature', async () => {
  const x = db({ data: true, error: null });
  expect(await featureEnabled(x, user, 'knowledge_reader')).toBe(true);
  expect(await featureEnabled(x, user, 'knowledge_reader')).toBe(true);
  expect(x.rpc).toHaveBeenCalledTimes(1);
  expect(x.rpc).toHaveBeenCalledWith('has_feature', { p_user: user, p_feature: 'knowledge_reader' });
  await featureEnabled(x, user, 'translate');
  await featureEnabled(x, other, 'knowledge_reader');
  expect(x.rpc).toHaveBeenCalledTimes(3);
});

it('caches a negative answer too, and expires both after 60 seconds', async () => {
  let t = 1_000_000;
  const now = () => t;
  const x = db({ data: false, error: null });
  expect(FEATURE_CACHE_TTL_MS).toBe(60_000);
  expect(await featureEnabled(x, user, 'translate', { now })).toBe(false);
  t += FEATURE_CACHE_TTL_MS - 1;
  expect(await featureEnabled(x, user, 'translate', { now })).toBe(false);
  expect(x.rpc).toHaveBeenCalledTimes(1);
  t += 1;
  x.rpc.mockResolvedValueOnce({ data: true, error: null });
  expect(await featureEnabled(x, user, 'translate', { now })).toBe(true);
  expect(x.rpc).toHaveBeenCalledTimes(2);
});

it('fails closed on database errors, thrown errors and non-boolean data, without caching the failure', async () => {
  const failing = db({ data: null, error: { message: 'boom' } });
  expect(await featureEnabled(failing, user, 'translate')).toBe(false);
  expect(await featureEnabled(failing, user, 'translate')).toBe(false);
  expect(failing.rpc).toHaveBeenCalledTimes(2);
  const throwing = db(new Error('network'));
  expect(await featureEnabled(throwing, user, 'translate')).toBe(false);
  expect(await featureEnabled(db({ data: 'true', error: null }), user, 'translate')).toBe(false);
  expect(await featureEnabled(db({ data: null, error: null }), user, 'translate')).toBe(false);
  expect(await featureEnabled(db({ data: 1, error: null }), user, 'translate')).toBe(false);
  expect(await featureEnabled(null, user, 'translate')).toBe(false);
});

it('never sends malformed users or feature names to the database', async () => {
  const x = db({ data: true, error: null });
  for (const bad of [null, undefined, '', 'owner', `${user} `, 42]) expect(await featureEnabled(x, bad, 'translate')).toBe(false);
  for (const bad of [null, '', 'x', '3d', '_x', 'Knowledge-Reader', 'knowledge reader', 'a'.repeat(41), 'has_feature; drop']) {
    expect(await featureEnabled(x, user, bad)).toBe(false);
  }
  expect(x.rpc).not.toHaveBeenCalled();
  expect(await featureEnabled(x, user, 'pa_shell_v3')).toBe(true);
  expect(x.rpc).toHaveBeenCalledWith('has_feature', { p_user: user, p_feature: 'pa_shell_v3' });
});

it('__resetFeatureCache forgets everything', async () => {
  const x = db({ data: true, error: null });
  await featureEnabled(x, user, 'translate');
  __resetFeatureCache();
  await featureEnabled(x, user, 'translate');
  expect(x.rpc).toHaveBeenCalledTimes(2);
});
