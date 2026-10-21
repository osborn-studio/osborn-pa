// Component tests in jsdom; not authenticated browser or production E2E evidence.
// @vitest-environment jsdom
import React, { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';

const navigation = vi.hoisted(() => ({ path: '/workspace', query: '', refresh: vi.fn() }));
const router = { refresh: navigation.refresh };
vi.mock('next/navigation', () => ({
  usePathname: () => navigation.path,
  useSearchParams: () => new URLSearchParams(navigation.query),
  useRouter: () => router,
}));
vi.mock('next/link', () => ({ default: ({ children, ...props }) => React.createElement('a', props, children) }));
vi.mock('next-intl', () => ({ useTranslations: () => key => key }));
vi.mock('../components/lib', () => ({ S: { hBtn: {} }, I: new Proxy({}, { get: () => () => null }) }));
const auth = vi.hoisted(() => ({ callback: null, unsubscribe: vi.fn(), unavailable: false, subscribe: null }));
vi.mock('../lib/supabase/client', () => ({ getBrowserSupabase: () => ({ auth: {
  onAuthStateChange: callback => {
    if (auth.unavailable) throw new Error('auth unavailable');
    auth.callback = callback;
    if (auth.subscribe) return auth.subscribe(callback);
    return { data: { subscription: { unsubscribe: auth.unsubscribe } } };
  },
} }) }));
import AppShell from '../components/shell/AppShell.jsx';
import { ShellProvider } from '../components/shell/ShellContext.jsx';
import BottomNav from '../components/BottomNav.jsx';
import AppHeaderNav from '../components/AppHeaderNav.jsx';

const h = React.createElement;
let root, host, resize;
const render = async node => act(async () => root.render(node));
const click = async node => act(async () => node.click());
const key = async (node, value, shiftKey = false) => act(async () => node.dispatchEvent(new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true })));
const shell = (props = {}, child = h('input', { 'aria-label': '草稿', defaultValue: '' })) => h(AppShell, { enabled: true, serverIdentity: OWNER, ...props }, child);
const sessionFor = id => ({ user: { id } });
const emitAuth = async (event, session) => act(async () => {
  // auth-js awaits subscribers, including during recovery/initialization. Never
  // return a promise that waits for another SDK auth call from this callback.
  expect(auth.callback(event, session)).toBeUndefined();
});
function mockReload() {
  const reload = vi.fn(() => {
    // Assert at navigation time, not just after React's act() has flushed.
    expect(host.querySelector('input')).toBeNull();
    expect(host.querySelector('[role="status"]')).not.toBeNull();
  });
  const browser = window;
  vi.stubGlobal('window', new Proxy(browser, { get(target, property) {
    if (property === 'location') return { reload };
    const value = Reflect.get(target, property);
    return typeof value === 'function' ? value.bind(target) : value;
  } }));
  return reload;
}

