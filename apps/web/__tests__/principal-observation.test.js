// Principal observation (second-user design §3.2, plan P0-b1 §3): every owner fallback and every
// legacy credential hit is recorded asynchronously, best effort, one row per (route, provenance)
// per minute, with only the route path, method, provenance and two booleans — never a user id,
// token or body. A failing write is one content-free log line and never reaches the response.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  OBSERVATION_THROTTLE_MS, OBSERVED_PROVENANCES, __setPrincipalObservationForTests, observationRow, observePrincipal,
} from '../app/api/lib/auth/principal-observation.js';

const req = ({ url = 'https://osbornpa.com/api/knowledge-list?page=2&secret=cron-secret', method = 'GET', headers = {} } = {}) => {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { url, method, headers: { get: (k) => map.get(k.toLowerCase()) ?? null } };
};
let sink, scheduled, t;
beforeEach(() => {
  t = 1_000_000;
  scheduled = [];
  sink = vi.fn(async () => {});
  __setPrincipalObservationForTests({ sink, schedule: (fn) => { scheduled.push(fn); }, now: () => t });
});
// Back to the unit-test default from __tests__/setup/llm-config.js (writes discarded).
afterEach(() => { __setPrincipalObservationForTests({ sink: async () => {}, schedule: () => {} }); vi.restoreAllMocks(); });
const flush = async () => { while (scheduled.length) await scheduled.shift()(); };

it('records only the route path, method, provenance and the two booleans', async () => {
  expect(observePrincipal(req({ headers: { authorization: 'Bearer inbox-secret-token', cookie: 'sb=1' } }), 'legacy_inbox')).toBe(true);
  await flush();
  expect(sink).toHaveBeenCalledTimes(1);
  expect(sink).toHaveBeenCalledWith({ route: '/api/knowledge-list', method: 'GET', provenance: 'legacy_inbox', had_bearer: true, had_cookie: true });
  expect(JSON.stringify(sink.mock.calls)).not.toMatch(/secret|page=2|sb=1/);
});

it('reports absent bearer and cookie as false and uppercases the method', async () => {
  observePrincipal(req({ method: 'post' }), 'legacy_cron');
  await flush();
  expect(sink).toHaveBeenCalledWith({ route: '/api/knowledge-list', method: 'POST', provenance: 'legacy_cron', had_bearer: false, had_cookie: false });
});

it('writes at most one row per (route, provenance) per minute, per process', async () => {
  const r = req();
  expect(observePrincipal(r, 'legacy_cron')).toBe(true);
  expect(observePrincipal(r, 'legacy_cron')).toBe(false);
  expect(observePrincipal(r, 'legacy_inbox')).toBe(true);
  expect(observePrincipal(req({ url: 'https://osbornpa.com/api/other' }), 'legacy_cron')).toBe(true);
  t += OBSERVATION_THROTTLE_MS - 1;
  expect(observePrincipal(r, 'legacy_cron')).toBe(false);
  t += 1;
  expect(observePrincipal(r, 'legacy_cron')).toBe(true);
  await flush();
  expect(sink).toHaveBeenCalledTimes(4);
  expect(OBSERVATION_THROTTLE_MS).toBe(60_000);
});

it('rejects unknown provenances and unparseable requests without scheduling anything', () => {
  expect(observePrincipal(req(), 'native')).toBe(false);
  expect(observePrincipal(req(), 'session')).toBe(false);
  expect(observePrincipal(req({ url: 'not a url' }), 'legacy_inbox')).toBe(false);
  expect(observePrincipal(null, 'legacy_inbox')).toBe(false);
  expect(observationRow(req(), 'nope')).toBeNull();
  expect(observePrincipal(req(), 'owner_fallback')).toBe(false); // retired by P0-b2
  expect(scheduled).toEqual([]);
  expect(OBSERVED_PROVENANCES).toEqual(['legacy_inbox', 'legacy_integration', 'legacy_cron', 'legacy_ima', 'legacy_brain_worker']);
});

it('a failing sink logs one line without content and never throws', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  sink.mockRejectedValueOnce(new Error('inbox-secret-token leaked?'));
  expect(observePrincipal(req({ headers: { authorization: 'Bearer inbox-secret-token' } }), 'legacy_inbox')).toBe(true);
  await expect(flush()).resolves.toBeUndefined();
  expect(error).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(error.mock.calls)).not.toContain('inbox-secret-token');
  expect(JSON.stringify(error.mock.calls)).not.toContain('/api/knowledge-list');
});

it('a throwing scheduler is swallowed and the throttle slot is released', () => {
  __setPrincipalObservationForTests({ sink, schedule: () => { throw new Error('no request scope'); }, now: () => t });
  expect(observePrincipal(req(), 'legacy_inbox')).toBe(false);
  __setPrincipalObservationForTests({ sink, schedule: (fn) => { scheduled.push(fn); }, now: () => t });
  expect(observePrincipal(req(), 'legacy_inbox')).toBe(true);
});
