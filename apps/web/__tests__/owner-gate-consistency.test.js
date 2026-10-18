// Owner decision unified (design 2026-10-18 §5, audit r1-5 / r2-3): the directory, the /settings/llm
// page, the /api/llm-config handler and the root layout's 'llm-settings' capability (covered in
// app-shell.test.js with the same spellings) all use isOwnerUser, so an OWNER_USER_ID written in
// upper case or with surrounding whitespace never shows a link the page would 404 on (or vice versa).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { settingsDirectory } from '../app/api/lib/settings/directory.js';
import { createLlmAdminHandler } from '../app/api/lib/llm/admin.js';
import { isOwnerUser } from '../app/api/lib/auth/owner-integration.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9', OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
let identity;
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({ notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }), redirect: vi.fn(path => { throw new Error(`REDIRECT:${path}`); }) }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => key => key }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: async () => identity }));
vi.mock('../components/settings/LlmSettings.jsx', () => ({ default: () => null }));
import LlmSettingsPage from '../app/settings/llm/page.jsx';

const directoryShowsLlm = env => settingsDirectory({ userId: OWNER, env, sourceSettingsEnabled: () => false }).some(g => g.rows.some(r => r.key === 'llm'));
const pageRenders = async () => { try { await LlmSettingsPage(); return true; } catch (e) { if (e.message === 'NOT_FOUND') return false; throw e; } };
const apiAdmits = async (config, user = OWNER) => {
  const rpc = vi.fn(async () => ({ data: [], error: null }));
  const h = createLlmAdminHandler({ env: () => config, authenticate: async () => ({ userId: user, source: 'session' }), supabase: () => ({ rpc }), testModel: async () => ({}) });
  const r = await h(new Request('https://pa.example/api/llm-config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'history' }) }));
  return r.status !== 403;
};
const layoutSource = readFileSync(new URL('../app/layout.js', import.meta.url), 'utf8');

describe('owner gate: directory, page, API and AppShell capability agree', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    ['canonical', OWNER, true], ['upper case', OWNER.toUpperCase(), true], ['surrounding whitespace', `  ${OWNER}\t`, true],
    ['unset', undefined, false], ['empty', '', false], ['another user', OTHER, false], ['malformed', 'owner', false],
  ])('OWNER_USER_ID %s (%j) → all four say %s', async (_label, value, expected) => {
    const env = value === undefined ? {} : { OWNER_USER_ID: value };
    if (value === undefined) vi.stubEnv('OWNER_USER_ID', ''); else vi.stubEnv('OWNER_USER_ID', value);
    identity = { userId: OWNER, source: 'session' };
    expect(isOwnerUser(OWNER, env)).toBe(expected);
    expect(directoryShowsLlm(env)).toBe(expected);
    expect(await pageRenders()).toBe(expected);
    expect(await apiAdmits(env)).toBe(expected);
  });
  it('the session user may also be spelled differently; a non-session source is never the owner', async () => {
    vi.stubEnv('OWNER_USER_ID', OWNER);
    identity = { userId: OWNER.toUpperCase(), source: 'session' };
    expect(await pageRenders()).toBe(true);
    expect(await apiAdmits({ OWNER_USER_ID: OWNER }, OWNER.toUpperCase())).toBe(true);
    identity = { userId: OWNER, source: 'integration_token' };
    await expect(LlmSettingsPage()).rejects.toThrow('REDIRECT:/login');
    identity = { userId: null, source: null };
    await expect(LlmSettingsPage()).rejects.toThrow('REDIRECT:/login');
  });
  it('no site compares the raw env string any more', () => {
    for (const file of ['../app/settings/llm/page.jsx', '../app/api/lib/llm/admin.js', '../app/layout.js']) {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(src, file).toMatch(/isOwnerUser\(/);
      expect(src, file).not.toMatch(/===\s*(process\.env|config)\.OWNER_USER_ID|UUID\.test\(config\.OWNER_USER_ID/);
    }
    expect(layoutSource).toMatch(/'llm-settings':\s*isOwnerUser\(shellIdentity\)/);
  });
});
