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
const auth = vi.hoisted(() => ({ callback: null, unsubscribe: vi.fn() }));
vi.mock('../lib/supabase/client', () => ({ getBrowserSupabase: () => ({ auth: {
  onAuthStateChange: callback => { auth.callback = callback; return { data: { subscription: { unsubscribe: auth.unsubscribe } } }; },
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
const shell = (props = {}, child = h('input', { 'aria-label': '草稿', defaultValue: '' })) => h(AppShell, { enabled: true, ...props }, child);

beforeEach(() => {
  globalThis.React = React;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  navigation.path = '/workspace'; navigation.query = ''; auth.callback = null;
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), clear: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { constructor(callback) { resize = width => callback([{ contentRect: { width } }]); } observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  // jsdom has no top layer: native modal isolation is verified by parent browser tests.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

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
  ['/goalpost', '', null],
])('renders exact active leaf for %s?%s', async (path, query, leaf) => {
  navigation.path = path; navigation.query = query; await render(shell()); await act(async () => resize(1024));
  const active = host.querySelector('.pa-shell-desktop [aria-current="page"]');
  expect(active?.dataset.leaf || null).toBe(leaf);
  expect(navigation.refresh).not.toHaveBeenCalled();
});
it('uses every reviewed route, filters reader and never links unavailable PA', async () => {
  await render(shell()); await act(async () => resize(1024));
  for (const href of ['/workspace', '/goal', '/calendar', '/workspace?view=matrix', '/workspace?view=diary', '/today/health', '/strategic-radar', '/summary', '/review', '/settings/account', '/settings/clipper', '/portal']) {
    expect(host.querySelector(`a[href="${href}"]`)).not.toBeNull();
  }
  expect(host.querySelector('a[href="/pa"]')).toBeNull();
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
const serverAuth = { getUser: vi.fn() };
const getServerSupabase = vi.fn(async () => ({ auth: serverAuth }));
const moduleExports = { exports: {} };
const serverComponents = new Map();
const requireLayout = name => {
  if (name === 'react') return React;
  if (name === 'react/jsx-runtime') return { jsx: (type, props, key) => h(type, { ...props, key }), jsxs: (type, props, key) => h(type, { ...props, key }), Fragment: React.Fragment };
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
afterEach(() => { vi.unstubAllEnvs(); getServerSupabase.mockClear(); serverAuth.getUser.mockReset(); });

it('does not resolve identity when the server shell flag is unconfigured', async () => {
  vi.stubEnv('PA_SHELL_V3', '');
  expect(findShell(await RootLayout({ children: '业务内容' }))).toBeUndefined();
  expect(getServerSupabase).not.toHaveBeenCalled();
});
it('evaluates each server identity independently and sends only the approved boolean and React slots', async () => {
  vi.stubEnv('PA_SHELL_V3', 'owner'); vi.stubEnv('OWNER_USER_ID', OWNER);
  for (const [id, enabled] of [[OWNER, true], [OTHER, false], [undefined, false], [OWNER, true]]) {
    serverAuth.getUser.mockResolvedValue({ data: { user: id ? { id, user_metadata: { private: 'must not serialize' } } : null }, error: null });
    const shellNode = findShell(await RootLayout({ children: '业务内容' }));
    expect(Boolean(shellNode)).toBe(enabled);
    if (enabled) {
      expect(Object.keys(shellNode.props).sort()).toEqual(['children', 'controls', 'enabled']);
      expect(shellNode.props.enabled).toBe(true);
    }
  }
  expect(serverAuth.getUser).toHaveBeenCalledTimes(4);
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
  await render(shell());
  await act(async () => auth.callback('INITIAL_SESSION', { user: { id: OWNER } }));
  await act(async () => auth.callback('TOKEN_REFRESHED', { user: { id: OWNER } }));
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
  const reload = vi.fn();
  const browser = window;
  vi.stubGlobal('window', new Proxy(browser, { get(target, property) {
    if (property === 'location') return { reload };
    const value = Reflect.get(target, property);
    return typeof value === 'function' ? value.bind(target) : value;
  } }));
  await act(async () => auth.callback('INITIAL_SESSION', { user: { id: OWNER } }));
  await act(async () => auth.callback(event === 'SIGNED_OUT' ? event : 'SIGNED_IN', event === 'SIGNED_OUT' ? null : { user: { id: OTHER } }));
  expect(reload).toHaveBeenCalledOnce(); expect(host.querySelector('input')).toBeNull();
  expect(host.querySelector('[role="status"]').textContent).toContain('重新验证');
});
it('returns focus to main if the More trigger became hidden during resize', async () => {
  await render(shell()); await act(async () => resize(320));
  await click(host.querySelector('.pa-shell-mobile [aria-haspopup="dialog"]'));
  await act(async () => resize(1024));
  await key(host.querySelector('dialog button'), 'Escape');
  expect(document.activeElement).toBe(host.querySelector('.r05-shell-main'));
});
