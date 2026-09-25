import { describe, it, expect, vi } from 'vitest';
import { createReadCache } from '../app/api/lib/knowledge/read-cache.js';
import { createWorkerPacing } from '../scripts/worker-pacing.mjs';

describe('bounded private read cache', () => {
  it('coalesces concurrent loads, expires results and isolates keys', async () => {
    let now = 0; const cache = createReadCache({ ttlMs: 30, now: () => now });
    const load = vi.fn(async () => 7);
    expect(await Promise.all([cache.get('alice', load), cache.get('alice', load)])).toEqual([7, 7]);
    expect(load).toHaveBeenCalledTimes(1);
    await cache.get('bob', load); now = 31; await cache.get('alice', load);
    expect(load).toHaveBeenCalledTimes(3);
  });
  it('does not evict pending work and start duplicate database requests', async () => {
    const cache = createReadCache({ maxEntries: 1 }); let finish;
    const first = cache.get('a', () => new Promise(resolve => { finish = resolve; }));
    await Promise.resolve();
    await expect(cache.get('b', async () => 2)).rejects.toThrow('READ_CACHE_BUSY');
    finish(1); expect(await first).toBe(1);
    expect(await cache.get('b', async () => 2)).toBe(2);
  });
  it('does not cache failures and bounds retained entries', async () => {
    const cache = createReadCache({ maxEntries: 1 });
    await expect(cache.get('a', async () => { throw Error('offline'); })).rejects.toThrow('offline');
    expect(await cache.get('a', async () => 3)).toBe(3);
    await cache.get('b', async () => 4);
    expect(await cache.get('a', async () => 5)).toBe(5);
  });
});
describe('worker pacing', () => {
  it('backs off failures and idle work, caps delay, resets only after useful success', () => {
    const next = createWorkerPacing({ random: () => 0 });
    expect(next(null)).toBe(10000);
    expect(next(null)).toBe(20000);
    expect(next({ claimed: 0, failed: 0 })).toBe(40000);
    expect(next({ claimed: 1, failed: 1 })).toBe(80000);
    for (let i=0;i<20;i++) expect(next(null)).toBeLessThanOrEqual(300000);
    expect(next({ claimed: 1, failed: 0 })).toBe(5000);
    expect(next(null)).toBe(10000);
  });
});
