import { describe, it, expect, afterEach } from 'vitest';
import { currentConfig, peekConfig, refreshConfigInBackground, invalidateConfigCache, __setConfigLoaderForTests, __setConfigKeepAliveForTests } from '../app/api/lib/llm/config.js';
import { SEED } from '../app/api/lib/llm/seed.js';
afterEach(() => { __setConfigLoaderForTests(null); __setConfigKeepAliveForTests(null); invalidateConfigCache(); });

describe('non-blocking configuration access (registry design §6)', () => {
  it('peekConfig returns null on a cold cache without starting a read; refreshConfigInBackground starts exactly one', async () => {
    let reads = 0; let release;
    __setConfigLoaderForTests(() => new Promise(resolve => { reads++; release = () => resolve({ version: 3, config: structuredClone(SEED) }); }));
    expect(peekConfig()).toBeNull(); expect(reads).toBe(0);
    refreshConfigInBackground(); refreshConfigInBackground();   // the second joins the in-flight read
    await new Promise(r => setTimeout(r, 0));
    expect(reads).toBe(1);
    release(); await new Promise(r => setTimeout(r, 0));
    expect(peekConfig()).toMatchObject({ version: 3, builtin: false }); expect(typeof peekConfig().at).toBe('number');
  });
  it('a refresh that fails is swallowed and leaves the cache as it was', async () => {
    __setConfigLoaderForTests(async () => ({ version: 5, config: structuredClone(SEED) }));
    await currentConfig();
    expect(peekConfig().version).toBe(5);
    __setConfigLoaderForTests(async () => { throw new Error('LLM_CONFIG_READ_FAILED'); }, true);
    expect(() => refreshConfigInBackground(Date.now() + 60_000)).not.toThrow();
    await new Promise(r => setTimeout(r, 5));
    expect(peekConfig()?.version ?? null).toBe(5);
  });
  it('registers the refresh with the request lifecycle (after()) so a serverless response cannot suspend it (Codex r2)', async () => {
    const kept = [];
    __setConfigKeepAliveForTests(p => kept.push(p));
    __setConfigLoaderForTests(async () => ({ version: 7, config: structuredClone(SEED) }));
    const run = refreshConfigInBackground();
    expect(kept).toHaveLength(1); expect(kept[0]).toBe(run);
    await run;
    expect(peekConfig().version).toBe(7);
  });
});
