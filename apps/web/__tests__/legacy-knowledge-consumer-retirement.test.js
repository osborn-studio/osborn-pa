import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, readdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { legacyKnowledgeConsumerState, assertLegacyKnowledgeConsumerActive } from '../lib/local/legacy-knowledge-consumer-policy.js';

const mocks = vi.hoisted(() => ({ client: vi.fn(), from: vi.fn(), goals: vi.fn(), schedule: vi.fn(), authorized: vi.fn(), dequeue: vi.fn(), synced: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: (...args) => { mocks.client(...args); return { from: mocks.from }; } }));
vi.mock('../app/api/lib/runtime/composition.js', () => ({ createGoalService: () => ({ list: mocks.goals }), createScheduleService: () => ({ list: mocks.schedule }) }));
vi.mock('../app/api/lib/auth/integration-auth.js', () => ({ ownerAdmin: async (...args) => ((await mocks.authorized(...args)) ? { ok: true, status: 200 } : { ok: false, status: 401, error: 'Unauthorized' }) }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ dequeue: mocks.dequeue, markSynced: mocks.synced }));
let root, previousExitCode;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pa-retirement-')); previousExitCode = process.exitCode;
  vi.clearAllMocks();
  mocks.from.mockImplementation(() => { throw new Error('Knowledge DB must not be accessed'); });
  mocks.goals.mockResolvedValue([]); mocks.schedule.mockResolvedValue([]); mocks.authorized.mockResolvedValue(true);
  vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', 'retired'); vi.stubEnv('OBSIDIAN_VAULT_PATH', root);
  vi.stubEnv('SUPABASE_URL', 'https://example.invalid'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic-test-only');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { process.exitCode = previousExitCode; vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });
function state(mode, retirementFile = join(root, 'retired')) {
  return legacyKnowledgeConsumerState({ env: mode === undefined ? {} : { KNOWLEDGE_LEGACY_CONSUMER_MODE: mode }, retirementFile });
}
describe('local retirement policy', () => {
  it.each([undefined, 'legacy'])('preserves bounded legacy compatibility for %s', mode => {
    expect(state(mode)).toEqual({ active: true, code: 'LEGACY_KNOWLEDGE_ACTIVE' });
  });
  it('explicit retirement needs no marker inspection', () => {
    const stat = vi.fn(); expect(legacyKnowledgeConsumerState({ env: { KNOWLEDGE_LEGACY_CONSUMER_MODE: 'retired' }, stat }).active).toBe(false); expect(stat).not.toHaveBeenCalled();
  });
  it.each(['', 'off', 'Retired', ' retired ', 'true'])('fails closed for invalid %j', mode => {
    expect(state(mode)).toEqual({ active: false, code: 'LEGACY_KNOWLEDGE_CONFIGURATION_ERROR' });
  });
  it.each(['file', 'directory', 'dangling symlink'])('marker %s wins over legacy env', type => {
    const marker = join(root, 'retired');
    if (type === 'file') writeFileSync(marker, 'must not read');
    if (type === 'directory') mkdirSync(marker);
    if (type === 'dangling symlink') symlinkSync(join(root, 'absent'), marker);
    expect(state('legacy', marker).code).toBe('LEGACY_KNOWLEDGE_RETIRED');
  });
  it.each(['EACCES', 'EIO', 'ENOTDIR', 'ELOOP'])('fails closed on %s, never discloses detail', code => {
    const stat = () => { throw Object.assign(new Error('private path/credential'), { code }); };
    expect(legacyKnowledgeConsumerState({ env: {}, stat })).toEqual({ active: false, code: 'LEGACY_KNOWLEDGE_CONFIGURATION_ERROR' });
  });
  it('home resolution failures are contained and explicit retirement never resolves home', () => {
    const getHome = vi.fn(() => { throw new Error('private account info'); });
    expect(legacyKnowledgeConsumerState({ env: { KNOWLEDGE_LEGACY_CONSUMER_MODE: 'retired' }, getHome }).code).toBe('LEGACY_KNOWLEDGE_RETIRED');
    expect(getHome).not.toHaveBeenCalled();
    expect(legacyKnowledgeConsumerState({ env: {}, getHome })).toEqual({ active: false, code: 'LEGACY_KNOWLEDGE_CONFIGURATION_ERROR' });
    expect(getHome).toHaveBeenCalledOnce();
  });
  it.each(['ENOENT', '', 'relative/home'])('home lookup %j is never mistaken for an absent marker', value => {
    const stat = vi.fn();
    const getHome = () => { if (value === 'ENOENT') throw Object.assign(new Error('missing home'), { code: 'ENOENT' }); return value; };
    expect(legacyKnowledgeConsumerState({ env: {}, getHome, stat })).toEqual({ active: false, code: 'LEGACY_KNOWLEDGE_CONFIGURATION_ERROR' });
    expect(stat).not.toHaveBeenCalled();
  });
  it('direct assertion uses stable diagnostic', () => { expect(() => assertLegacyKnowledgeConsumerActive()).toThrow('LEGACY_KNOWLEDGE_RETIRED'); });
});
describe('worker behavior', () => {
  it.each(['retired', 'typo'])('writes goal/calendar notes but preserves knowledge bytes with %s', async mode => {
    vi.resetModules(); vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', mode);
    vi.stubEnv('SUPABASE_URL', ''); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', ''); vi.stubEnv('SUPABASE_ANON_KEY', '');
    const existing = join(root, 'personal-knowledge.md'); writeFileSync(existing, 'my edited original\n');
    mocks.goals.mockResolvedValue([{ id: 'goal-123', title: 'Today goal', dueDate: '2026-09-21' }]);
    mocks.schedule.mockResolvedValue([{ id: 'event-123', title: 'Calendar meeting', date: '2026-09-21' }]);
    const { main } = await import('../scripts/sync-queue.mjs');
    expect((await main()).active).toBe(false);
    expect(mocks.goals).toHaveBeenCalledOnce(); expect(mocks.schedule).toHaveBeenCalledOnce(); expect(mocks.from).not.toHaveBeenCalled();
    expect(readFileSync(existing, 'utf8')).toBe('my edited original\n');
    expect(readFileSync(join(root, '02-goals/2026/Q3/Today-goal-goal123.md'), 'utf8')).toContain('Today goal');
    expect(readFileSync(join(root, '03-schedule/2026-09-21/Calendar-meeting-event123.md'), 'utf8')).toContain('Calendar meeting');
    expect(readdirSync(root).sort()).toEqual(['02-goals', '03-schedule', 'personal-knowledge.md']);
    expect(mocks.client).not.toHaveBeenCalled();
    if (mode === 'typo') expect(process.exitCode).toBe(1);
  });
  it('rejects direct backfill processRow imports before touching context/vault', async () => {
    const { processRow } = await import('../scripts/knowledge-vault-backfill.mjs');
    await expect(processRow({}, {}, { force: true })).rejects.toThrow('LEGACY_KNOWLEDGE_RETIRED');
    expect(readdirSync(root)).toEqual([]);
  });
  it.each(['syncQueue', 'extractPending', 'fixBrokenImages', 'materializeKnowledge'])('guards direct %s before context/network/vault', async name => {
    vi.resetModules(); const module = await import('../scripts/sync-queue.mjs');
    await expect(module[name]()).rejects.toThrow('LEGACY_KNOWLEDGE_RETIRED'); expect(mocks.from).not.toHaveBeenCalled(); expect(readdirSync(root)).toEqual([]);
  });
});
describe('authenticated API', () => {
  it.each([['retired', 410], ['mistyped', 503]])('%s returns %s before dequeue/files', async (mode, status) => {
    vi.stubEnv('KNOWLEDGE_LEGACY_CONSUMER_MODE', mode); const { POST } = await import('../app/api/knowledge-sync/route.js');
    const response = await POST(new Request('https://pa.invalid/api/knowledge-sync', { method: 'POST' }));
    expect(response.status).toBe(status); expect(await response.json()).toEqual({ ok: false, code: status === 410 ? 'LEGACY_KNOWLEDGE_RETIRED' : 'LEGACY_KNOWLEDGE_CONFIGURATION_ERROR' });
    expect(mocks.dequeue).not.toHaveBeenCalled(); expect(mocks.synced).not.toHaveBeenCalled(); expect(readdirSync(root)).toEqual([]);
  });
  it('legacy mode still reaches the existing dequeue contract when marker is absent', async () => {
    // Explicit seam on this test only; do not rely on the developer machine's marker.
    const policy = await import('../lib/local/legacy-knowledge-consumer-policy.js');
    vi.spyOn(policy, 'legacyKnowledgeConsumerState').mockReturnValue({ active: true, code: 'LEGACY_KNOWLEDGE_ACTIVE' });
    mocks.dequeue.mockResolvedValue([]);
    const { POST } = await import('../app/api/knowledge-sync/route.js');
    const response = await POST(new Request('https://pa.invalid/api/knowledge-sync', { method: 'POST' }));
    expect(response.status).toBe(200); expect(mocks.dequeue).toHaveBeenCalledWith(10);
    expect(await response.json()).toEqual({ ok: true, synced: 0, message: 'No pending articles' });
  });
  it('unauthorized callers see no retirement state', async () => {
    mocks.authorized.mockResolvedValue(false); const { POST } = await import('../app/api/knowledge-sync/route.js');
    const response = await POST(new Request('https://pa.invalid/api/knowledge-sync', { method: 'POST' }));
    expect(response.status).toBe(401); expect(await response.json()).toEqual({ error: 'Unauthorized' }); expect(mocks.dequeue).not.toHaveBeenCalled();
  });
});
describe('actual CLIs', () => {
  it.each(['knowledge-vault-backfill.mjs', 'knowledge-vault-backfill-http.mjs'])('blank .env.local mode fails closed in actual %s process', script => {
    // Temporary bootstrap layout makes this a real loader test, with no private env.
    const fixture = join(root, 'web'); mkdirSync(join(fixture, 'scripts'), { recursive: true });
    writeFileSync(join(fixture, 'package.json'), '{"type":"module"}');
    writeFileSync(join(fixture, '.env.local'), 'KNOWLEDGE_LEGACY_CONSUMER_MODE=\n');
    copyFileSync(resolve('scripts', script), join(fixture, 'scripts', script));
    symlinkSync(resolve('lib'), join(fixture, 'lib'), 'dir');
    symlinkSync(resolve('../../node_modules'), join(fixture, 'node_modules'), 'dir');
    const env = { ...process.env, HOME: root }; delete env.KNOWLEDGE_LEGACY_CONSUMER_MODE;
    const result = spawnSync(process.execPath, [join(fixture, 'scripts', script), '--vault=' + join(root, 'absent')], { env, encoding: 'utf8', timeout: 10000 });
    expect(result.error).toBeUndefined(); expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('LEGACY_KNOWLEDGE_CONFIGURATION_ERROR');
    expect(result.stderr).not.toMatch(/[Vv]ault (path|directory) does not exist/);
  });
  it.each(['knowledge-vault-backfill.mjs', 'knowledge-vault-backfill-http.mjs'])('rejects %s before accessing vault, even force/dry-run', script => {
    const result = spawnSync(process.execPath, [resolve('scripts', script), '--vault=' + join(root, 'absent'), '--force', '--dry-run'], { env: { ...process.env, KNOWLEDGE_LEGACY_CONSUMER_MODE: 'retired' }, encoding: 'utf8', timeout: 10000 });
    expect(result.error).toBeUndefined(); expect(result.status).not.toBe(0); expect(result.stderr).toContain('LEGACY_KNOWLEDGE_RETIRED'); expect(result.stderr).not.toMatch(/[Vv]ault (path|directory) does not exist/); expect(readdirSync(root)).toEqual([]);
  });
});