beforeEach(() => {
  globalThis.React = React;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  navigation.path = '/workspace'; navigation.query = ''; auth.callback = null; auth.unavailable = false; auth.subscribe = null;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), clear: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { constructor(callback) { resize = width => callback([{ contentRect: { width } }]); } observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  // jsdom has no top layer: native modal isolation is verified by parent browser tests.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('fails closed and preserves legacy navigation outside an enabled context', async () => {
  const legacy = h(React.Fragment, null, h(AppHeaderNav, { currentPath: '/workspace' }), h(BottomNav));
  await render(legacy); const original = host.innerHTML;
  await render(h(ShellProvider, { enabled: false }, legacy)); expect(host.innerHTML).toBe(original);
  await render(h(ShellProvider, { enabled: true }, legacy));
  expect(host.querySelector('.pa-bottom-nav')).toBeNull();
  expect(host.querySelectorAll('.app-header-nav a')).toHaveLength(0);
  expect(host.querySelectorAll('.app-header-nav button')).toHaveLength(2);
});
it.each(['/login', '/register', '/auth/reset', '/reset'])('keeps %s outside the shell', async path => {
  navigation.path = path; await render(shell()); expect(host.querySelector('.r05-shell')).toBeNull();
});
it('disabled shell adds no wrapper DOM', async () => {
  await render(shell({ enabled: false })); expect(host.children).toHaveLength(1); expect(host.firstChild.tagName).toBe('INPUT');
});
it.each([
  ['/workspace', 'view=priority&date=2026-09-13', 'priority'],
  ['/workspace', 'view=diary', 'diary'], ['/workspace', 'view=board', 'goal'],
  ['/workspace', 'view=schedule', 'calendar'], ['/today/health', 'section=nutrition', 'health'],
  ['/knowledge', 'open=canonical%2Fid', 'knowledge'], ['/review', 'lane=execution', 'review'],
  // Settings hub (design 2026-10-18 §2): the hub and its aliases highlight the one `account` leaf.
  ['/settings', '', 'account'], ['/settings/account', '', 'account'], ['/settings/channels', '', 'account'],
  ['/settings/clipper', '', 'clipper'], ['/goalpost', '', null],
])('renders exact active leaf for %s?%s', async (path, query, leaf) => {
  navigation.path = path; navigation.query = query; await render(shell()); await act(async () => resize(1024));
  const active = host.querySelector('.pa-shell-desktop [aria-current="page"]');
  expect(active?.dataset.leaf || null).toBe(leaf);
  expect(navigation.refresh).not.toHaveBeenCalled();
});
it('uses every reviewed route, filters reader and never links unavailable PA', async () => {
  await render(shell()); await act(async () => resize(1024));
  for (const href of ['/workspace', '/goal', '/calendar', '/workspace?view=matrix', '/workspace?view=diary', '/today/health', '/strategic-radar', '/summary', '/review', '/settings', '/settings/clipper', '/portal']) {
    expect(host.querySelector(`a[href="${href}"]`)).not.toBeNull();
  }
  expect(host.querySelector('a[href="/pa"]')).toBeNull();
  expect(host.querySelector('a[href="/settings/account"]')).toBeNull(); // the hub is the only settings entry; aliases resolve, they are not links
  expect(host.querySelector('a[href="/knowledge/reader"]')).toBeNull();
  expect(host.querySelector('[aria-label="PA 尚未开放"]').disabled).toBe(true);
  await render(shell({ capabilities: { 'knowledge-reader-v2': true } }));
  expect(host.querySelector('a[href="/knowledge/reader"]')).not.toBeNull();
});
it('keeps search/settings callbacks, settings ref and expanded state', async () => {
  const search = vi.fn(), settings = vi.fn(), ref = React.createRef();
  await render(h(ShellProvider, { enabled: true }, h(AppHeaderNav, { onSearch: search, onSettings: settings, settingsRef: ref, settingsOpen: true })));
  await click(host.querySelector('[aria-label="搜索"]')); await click(ref.current);
  expect(search).toHaveBeenCalledOnce(); expect(settings).toHaveBeenCalledOnce();
  expect(ref.current.getAttribute('aria-expanded')).toBe('true');
});
it('opens More, traps both Tab directions, closes on Escape/backdrop and returns focus', async () => {
  await render(shell()); await act(async () => resize(320));
  const trigger = host.querySelector('.pa-shell-mobile [aria-haspopup="dialog"]');
  trigger.focus(); await click(trigger);
  const dialog = host.querySelector('dialog'); const close = dialog.querySelector('button');
  expect(dialog.open).toBe(true); expect(document.activeElement).toBe(close);
  for (const href of ['/workspace', '/goal', '/calendar']) expect(dialog.querySelector(`a[href="${href}"]`)).not.toBeNull();
  const last = [...dialog.querySelectorAll('a, button')].at(-1);
  await key(close, 'Tab', true); expect(document.activeElement).toBe(last);
  await key(last, 'Tab'); expect(document.activeElement).toBe(close);
  await key(close, 'Escape'); expect(dialog.open).toBe(false); expect(document.activeElement).toBe(trigger);
  await click(trigger); await click(dialog); expect(dialog.open).toBe(false); expect(document.activeElement).toBe(trigger);
});
it.each(['close-first', 'resize-first'])('returns focus to visible main when More closes around mobile resize: %s', async order => {
  await render(shell()); await act(async () => resize(390));
  const trigger = host.querySelector('.pa-shell-mobile [aria-haspopup="dialog"]');
  trigger.focus(); await click(trigger);
  const close = host.querySelector('dialog button');
  if (order === 'close-first') {
    await key(close, 'Escape'); expect(document.activeElement).toBe(trigger);
    await act(async () => resize(1440));
  } else {
    await act(async () => resize(1440)); await key(close, 'Escape');
  }
  expect(host.querySelector('dialog').open).toBe(false);
  expect(document.activeElement).toBe(host.querySelector('.r05-shell-main'));
});
it('retains the same unsaved business input across More, route state updates and every breakpoint', async () => {
  let mounts = 0;
  function BusinessForm() { const [value, setValue] = useState(''); useEffect(() => { mounts++; }, []); return h('input', { value, onChange: e => setValue(e.target.value), 'aria-label': '业务草稿' }); }
  const child = h(BusinessForm);
  await render(shell({}, child)); const input = host.querySelector('input');
  // Drive the actual controlled form state through React's input event handler.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '未保存内容');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  for (const width of [1440, 864, 863, 701, 700, 320, 1024]) {
    await act(async () => resize(width)); expect(host.querySelector('input')).toBe(input); expect(input.value).toBe('未保存内容');
  }
  await act(async () => resize(320)); await click(host.querySelector('.pa-shell-mobile [aria-haspopup="dialog"]'));
  expect(host.querySelector('input')).toBe(input); expect(mounts).toBe(1);
});

