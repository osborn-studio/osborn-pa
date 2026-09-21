import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: mocks.from }) }));
vi.mock('../lib/local/legacy-knowledge-consumer-policy.js', () => ({ assertLegacyKnowledgeConsumerActive: () => {}, legacyKnowledgeConsumerState: () => ({ active: true }) }));
let root;
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); });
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

it('routes knowledge to the dedicated vault and retains legacy path sanitization without touching its sibling or default vault', async () => {
  root = mkdtempSync(join(tmpdir(), 'pa-dedicated-boundary-'));
  const shared = join(root, 'shared'); const dedicated = join(root, 'dedicated'); const sibling = join(root, 'dedicated-other');
  for (const path of [shared, dedicated, sibling]) mkdirSync(path);
  writeFileSync(join(sibling, 'existing.md'), 'user owned');
  vi.stubEnv('SUPABASE_URL', 'https://example.invalid'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic');
  vi.stubEnv('OBSIDIAN_VAULT_PATH', shared); vi.stubEnv('KNOWLEDGE_VAULT_PATH', dedicated);
  const rows = [
    { id: '11111111-1111-4111-8111-111111111111', title: 'Knowledge fixture', content: 'captured body', obsidian_path: '05-knowledge/valid.md' },
    { id: '22222222-2222-4222-8222-222222222222', title: 'Rejected', content: 'must not write', obsidian_path: '../dedicated-other/existing.md' },
  ];
  mocks.from.mockImplementation(table => {
    expect(table).toBe('saved_urls');
    const query = { select: () => query, gte: () => query, order: () => query, limit: async () => ({ data: rows, error: null }) };
    return query;
  });
  vi.spyOn(console, 'log').mockImplementation(() => {}); const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { materializeKnowledge } = await import('../scripts/sync-queue.mjs'); await materializeKnowledge();
  expect(readFileSync(join(dedicated, 'valid.md'), 'utf8')).toContain('captured body');
  expect(readdirSync(shared)).toEqual([]);
  expect(readFileSync(join(sibling, 'existing.md'), 'utf8')).toBe('user owned'); expect(readdirSync(sibling)).toEqual(['existing.md']);
  // buildKnowledgeNote strips traversal segments before writing inside the dedicated root.
  expect(readFileSync(join(dedicated, 'dedicated-other/existing.md'), 'utf8')).toContain('must not write');
  expect(warning).not.toHaveBeenCalled();
});
