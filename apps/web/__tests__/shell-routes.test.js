import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi, afterEach } from 'vitest';

// Next supplies this build-time client import guard; no new package is needed.
vi.mock('server-only', () => ({}));
import { NAVIGATION_GROUPS, SHELL_CAPABILITIES, WORKSPACE_VIEWS, resolveNavigation } from '../lib/shell/routes.js';
import { paShellEnabled } from '../lib/shell/rollout.js';
import { privilegedAuth } from '../app/api/lib/auth/integration-auth.js';

const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const leaves = NAVIGATION_GROUPS.flatMap(group => group.items);
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GUEST = 'bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb';
const config = { PA_SHELL_V3: 'owner', OWNER_USER_ID: OWNER, NODE_ENV: 'production' };

describe('source-grounded navigation inventory', () => {
  it('accounts for every actual product page and retains header/bottom links', () => {
    const app = fileURLToPath(new URL('../app/', import.meta.url));
    const pages = readdirSync(app, { recursive: true }).filter(p => /(^|\/)page\.(js|jsx|tsx)$/.test(p))
      .map(p => '/' + p.replace(/(^|\/)page\.(js|jsx|tsx)$/, ''));
    const hrefs = leaves.flatMap(leaf => [leaf.href, ...(leaf.aliases || [])]);
    for (const href of hrefs) expect(pages).toContain(new URL(href, 'https://local.test').pathname);
    expect(pages.filter(p => !hrefs.some(href => new URL(href, 'https://local.test').pathname === p)).sort())
      .toEqual(['/auth/invite-expired', '/auth/reset', '/auth/set-password', '/login', '/register']);
    for (const path of ['components/AppHeaderNav.jsx', 'components/BottomNav.jsx']) {
      const links = [...source(path).matchAll(/href(?:=|:)\s*["'](\/[^"']*)["']/g)].map(m => m[1]);
      expect(links.length).toBeGreaterThan(0);
      for (const href of links) expect(hrefs).toContain(href);
    }
    expect(source('app/page.js')).toContain("redirect('/workspace')");
    expect(source('app/morning/page.js')).toContain("permanentRedirect('/today')");
  });

  it('maps all and only TideCalendar supported query values to real rendered views', () => {
    const tide = source('components/TideCalendar.jsx');
    const declared = tide.match(/const SHELL_VIEW_VALUES = new Set\(\[([^\]]+)\]/)[1];
    expect(Object.keys(WORKSPACE_VIEWS).sort()).toEqual([...declared.matchAll(/"([^"]+)"/g)].map(m => m[1]).sort());
    const rendered = [...tide.matchAll(/view === "([^"]+)"\s+&&/g)].map(m => m[1]);
    for (const [query, mapping] of Object.entries(WORKSPACE_VIEWS)) {
      expect(rendered).toContain(mapping.view);
      expect(resolveNavigation(`/workspace?view=${query}`).leafId).toBe(mapping.leafId);
    }
    expect(tide).toContain('if (v === "gantt") return "priority"');
    const rootViews = source('app/page.js').match(/const SHELL_VIEWS = new Set\(\[([^\]]+)\]/)[1];
    expect([...rootViews.matchAll(/'([^']+)'/g)].map(m => m[1]).sort())
      .toEqual(Object.keys(WORKSPACE_VIEWS).sort());
  });

  it('provides unique plain-text labels and unavailable PA without a link', () => {
    expect(NAVIGATION_GROUPS.map(g => g.id)).toEqual(['today', 'action', 'knowledge', 'more']);
    expect(new Set(leaves.map(l => l.id)).size).toBe(leaves.length);
    for (const item of [...NAVIGATION_GROUPS, ...leaves, ...SHELL_CAPABILITIES]) {
      expect(item.ariaLabel).toBeTruthy();
      expect(item.label).not.toMatch(/[<>]/);
    }
    expect(SHELL_CAPABILITIES.find(c => c.id === 'pa')).toMatchObject({ available: false });
    expect(SHELL_CAPABILITIES.find(c => c.id === 'pa')).not.toHaveProperty('href');
    expect(resolveNavigation('/pa')).toBeNull();
  });
});

describe('active group and leaf runtime behavior', () => {
  it('resolves every inventory link to its own group and leaf', () => {
    for (const group of NAVIGATION_GROUPS) {
      for (const leaf of group.items) {
        for (const href of [leaf.href, ...leaf.aliases]) {
          expect(resolveNavigation(href)).toEqual({ groupId: group.id, leafId: leaf.id, href });
        }
      }
    }
  });

  it('retains every supported root deep link and its query/hash bytes', () => {
    for (const [view, { leafId }] of Object.entries(WORKSPACE_VIEWS)) {
      const href = `/?view=${view}&open=canonical%2Fid&tag=a+b#paragraph-4`;
      expect(resolveNavigation(href)).toEqual({
        groupId: view === 'diary' ? 'more' : 'action', leafId, href,
      });
    }
  });

  it.each([
    ['/today', 'today', 'today'], ['/today/health?section=nutrition#signals', 'more', 'health'],
    ['/workspace', 'action', 'workspace'], ['/', 'action', 'workspace'], ['/morning', 'today', 'today'],
    ['/workspace?view=priority&date=2026-09-13#goal', 'action', 'priority'],
    ['/workspace?view=matrix', 'action', 'matrix'], ['/workspace?view=diary', 'more', 'diary'],
    ['/workspace?view=gantt', 'action', 'priority'], ['/?view=board', 'action', 'goal'],
    ['/workspace?view=schedule', 'action', 'calendar'], ['/calendar?view=diary', 'action', 'calendar'],
    ['/goal?view=matrix', 'action', 'goal'], ['/workspace?view=unknown', 'action', 'workspace'],
    ['/workspace?view=Priority', 'action', 'workspace'], ['/workspace?view=priority-extra', 'action', 'workspace'],
    ['/workspace?view=__proto__', 'action', 'workspace'], ['/workspace?view=constructor', 'action', 'workspace'],
    ['/workspace?view=', 'action', 'workspace'], ['/workspace?view=%64iary#view=matrix', 'more', 'diary'],
    ['/workspace#view=diary', 'action', 'workspace'],
    ['/workspace?view=diary&view=priority', 'more', 'diary'], ['/?view=diary&view=priority', 'action', 'workspace'],
    ['/knowledge?open=canonical%2Fid&tag=a+b#paragraph-4', 'knowledge', 'knowledge'],
    ['/knowledge/reader?open=abc#source', 'knowledge', 'reader'],
    ['/review?lane=knowledge', 'more', 'review'], ['/strategic-radar#history', 'more', 'radar'],
    ['/settings/account/', 'more', 'account'], ['/clip?url=https%3A%2F%2Fexample.com%2Fa%23b', 'more', 'clip'],
    // Settings hub (design 2026-10-18 §2): hub href plus the account/channels aliases → more/account; llm keeps its own leaf.
    ['/settings', 'more', 'account'], ['/settings/', 'more', 'account'], ['/settings/account#security', 'more', 'account'],
    ['/settings/channels', 'more', 'account'], ['/settings/llm', 'more', 'llm'], ['/settings/clipper', 'more', 'clipper'],
    ['/settings/users', 'more', 'account'],
  ])('resolves %s while preserving the original href byte for byte', (href, groupId, leafId) => {
    expect(resolveNavigation(href)).toEqual({ groupId, leafId, href });
  });

  it.each(['/todayish', '/today/healthcare', '/today/health/unknown', '/knowledgeable', '/knowledge/reader-extra',
    '/goalpost', '/workspace/extra', '/settings/accounts', '/settings/x', '/settingsx', '/pa', '', null, undefined, {},
    'https://evil.test/today', '//evil.test/today', '/\\evil.test/today', 'javascript:alert(1)',
    '/today\n', '/today/%zz', '/x/../today'])('rejects non-pages or malformed inputs: %s', href => {
    expect(resolveNavigation(href)).toBeNull();
  });
});

describe('strict server shell rollout', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, null, false, true, {}, '', 'off', 'true', 'ON', ' owner ', 'unknown'])('defaults closed for mode %s', mode => {
    expect(paShellEnabled(OWNER, { ...config, PA_SHELL_V3: mode })).toBe(false);
  });
  it.each([undefined, null, '', {}, 123, 'owner', OWNER + 'x', ' ' + OWNER, '00000000-0000-0000-0000-000000000000',
    OWNER + '\n', OWNER + '\r', 'aaaaaaaa-aaaa-4aaa-7aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-0aaa-8aaa-aaaaaaaaaaaa'])('rejects missing or malformed identity in every mode: %s', id => {
    for (const mode of ['owner', 'allowlist', 'on']) {
      expect(paShellEnabled(id, { ...config, PA_SHELL_V3: mode, NODE_ENV: 'test', PA_SHELL_V3_ALLOWLIST: OWNER })).toBe(false);
    }
  });
  it('validates both owner UUIDs and denies cross-owner identity', () => {
    expect(paShellEnabled(OWNER.toUpperCase(), config)).toBe(true);
    expect(paShellEnabled(GUEST, config)).toBe(false);
    for (const owner of [undefined, null, '', 'owner', OWNER + 'extra']) {
      expect(paShellEnabled(OWNER, { ...config, OWNER_USER_ID: owner })).toBe(false);
      expect(paShellEnabled(owner, { ...config, OWNER_USER_ID: owner })).toBe(false);
    }
  });
  it('matches comma-separated UUIDs exactly, trims config entries, and grants no implicit owner', () => {
    const allow = { ...config, PA_SHELL_V3: 'allowlist', PA_SHELL_V3_ALLOWLIST: `invalid, ${GUEST.toUpperCase()} ,` };
    expect(paShellEnabled(GUEST, allow)).toBe(true);
    expect(paShellEnabled(OWNER, allow)).toBe(false);
    for (const list of [undefined, null, {}, '', GUEST + 'extra', OWNER + ';' + GUEST, '*']) {
      expect(paShellEnabled(GUEST, { ...allow, PA_SHELL_V3_ALLOWLIST: list })).toBe(false);
    }
  });
  it.each(['production', undefined, '', 'preview', 'staging', 'Development'])('rejects on outside explicit development/test: %s', env => {
    expect(paShellEnabled(OWNER, { PA_SHELL_V3: 'on', NODE_ENV: env })).toBe(false);
  });
  it.each(['development', 'test'])('permits on only for authenticated UUIDs in %s', env => {
    expect(paShellEnabled(GUEST, { PA_SHELL_V3: 'on', NODE_ENV: env })).toBe(true);
  });
  it('an allowlisted invite still cannot use an owner-only legacy API gate', async () => {
    expect(paShellEnabled(GUEST, { ...config, PA_SHELL_V3: 'allowlist', PA_SHELL_V3_ALLOWLIST: GUEST })).toBe(true);
    expect(await privilegedAuth({ headers: new Headers() }, {
      ownerUserId: OWNER,
      resolveAuthorizedUserImpl: async () => ({ userId: GUEST, source: 'session' }),
    })).toBe(false);
  });
  it('recomputes per call for expiry, account changes and config changes', () => {
    vi.stubEnv('PA_SHELL_V3', 'owner');
    vi.stubEnv('OWNER_USER_ID', OWNER);
    expect(paShellEnabled(OWNER)).toBe(true);
    expect(paShellEnabled()).toBe(false);
    expect(paShellEnabled(GUEST)).toBe(false);
    vi.stubEnv('PA_SHELL_V3', 'off');
    expect(paShellEnabled(OWNER)).toBe(false);
    expect(paShellEnabled(OWNER, config)).toBe(true);
    expect(paShellEnabled(OWNER, {})).toBe(false);
    expect(paShellEnabled(OWNER, null)).toBe(false);
  });
});