// Execute the actual async RootLayout after JSX-only compilation. Server dependencies
// are injected here; this is server component unit coverage, not a Supabase request.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb';
// Compile in Node's realm: jsdom's Uint8Array differs from Node TextEncoder's realm.
const compile = path => execFileSync(process.execPath, ['--input-type=module', '-e', `
  import { transformSync } from 'esbuild';
  import { readFileSync } from 'node:fs';
  process.stdout.write(transformSync(readFileSync(0, 'utf8'), { loader: 'jsx', format: 'cjs', jsx: 'automatic' }).code);
`], { input: readFileSync(new URL(path, import.meta.url), 'utf8'), encoding: 'utf8' });
const layoutCode = compile('../app/layout.js');
const policyModule = { exports: {} };
new Function('require', 'module', 'exports', compile('../lib/shell/rollout.js'))(() => ({}), policyModule, policyModule.exports);
const { paShellEnabled } = policyModule.exports;
const sourcePolicyModule = { exports: {} };
new Function('require', 'module', 'exports', compile('../app/api/lib/knowledge/source-policy-rollout.js'))(() => ({}), sourcePolicyModule, sourcePolicyModule.exports);
const ownerModule = { exports: {} };
new Function('require', 'module', 'exports', compile('../app/api/lib/auth/owner-integration.js'))(() => ({}), ownerModule, ownerModule.exports);
// The real reader rollout + feature-flag chain; only the has_feature lookup is a double (injected
// through featureEnabled's documented `deps.hasFeature`, so no database client is created).
const grants = new Set();
const flagModule = { exports: {} };
new Function('require', 'module', 'exports', compile('../app/api/lib/auth/feature-flag.js'))(name => {
  if (name === './feature-grant.js') return { featureEnabled: async () => { throw new Error('no database in unit tests'); } };
  throw new Error(`unexpected require ${name}`);
}, flagModule, flagModule.exports);
const hasFeature = async (userId, feature) => grants.has(`${userId}:${feature}`);
const flagWithGrants = { ...flagModule.exports, featureEnabled: (flag, userId, env, deps) => flagModule.exports.featureEnabled(flag, userId, env, { hasFeature, ...deps }) };
const readerModule = { exports: {} };
new Function('require', 'module', 'exports', compile('../app/api/lib/knowledge/reader-rollout.js'))(name => {
  if (name === '../auth/feature-flag.js') return flagWithGrants;
  throw new Error(`unexpected require ${name}`);
}, readerModule, readerModule.exports);
const serverAuth = { getUser: vi.fn() };
const getServerSupabase = vi.fn(async () => ({ auth: serverAuth }));
const moduleExports = { exports: {} };
const serverComponents = new Map();
const requireLayout = name => {
  if (name === 'react') return React;
  if (name === 'react/jsx-runtime') return { jsx: (type, props, key) => h(type, { ...props, key }), jsxs: (type, props, key) => h(type, { ...props, key }), Fragment: React.Fragment };
  if (name === './api/lib/knowledge/source-policy-rollout.js') return sourcePolicyModule.exports;
  if (name === './api/lib/auth/owner-integration.js') return ownerModule.exports;
  if (name === './api/lib/knowledge/reader-rollout.js') return readerModule.exports;
  if (name === '../lib/shell/rollout') return { paShellEnabled };
  if (name === '../lib/supabase/server') return { getServerSupabase };
  if (name === 'next-intl/server') return { getLocale: async () => 'zh', getMessages: async () => ({}) };
  if (name === 'next-intl') return { NextIntlClientProvider: 'translations' };
  if (name.endsWith('.css')) return {};
  if (!serverComponents.has(name)) serverComponents.set(name, () => null);
  return { default: serverComponents.get(name), __esModule: true };
};
new Function('require', 'module', 'exports', layoutCode)(requireLayout, moduleExports, moduleExports.exports);
const RootLayout = moduleExports.exports.default;
function findShell(node) {
  if (!React.isValidElement(node)) return undefined;
  if (node.type === serverComponents.get('../components/shell/AppShell')) return node;
  return React.Children.toArray(node.props.children).map(findShell).find(Boolean);
}
afterEach(() => { vi.unstubAllEnvs(); getServerSupabase.mockClear(); serverAuth.getUser.mockReset(); grants.clear(); });

