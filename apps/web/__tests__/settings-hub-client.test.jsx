// Client islands of the /settings hub (design 2026-10-18 §3): the identity card, the sign-out
// button (moved here from the account page; keeps the scope-aware sign-out path of design §3.7),
// and the desktop anchor nav. jsdom component tests, not browser evidence.
// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const supabase = vi.hoisted(() => ({ user: null, userError: null, profile: null, profileError: null }));
const signOutAndClear = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('next-intl', () => ({ useTranslations: () => key => ({ roleOwner: '所有者', roleUser: '用户', planFree: '免费版', planPro: '专业版', signOut: '退出登录', accountLoadFailed: '无法读取账号信息' })[key] ?? key, useLocale: () => 'zh-CN' }));
vi.mock('../lib/supabase/client', () => ({ getBrowserSupabase: () => ({
  auth: { getUser: async () => ({ data: { user: supabase.user }, error: supabase.userError }), signOut: vi.fn() },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: supabase.profile, error: supabase.profileError }) }) }) }),
}) }));
vi.mock('../lib/local/session-scope', () => ({ signOutAndClear }));
import AccountSummary from '../components/settings/AccountSummary.jsx';
import SignOutButton from '../components/settings/SignOutButton.jsx';
import SettingsHubNav from '../components/settings/SettingsHubNav.jsx';

let root, host;
const render = async node => act(async () => root.render(node));
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  supabase.user = { id: 'u1', email: 'owner@example.com' }; supabase.userError = null;
  supabase.profile = { display_name: 'Osborn', locale: 'zh-CN', timezone: 'Asia/Shanghai', plan: 'pro' }; supabase.profileError = null;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('AccountSummary', () => {
  it('shows the letter avatar, display name, email and "role · plan · language" from the profile', async () => {
    await render(<AccountSummary role="所有者" />);
    expect(host.querySelector('[data-avatar]').textContent).toBe('O');
    expect(host.textContent).toContain('Osborn');
    expect(host.textContent).toContain('owner@example.com');
    expect(host.querySelector('[data-account-line]').textContent).toBe('所有者 · 专业版 · 中文');
  });
  it('shows English for an en profile and the free plan label', async () => {
    supabase.profile = { display_name: 'Bee', locale: 'en', timezone: 'UTC', plan: 'free' };
    await render(<AccountSummary role="用户" />);
    expect(host.querySelector('[data-account-line]').textContent).toBe('用户 · 免费版 · English');
  });
  it('falls back to the email as the name when the profile cannot be read, without blocking the page', async () => {
    supabase.profileError = new Error('rls');
    await render(<AccountSummary role="用户" />);
    expect(host.textContent).toContain('owner@example.com');
    expect(host.querySelector('[data-avatar]').textContent).toBe('O');
    expect(host.textContent).toContain('无法读取账号信息');
  });
  it('renders a placeholder, not an error, when even the user cannot be read', async () => {
    supabase.user = null; supabase.userError = new Error('offline');
    await render(<AccountSummary role="用户" />);
    expect(host.querySelector('[data-avatar]')).not.toBeNull();
    expect(host.querySelector('[data-account-line]').textContent).toContain('用户');
  });
  it('reads only the profile columns the account page reads', () => {
    const source = readFileSync(resolve(process.cwd(), 'components/settings/AccountSummary.jsx'), 'utf8');
    expect(source).toMatch(/^'use client';/m);
    expect(source).toMatch(/from\(['"]profiles['"]\)/);
    expect(source).toMatch(/select\(['"]display_name, locale, timezone, plan['"]\)/);
    expect(source).not.toMatch(/rpc\(|update_own_profile/);
  });
});

describe('SignOutButton', () => {
  it('wires sign out through the scope-aware path and then navigates to /login', async () => {
    const assigned = [];
    const browser = window;
    vi.stubGlobal('window', new Proxy(browser, { get(target, property) {
      if (property === 'location') return { set href(value) { assigned.push(value); } };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    } }));
    await render(<SignOutButton />);
    const button = host.querySelector('button');
    expect(button.textContent).toBe('退出登录');
    expect(button.style.color).toBe('var(--red)');
    await act(async () => button.click());
    expect(signOutAndClear).toHaveBeenCalledOnce();
    expect(Object.keys(signOutAndClear.mock.calls[0][0])).toEqual(['auth']);
    expect(assigned).toEqual(['/login']);
  });
  it('source: scope-aware sign-out, never the bare supabase signOut (migrated from the account page test)', () => {
    const src = readFileSync(resolve(process.cwd(), 'components/settings/SignOutButton.jsx'), 'utf8');
    expect(src).toMatch(/signOutAndClear\(\{\s*auth:\s*getBrowserSupabase\(\)\.auth\s*\}\)/);
    expect(src).not.toMatch(/supabase\.auth\.signOut\(\)/);
    expect(src).toMatch(/\/login/);
  });
});

describe('SettingsHubNav', () => {
  it('renders one anchor per group with the first current, and follows the hash', async () => {
    const items = [{ id: 'group-account', label: '账号与安全' }, { id: 'group-connect', label: '连接' }];
    await render(<SettingsHubNav items={items} label="设置" />);
    const links = [...host.querySelectorAll('nav a')];
    expect(links.map(a => a.getAttribute('href'))).toEqual(['#group-account', '#group-connect']);
    expect(links.map(a => a.getAttribute('aria-current'))).toEqual(['true', null]);
    expect(host.querySelector('nav').getAttribute('aria-label')).toBe('设置');
    await act(async () => { window.location.hash = '#group-connect'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect([...host.querySelectorAll('nav a')].map(a => a.getAttribute('aria-current'))).toEqual([null, 'true']);
  });
});
