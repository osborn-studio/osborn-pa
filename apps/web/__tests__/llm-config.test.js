import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { currentConfig, __setConfigLoaderForTests } from '../app/api/lib/llm/config.js';
import { SEED } from '../app/api/lib/llm/seed.js';

const row = v => ({ version: v, config: structuredClone(SEED) });
beforeEach(() => { vi.unstubAllEnvs(); });
afterEach(() => { __setConfigLoaderForTests(null); });
describe('llm config loading', () => {
  it('caches a good read for 30 s, then serves the cache while refreshing in the background', async () => {
    const load = vi.fn(async () => row(3)); __setConfigLoaderForTests(load);
    expect((await currentConfig(1000)).version).toBe(3);
    await currentConfig(30000); expect(load).toHaveBeenCalledTimes(1);
    load.mockImplementation(async () => row(4));
    expect((await currentConfig(31001)).version).toBe(3);
    await new Promise(r => setTimeout(r, 0));
    expect(load).toHaveBeenCalledTimes(2);
    expect((await currentConfig(31002)).version).toBe(4);
  });
  it('never blocks on a stalled refresh while last-known-good is valid', async () => {
    let stall = false; __setConfigLoaderForTests(async () => (stall ? new Promise(() => {}) : row(4)));
    await currentConfig(0); stall = true;
    const started = Date.now();
    expect((await currentConfig(60000)).version).toBe(4);
    expect(Date.now() - started).toBeLessThan(100);
  });
  it('keeps last-known-good for 15 minutes, then fails closed', async () => {
    let ok = true; __setConfigLoaderForTests(async () => { if (!ok) throw new Error('db'); return row(4); });
    await currentConfig(0); ok = false;
    expect((await currentConfig(15 * 60000 - 1)).version).toBe(4);
    await expect(currentConfig(15 * 60000 + 1)).rejects.toMatchObject({ code: 'LLM_CONFIG_UNAVAILABLE', status: 503 });
  });
  it('bounds a cold-start read to 3 s and aborts the underlying request', async () => {
    vi.useFakeTimers();
    let seen;
    __setConfigLoaderForTests(({ signal }) => { seen = signal; return new Promise(() => {}); });
    const p = expect(currentConfig(0)).rejects.toMatchObject({ code: 'LLM_CONFIG_UNAVAILABLE' });
    await vi.advanceTimersByTimeAsync(3001); await p;
    expect(seen.aborted).toBe(true);
    vi.useRealTimers();
  });
  it('fails closed on a cold start unless the deployment opts into builtin', async () => {
    __setConfigLoaderForTests(async () => { throw new Error('db'); });
    await expect(currentConfig(0)).rejects.toMatchObject({ code: 'LLM_CONFIG_UNAVAILABLE' });
    vi.stubEnv('LLM_CONFIG_OUTAGE_POLICY', 'builtin');
    const c = await currentConfig(0);
    expect(c).toMatchObject({ version: 0, builtin: true });
    expect(c.config.tasks.polish.models).toEqual(SEED.tasks.polish.models);
  });
  it('a read started before invalidation cannot overwrite a newer one', async () => {
    const { invalidateConfigCache } = await import('../app/api/lib/llm/config.js');
    let releaseOld; const old = new Promise(r => { releaseOld = r; });
    const load = vi.fn().mockImplementationOnce(() => old).mockImplementationOnce(async () => row(2));
    __setConfigLoaderForTests(load);
    const first = currentConfig(0).catch(() => null);
    invalidateConfigCache();
    expect((await currentConfig(0)).version).toBe(2);
    releaseOld(row(1)); await first;
    expect((await currentConfig(1)).version).toBe(2);
  });
  it('treats an invalid stored document as a failed read', async () => {
    __setConfigLoaderForTests(async () => ({ version: 5, config: { schema: 'x' } }));
    await expect(currentConfig(0)).rejects.toMatchObject({ code: 'LLM_CONFIG_UNAVAILABLE' });
  });
});