it('does not resolve identity when the server shell flag is unconfigured', async () => {
  vi.stubEnv('PA_SHELL_V3', '');
  expect(findShell(await RootLayout({ children: '业务内容' }))).toBeUndefined();
  expect(getServerSupabase).not.toHaveBeenCalled();
});
it('sends only the approved boolean, opaque server identity and React slots', async () => {
  vi.stubEnv('PA_SHELL_V3', 'owner'); vi.stubEnv('OWNER_USER_ID', OWNER);
  for (const [id, enabled] of [[OWNER, true], [OTHER, false], [undefined, false], [OWNER, true]]) {
    serverAuth.getUser.mockResolvedValue({ data: { user: id ? { id, user_metadata: { private: 'must not serialize' } } : null }, error: null });
    const shellNode = findShell(await RootLayout({ children: '业务内容' }));
    expect(Boolean(shellNode)).toBe(enabled);
    if (enabled) {
      expect(Object.keys(shellNode.props).sort()).toEqual(['capabilities', 'children', 'controls', 'enabled', 'serverIdentity']);
      expect(shellNode.props.enabled).toBe(true);
      expect(shellNode.props.capabilities).toEqual({ 'knowledge-source-settings': false, 'llm-settings': true, 'knowledge-reader-v2': false, 'brain-reading': true });
      expect(shellNode.props.serverIdentity).toBe(id);
    }
  }
  expect(serverAuth.getUser).toHaveBeenCalledTimes(4);
});
it.each([[OWNER.toUpperCase(), true], [` ${OWNER} `, true], ['', false], [OTHER, false]])('derives the llm-settings capability with isOwnerUser for OWNER_USER_ID=%j → %s (design 2026-10-18 §5, audit r2-3)', async (owner, expected) => {
  // 'on' + NODE_ENV=test enables the shell for any UUID, so the capability is observable independently of the shell gate.
  vi.stubEnv('PA_SHELL_V3', 'on'); vi.stubEnv('OWNER_USER_ID', owner);
  serverAuth.getUser.mockResolvedValue({ data: { user: { id: OWNER } }, error: null });
  expect(findShell(await RootLayout({ children: '内容' })).props.capabilities['llm-settings']).toBe(expected);
});
it.each(['off', 'invalid'])('retains legacy layout for configured disabled mode %s', async mode => {
  vi.stubEnv('PA_SHELL_V3', mode);
  serverAuth.getUser.mockResolvedValue({ data: { user: { id: OWNER } }, error: null });
  expect(findShell(await RootLayout({ children: '业务内容' }))).toBeUndefined();
});
it('fails closed for Supabase errors, missing data and exceptions', async () => {
  vi.stubEnv('PA_SHELL_V3', 'owner'); vi.stubEnv('OWNER_USER_ID', OWNER);
  for (const result of [{ data: { user: { id: OWNER } }, error: new Error('expired') }, {}, { data: { user: null }, error: null }]) {
    serverAuth.getUser.mockResolvedValue(result);
    expect(findShell(await RootLayout({ children: '业务内容' }))).toBeUndefined();
  }
  serverAuth.getUser.mockRejectedValue(new Error('network unavailable'));
  expect(findShell(await RootLayout({ children: '业务内容' }))).toBeUndefined();
});
it('revalidates token refresh without deriving enablement on the client and cleans up the listener', async () => {
  vi.useFakeTimers();
  await render(shell());
  await act(async () => auth.callback('INITIAL_SESSION', { user: { id: OWNER } }));
  await act(async () => auth.callback('TOKEN_REFRESHED', { user: { id: OWNER } }));
  await act(async () => vi.runOnlyPendingTimers());
  expect(navigation.refresh).toHaveBeenCalledOnce();
  await render(shell({ enabled: false })); expect(auth.unsubscribe).toHaveBeenCalledOnce();
});
it('closes More when the URL changes, preserving the business child position', async () => {
  await render(shell()); await act(async () => resize(320));
  await click(host.querySelector('.pa-shell-mobile [aria-haspopup="dialog"]'));
  const input = host.querySelector('input');
  navigation.query = 'view=matrix&open=unchanged'; await render(shell());
  expect(host.querySelector('dialog').open).toBe(false);
  expect(host.querySelector('input')).toBe(input);
  expect(host.querySelector('.pa-shell-mobile [data-active="true"]').textContent).toBe('行动');
});
it.each(['SIGNED_OUT', 'account-change'])('discards the business tree before reloading after %s', async event => {
  await render(shell());
  const reload = mockReload();
  await act(async () => auth.callback('INITIAL_SESSION', { user: { id: OWNER } }));
  await act(async () => auth.callback(event === 'SIGNED_OUT' ? event : 'SIGNED_IN', event === 'SIGNED_OUT' ? null : { user: { id: OTHER } }));
  expect(reload).toHaveBeenCalledOnce(); expect(host.querySelector('input')).toBeNull();
  expect(host.querySelector('[role="status"]').textContent).toContain('重新验证');
});

