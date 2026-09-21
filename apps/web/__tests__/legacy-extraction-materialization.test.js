import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: mocks.from }) }));
vi.mock('../lib/local/legacy-knowledge-consumer-policy.js', () => ({ assertLegacyKnowledgeConsumerActive: () => {}, legacyKnowledgeConsumerState: () => ({ active: true }) }));
let root;
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); if (root) rmSync(root, { recursive: true, force: true }); });
it('keeps extracted cloud content when local path is rejected; no outside directory or bookmark downgrade', async () => {
  root = mkdtempSync(join(tmpdir(), 'pa-extracted-path-'));
  vi.stubEnv('SUPABASE_URL', 'https://example.invalid'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic'); vi.stubEnv('OBSIDIAN_VAULT_PATH', root);
  const changes = [];
  mocks.from.mockImplementation(table => {
    expect(table).toBe('saved_urls');
    const query = { select: () => query, eq: () => query,
      limit: async () => ({ data: [{ id: 'article', url: 'https://example.invalid/article', title: 'Captured' }] }),
      single: async () => ({ data: { id: 'article', obsidian_path: '../must-not-create/sub/article.md', tags: [], source_type: 'wechat' } }),
      update: value => { changes.push(value); return query; },
      then: resolve => resolve({ error: null }),
    };
    return query;
  });
  vi.spyOn(console, 'log').mockImplementation(() => {}); const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { extractPending } = await import('../scripts/sync-queue.mjs');
  const extract = vi.fn(async () => ({ title: 'Real extracted title', content: 'Full extracted body' }));
  await extractPending({ extract, images: async body => body });
  expect(changes).toEqual([{ title: 'Real extracted title', content: 'Full extracted body', source_type: 'wechat' }]);
  expect(warning).toHaveBeenCalledWith('[sync-queue] extracted article not materialized', 'VAULT_PATH_INVALID');
  expect(readdirSync(root)).toEqual([]);
});
