// /settings/account as the "账号与安全" sub-page (design 2026-10-18 §2/§8 jsdom): unified header with
// back → /settings, #profile and #security anchor targets, all forms kept, and no channels link,
// no "更多设置", no sign-out (both moved to the hub).
// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const zh = JSON.parse(readFileSync(resolve(process.cwd(), 'messages/zh-CN.json'), 'utf8'));
// One stable translator per namespace: the page's effects depend on `t`, so a fresh function per render would loop.
const translators = new Map();
vi.mock('next-intl', () => ({
  useTranslations: ns => {
    if (!translators.has(ns)) translators.set(ns, (key, vars) => { const v = key.split('.').reduce((o, k) => o?.[k], zh[ns]); if (v === undefined) throw new Error(`missing ${ns}.${key}`); return typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (_, k) => vars?.[k] ?? `{${k}}`) : v; });
    return translators.get(ns);
  },
  useLocale: () => 'zh-CN',
}));
vi.mock('../lib/supabase/client', () => ({ getBrowserSupabase: () => ({
  auth: { getUser: async () => ({ data: { user: { id: 'u1', email: 'me@example.com' } }, error: null }) },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { display_name: 'Osborn', locale: 'zh-CN', timezone: 'Asia/Shanghai', plan: 'free' }, error: null }) }) }) }),
}) }));
vi.mock('../components/AccountIdentitySettings', () => ({ default: () => React.createElement('div', { 'data-identities': true }) }));
import AccountSettingsPage from '../app/settings/account/page.js';

let root, host;
beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const render = async () => { await act(async () => root.render(<AccountSettingsPage />)); await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };

describe('/settings/account (账号与安全)', () => {
  it('uses the unified header: back → /settings with aria-label, breadcrumb 设置 › 账号与安全, h1', async () => {
    await render();
    const header = host.querySelector('header.pa-settings-head');
    expect(header).not.toBeNull();
    expect(header.querySelector('a[href="/settings"]').getAttribute('aria-label')).toBe(zh.settings.backToSettings);
    expect(header.textContent).toContain(`${zh.settings.hubTitle} › ${zh.settings.groupAccount}`);
    expect(header.querySelector('h1').textContent).toBe(zh.settings.accountTitle);
    expect(host.querySelector('a[href="/"]')).toBeNull();
  });
  it('exposes #profile (profile form) and #security (identities + email + password) anchor targets', async () => {
    await render();
    const profile = host.querySelector('#profile');
    expect(profile).not.toBeNull();
    expect(profile.querySelector('form')).not.toBeNull();
    expect(profile.textContent).toContain(zh.settings.displayName);
    const security = host.querySelector('#security');
    expect(security).not.toBeNull();
    expect(security.querySelector('[data-identities]')).not.toBeNull();
    expect(security.textContent).toContain(zh.settings.changeEmail);
    expect(security.textContent).toContain(zh.settings.changePassword);
    expect(security.querySelectorAll('form')).toHaveLength(2);
    expect(security.querySelector('input[type="email"]')).not.toBeNull();
    expect(security.querySelectorAll('input[type="password"]')).toHaveLength(2);
  });
  it('keeps the current-account card and profile fields; drops channels, "more settings" and sign-out', async () => {
    await render();
    expect(host.textContent).toContain('me@example.com');
    expect(host.textContent).toContain(zh.settings.planFree);
    expect(host.querySelector('select')).not.toBeNull();
    expect(host.querySelector('a[href="/settings/channels"]')).toBeNull();
    expect(host.textContent).not.toContain('更多设置');
    expect(host.querySelector('[data-settings-directory]')).toBeNull();
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).not.toContain(zh.settings.signOut);
  });
});