it('preserves the business tree for recovery SIGNED_IN(owner) before INITIAL_SESSION(owner)', async () => {
  const reload = mockReload();
  // Repeat fresh documents: a per-effect "reload once" guard alone cannot fix this bug.
  for (let documentIndex = 0; documentIndex < 3; documentIndex++) {
    await render(shell({ key: documentIndex }));
    const input = host.querySelector('input'); input.value = '未保存草稿';
    await emitAuth('SIGNED_IN', sessionFor(OWNER));
    await emitAuth('INITIAL_SESSION', sessionFor(OWNER));
    for (let i = 0; i < 5; i++) await emitAuth('SIGNED_IN', sessionFor(OWNER));
    expect(host.querySelector('input')).toBe(input);
    expect(input.value).toBe('未保存草稿');
  }
  expect(reload).not.toHaveBeenCalled(); expect(navigation.refresh).not.toHaveBeenCalled();
});

it.each(['pending', 'complete'])('handles the installed auth-js SDK with initialization %s at subscription', async initialization => {
  // Real SDK + isolated memory storage, no network/GoTrue/browser claim. Gate the
  // storage read so onAuthStateChange registers while initializePromise is pending.
  const { GoTrueClient } = await import('@supabase/auth-js');
  let release, initialDelivered;
  const storageReady = new Promise(resolve => { release = resolve; });
  const initial = new Promise(resolve => { initialDelivered = resolve; });
  const storageKey = `app-shell-regression-${initialization}`;
  const stored = JSON.stringify({ ...sessionFor(OWNER), access_token: 'test-only', refresh_token: 'test-only', expires_at: Math.floor(Date.now() / 1000) + 3600 });
  const fetch = vi.fn(() => { throw new Error('unexpected auth network request'); });
  const client = new GoTrueClient({
    url: 'http://127.0.0.1:1', storageKey, autoRefreshToken: false, detectSessionInUrl: false, fetch,
    storage: { getItem: async key => { await storageReady; return key === storageKey ? stored : null; }, setItem() {}, removeItem() {} },
  });
  const events = [], returns = [];
  auth.subscribe = callback => client.onAuthStateChange((event, session) => {
    events.push(event); returns.push(callback(event, session));
    if (event === 'INITIAL_SESSION') initialDelivered();
  });
  const reload = mockReload();
  try {
    if (initialization === 'complete') { release(); await client.initialize(); }
    await render(shell()); const input = host.querySelector('input');
    await act(async () => { release(); await initial; });
    expect(events).toEqual(initialization === 'pending' ? ['SIGNED_IN', 'INITIAL_SESSION'] : ['INITIAL_SESSION']);
    expect(returns.every(value => value === undefined)).toBe(true);
    expect(host.querySelector('input')).toBe(input);
    expect(reload).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  } finally {
    release(); await render(null); await client.dispose(); auth.subscribe = null;
  }
});

