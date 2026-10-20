import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveLegacyVaultFile } from '../lib/local/legacy-vault-path.js';
const mocks = vi.hoisted(() => ({ dequeue: vi.fn(), synced: vi.fn(), auth: vi.fn() }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ dequeue: mocks.dequeue, markSynced: mocks.synced }));
vi.mock('../app/api/lib/auth/integration-auth.js', () => ({ ownerAdmin: async (...args) => ((await mocks.auth(...args)) ? { ok: true, status: 200 } : { ok: false, status: 401, error: 'Unauthorized' }) }));
vi.mock('../lib/local/legacy-knowledge-consumer-policy.js', () => ({ legacyKnowledgeConsumerState: () => ({ active: true, code: 'LEGACY_KNOWLEDGE_ACTIVE' }) }));
let temp, vault;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'pa-vault-path-')); vault = join(temp, 'vault'); mkdirSync(vault);
  vi.clearAllMocks(); vi.resetModules(); vi.stubEnv('OBSIDIAN_VAULT_PATH', vault); mocks.auth.mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(temp, { recursive: true, force: true }); });

describe('lexical containment', () => {
  it.each([['.', 'note.md'], ['知识/2026', '测试.md'], ['nested', 'deeper/file.md']])('accepts relative note path %s / %s', (folder, filename) => {
    expect(resolveLegacyVaultFile(vault, folder, filename)).toBe(join(vault, folder, filename));
  });
  it.each([['../vault-other', 'note.md'], ['..', 'outside.md'], ['../new-sibling/sub', 'note.md'], ['/', 'escape.md'], ['.', '/absolute.md'], ['.', '../vault-other/escape.md'], ['.', 'bad\\name.md'], ['.', 'nul\0.md'], ['.', 'newline\n.md'], ['.', ''], ['', 'note.md'], [null, 'note.md'], ['.', '.'], ['..', 'vault']])('rejects %j / %j', (folder, filename) => {
    expect(() => resolveLegacyVaultFile(vault, folder, filename)).toThrow('VAULT_PATH_INVALID');
  });
  it('rejects filesystem root, missing root and missing parts', () => {
    for (const args of [['/', 'file.md'], ['', 'file.md'], [null, 'file.md'], [vault]]) expect(() => resolveLegacyVaultFile(...args)).toThrow('VAULT_PATH_INVALID');
  });
});

describe('actual API filesystem ordering', () => {
  it('rejects escaped sibling before mkdir/write, preserves existing sibling bytes, still handles a valid queued note', async () => {
    const sibling = join(temp, 'vault-other'); mkdirSync(sibling); writeFileSync(join(sibling, 'existing.md'), 'user original');
    mocks.dequeue.mockResolvedValue([
      { id: 'create-escape', folder: '../never-create/sub', filename: 'file.md', content: 'bad' },
      { id: 'overwrite-escape', folder: '../vault-other', filename: 'existing.md', content: 'bad' },
      { id: 'absolute', folder: sibling, filename: 'new.md', content: 'bad' },
      { id: 'valid', folder: 'notes', filename: 'article.md', content: 'actual article' },
    ]);
    const { POST } = await import('../app/api/knowledge-sync/route.js');
    const response = await POST(new Request('https://pa.invalid/api/knowledge-sync', { method: 'POST' })); const body = await response.json();
    expect(response.status).toBe(200); expect(body.synced).toBe(1); expect(body.total).toBe(4);
    expect(body.errors).toEqual(['create-escape', 'overwrite-escape', 'absolute'].map(id => ({ id, error: 'VAULT_PATH_INVALID' })));
    expect(existsSync(join(temp, 'never-create'))).toBe(false);
    expect(readFileSync(join(sibling, 'existing.md'), 'utf8')).toBe('user original'); expect(readdirSync(sibling)).toEqual(['existing.md']);
    expect(readFileSync(join(vault, 'notes/article.md'), 'utf8')).toBe('actual article');
    expect(mocks.synced.mock.calls).toEqual([['valid']]);
  });
});