it.each(['SIGNED_IN', 'INITIAL_SESSION', 'TOKEN_REFRESHED'])('detects a startup account switch on %s before any owner initial event', async event => {
  const reload = mockReload(); await render(shell());
  await emitAuth(event, sessionFor(OTHER));
  expect(reload).toHaveBeenCalledOnce(); expect(host.querySelector('input')).toBeNull();
  await emitAuth('INITIAL_SESSION', sessionFor(OTHER));
  await emitAuth('SIGNED_IN', sessionFor(OTHER));
  await emitAuth('SIGNED_OUT', null);
  expect(reload).toHaveBeenCalledOnce(); expect(navigation.refresh).not.toHaveBeenCalled();
});

it('handles startup SIGNED_OUT once and never remounts business after late events', async () => {
  const reload = mockReload(); await render(h(React.StrictMode, null, shell()));
  await emitAuth('SIGNED_OUT', null);
  await emitAuth('SIGNED_OUT', null);
  await emitAuth('INITIAL_SESSION', sessionFor(OWNER));
  expect(reload).toHaveBeenCalledOnce(); expect(host.querySelector('input')).toBeNull();
});

it.each(['TOKEN_REFRESHED', 'USER_UPDATED'])('defers startup %s revalidation outside the SDK callback', async event => {
  vi.useFakeTimers(); const reload = mockReload(); await render(shell());
  const input = host.querySelector('input');
  await emitAuth(event, sessionFor(OWNER));
  expect(navigation.refresh).not.toHaveBeenCalled();
  await emitAuth('INITIAL_SESSION', sessionFor(OWNER));
  await act(async () => vi.runOnlyPendingTimers());
  expect(navigation.refresh).toHaveBeenCalledOnce(); expect(reload).not.toHaveBeenCalled();
  expect(host.querySelector('input')).toBe(input);
});

it.each([null, undefined, {}, { user: {} }, sessionFor(''), sessionFor(42), sessionFor('not-a-uuid')])(
  'clears business without automatic reload retries for missing/malformed initial session %j', async session => {
    const reload = mockReload();
    for (let documentIndex = 0; documentIndex < 3; documentIndex++) {
      await render(shell({ key: documentIndex }));
      await emitAuth('INITIAL_SESSION', session);
      await emitAuth('INITIAL_SESSION', session);
      await emitAuth('SIGNED_IN', sessionFor(OWNER));
      expect(host.querySelector('input')).toBeNull();
      expect(host.querySelector('[role="status"]').textContent).toContain('刷新页面');
    }
    expect(reload).not.toHaveBeenCalled(); expect(navigation.refresh).not.toHaveBeenCalled();
  },
);

it('does not depend on INITIAL_SESSION arriving to recognize same identity or a switch', async () => {
  const reload = mockReload(); await render(shell()); const input = host.querySelector('input');
  await emitAuth('SIGNED_IN', sessionFor(OWNER));
  await emitAuth('SIGNED_IN', sessionFor(OWNER));
  expect(host.querySelector('input')).toBe(input); expect(reload).not.toHaveBeenCalled();
  await emitAuth('SIGNED_IN', sessionFor(OTHER)); expect(reload).toHaveBeenCalledOnce();
});

it.each(['SIGNED_IN', 'SIGNED_OUT'])('still handles a real %s after an inconclusive initial session', async event => {
  const reload = mockReload(); await render(shell());
  await emitAuth('INITIAL_SESSION', null);
  expect(reload).not.toHaveBeenCalled(); expect(host.querySelector('input')).toBeNull();
  await emitAuth(event, event === 'SIGNED_OUT' ? null : sessionFor(OTHER));
  await emitAuth(event, event === 'SIGNED_OUT' ? null : sessionFor(OTHER));
  expect(reload).toHaveBeenCalledOnce();
});

it('ignores stale callbacks and cancels queued revalidation after server disablement', async () => {
  vi.useFakeTimers(); const reload = mockReload(); await render(shell());
  const staleCallback = auth.callback;
  await emitAuth('TOKEN_REFRESHED', sessionFor(OWNER));
  await render(shell({ enabled: false }));
  await act(async () => { staleCallback('SIGNED_OUT', null); vi.runOnlyPendingTimers(); });
  expect(host.querySelector('input')).not.toBeNull(); expect(host.querySelector('.r05-shell')).toBeNull();
  expect(reload).not.toHaveBeenCalled(); expect(navigation.refresh).not.toHaveBeenCalled();
});

it('cancels queued token revalidation when an account switch clears business effects', async () => {
  vi.useFakeTimers(); const cleanup = vi.fn();
  function Business() { useEffect(() => cleanup, []); return h('input'); }
  const reload = mockReload();
  await render(shell({}, h(Business)));
  await emitAuth('TOKEN_REFRESHED', sessionFor(OWNER));
  await emitAuth('SIGNED_IN', sessionFor(OTHER));
  await act(async () => vi.runOnlyPendingTimers());
  expect(cleanup).toHaveBeenCalledOnce(); expect(reload).toHaveBeenCalledOnce();
  expect(cleanup.mock.invocationCallOrder[0]).toBeLessThan(reload.mock.invocationCallOrder[0]);
  expect(navigation.refresh).not.toHaveBeenCalled();
});

it.each([undefined, 'not-a-uuid'])('fails closed without automatic reload when the server comparison identity is %s', async serverIdentity => {
  const reload = mockReload(); await render(shell({ serverIdentity }));
  expect(auth.callback).toBeNull(); expect(host.querySelector('input')).toBeNull();
  expect(reload).not.toHaveBeenCalled();
});

it('cannot enable a server-disabled shell with an identity and fails closed if listener setup throws', async () => {
  const reload = mockReload(); await render(shell({ enabled: false }));
  expect(auth.callback).toBeNull(); expect(host.querySelector('.r05-shell')).toBeNull();
  auth.unavailable = true; await render(shell());
  expect(host.querySelector('.r05-shell')).toBeNull(); expect(reload).not.toHaveBeenCalled();
});
it('returns focus to main if the More trigger became hidden during resize', async () => {
  await render(shell()); await act(async () => resize(320));
  await click(host.querySelector('.pa-shell-mobile [aria-haspopup="dialog"]'));
  await act(async () => resize(1024));
  await key(host.querySelector('dialog button'), 'Escape');
  expect(document.activeElement).toBe(host.querySelector('.r05-shell-main'));
});


it('allows the login page after an inconclusive client session', async () => {
  await render(shell());
  await act(async () => auth.callback('INITIAL_SESSION', null));
  expect(host.querySelector('[role="status"]')).not.toBeNull();
  navigation.path = '/login';
  await render(shell({}, h('input', { 'aria-label': '登录表单' })));
  expect(host.querySelector('[aria-label="登录表单"]')).not.toBeNull();
  expect(host.querySelector('.pa-app-shell')).toBeNull();
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it('shows source settings only when the server capability is enabled', async () => {
  await render(shell()); await act(async () => resize(1024));
  expect(host.querySelector('a[href="/settings/sources"]')).toBeNull();
  await render(shell({ capabilities: { 'knowledge-source-settings': true } }));
  expect(host.querySelector('a[href="/settings/sources"]')).not.toBeNull();
  await render(shell({ capabilities: { 'knowledge-source-settings': false } }));
  expect(host.querySelector('a[href="/settings/sources"]')).toBeNull();
});
it('shows LLM settings only with the owner capability', async () => {
  await render(shell()); await act(async () => resize(1024));
  expect(host.querySelector('a[href="/settings/llm"]')).toBeNull();
  await render(shell({ capabilities: { 'llm-settings': true } }));
  expect(host.querySelector('a[href="/settings/llm"]')).not.toBeNull();
});
it('derives source-settings navigation capability from the verified server identity', async () => {
  vi.stubEnv('PA_SHELL_V3', 'owner'); vi.stubEnv('OWNER_USER_ID', OWNER);
  vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS', 'allowlist'); vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS_ALLOWLIST', OWNER);
  serverAuth.getUser.mockResolvedValue({ data: { user: { id: OWNER } }, error: null });
  expect(findShell(await RootLayout({ children: '内容' })).props.capabilities).toEqual({ 'knowledge-source-settings': true, 'llm-settings': true, 'knowledge-reader-v2': false, 'brain-reading': true });
  vi.stubEnv('KNOWLEDGE_SOURCE_SETTINGS_ALLOWLIST', OTHER);
  expect(findShell(await RootLayout({ children: '内容' })).props.capabilities).toEqual({ 'knowledge-source-settings': false, 'llm-settings': true, 'knowledge-reader-v2': false, 'brain-reading': true });
});

// Invitee first-session trace: the Reader entry follows the knowledge_reader grant (KNOWLEDGE_READER_V2
// unset defers to the grant), and 今日阅读 is shown only to the account its API admits (the owner).
it('gives the Reader capability to a granted user with KNOWLEDGE_READER_V2 unset, and not to one without the grant', async () => {
  vi.stubEnv('PA_SHELL_V3', 'on'); vi.stubEnv('OWNER_USER_ID', OWNER); vi.stubEnv('KNOWLEDGE_READER_V2', '');
  grants.add(`${OTHER}:knowledge_reader`);
  serverAuth.getUser.mockResolvedValue({ data: { user: { id: OTHER } }, error: null });
  let caps = findShell(await RootLayout({ children: '内容' })).props.capabilities;
  expect(caps['knowledge-reader-v2']).toBe(true);
  expect(caps['brain-reading']).toBe(false);
  expect(caps['llm-settings']).toBe(false);
  grants.clear();
  caps = findShell(await RootLayout({ children: '内容' })).props.capabilities;
  expect(caps['knowledge-reader-v2']).toBe(false);
  // The owner holds the bootstrap grant: Reader and 今日阅读 both appear.
  grants.add(`${OWNER}:knowledge_reader`);
  serverAuth.getUser.mockResolvedValue({ data: { user: { id: OWNER } }, error: null });
  caps = findShell(await RootLayout({ children: '内容' })).props.capabilities;
  expect(caps).toEqual({ 'knowledge-source-settings': false, 'llm-settings': true, 'knowledge-reader-v2': true, 'brain-reading': true });
  // 'off' stays a kill switch even with the grant.
  vi.stubEnv('KNOWLEDGE_READER_V2', 'off');
  expect(findShell(await RootLayout({ children: '内容' })).props.capabilities['knowledge-reader-v2']).toBe(false);
});
it('renders the Reader and 今日阅读 entries only with their capabilities', async () => {
  await render(shell()); await act(async () => resize(1024));
  expect(host.querySelector('a[href="/knowledge/today"]')).toBeNull();
  expect(host.querySelector('a[href="/knowledge/reader"]')).toBeNull();
  await render(shell({ capabilities: { 'brain-reading': true, 'knowledge-reader-v2': true } }));
  expect(host.querySelector('a[href="/knowledge/today"]')).not.toBeNull();
  expect(host.querySelector('a[href="/knowledge/reader"]')).not.toBeNull();
  await render(shell({ capabilities: { 'brain-reading': false, 'knowledge-reader-v2': true } }));
  expect(host.querySelector('a[href="/knowledge/today"]')).toBeNull();
});
