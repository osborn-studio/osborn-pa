// @vitest-environment jsdom
// W1 design §3.6: /settings/account for an account with app_metadata.password_change_required. The banner shows,
// the password form posts to /api/account/password (decided by GoTrue's live value at submit time), the session
// is refreshed and the app opens; an account without the flag keeps using updateUser.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const zh = JSON.parse(readFileSync(resolve(process.cwd(), 'messages/zh-CN.json'), 'utf8'));
const translators = new Map();
vi.mock('next-intl', () => ({
  useTranslations: ns => {
    if (!translators.has(ns)) translators.set(ns, (key, vars) => { const v = key.split('.').reduce((o, k) => o?.[k], zh[ns]); if (v === undefined) throw new Error(`missing ${ns}.${key}`); return typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (_, k) => vars?.[k] ?? `{${k}}`) : v; });
    return translators.get(ns);
  },
  useLocale: () => 'zh-CN',
}));
const auth = { getUser: vi.fn(), updateUser: vi.fn(), refreshSession: vi.fn() };
vi.mock('../lib/supabase/client', () => ({ getBrowserSupabase: () => ({
  auth,
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { display_name: 'Osborn', locale: 'zh-CN', timezone: 'Asia/Shanghai', plan: 'free' }, error: null }) }) }) }),
}) }));
vi.mock('../components/AccountIdentitySettings', () => ({ default: () => React.createElement('div', { 'data-identities': true }) }));
import AccountSettingsPage from '../app/settings/account/page.js';

let root, host, fetchMock, assign, flagged;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const setValue = async (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const user = () => ({ id: 'u1', email: 'me@example.com', app_metadata: flagged ? { password_change_required: true } : {} });
const pwForm = () => [...host.querySelectorAll('form')].find(f => f.querySelector('input[type="password"]'));
const submitPassword = async (a, b = a) => {
  const [pw, pw2] = pwForm().querySelectorAll('input[type="password"]');
  await setValue(pw, a); await setValue(pw2, b);
  await act(async () => pwForm().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
};
const render = async () => { await act(async () => root.render(<AccountSettingsPage />)); await flush(); };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  flagged = true;
  auth.getUser.mockReset().mockImplementation(async () => ({ data: { user: user() }, error: null }));
  auth.updateUser.mockReset().mockResolvedValue({ error: null });
  auth.refreshSession.mockReset().mockResolvedValue({ data: {}, error: null });
  fetchMock = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  assign = vi.fn();
  vi.stubGlobal('location', { assign, search: '', href: 'http://localhost/settings/account', origin: 'http://localhost' });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('/settings/account with a temporary password', () => {
  it('shows the banner only for a flagged account', async () => {
    await render();
    expect(host.querySelector('[data-password-change-required]').textContent).toContain(zh.settings.passwordChangeRequiredTitle);
    await act(async () => root.unmount()); root = createRoot(host); flagged = false;
    await render();
    expect(host.querySelector('[data-password-change-required]')).toBeNull();
  });
  it('flagged: posts the new password to the server, refreshes the session, then opens the app (never updateUser)', async () => {
    await render();
    await submitPassword('a brand new password');
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/account/password');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(init.body)).toEqual({ password: 'a brand new password' });
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(auth.refreshSession.mock.invocationCallOrder[0]);
    expect(assign).toHaveBeenCalledWith('/');
    expect(host.textContent).toContain(zh.settings.passwordChangeDone);
  });
  it('a failed session refresh sends the user to /login (the password is already changed)', async () => {
    auth.refreshSession.mockResolvedValueOnce({ data: null, error: { message: 'x' } });
    await render();
    await submitPassword('a brand new password');
    expect(assign).toHaveBeenCalledWith('/login');
  });
  it('server refusals show a stable message, keep the form and do not navigate; a retry only re-posts', async () => {
    await render();
    for (const [body, status, key] of [
      [{ ok: false, code: 'PASSWORD_UNCHANGED' }, 422, 'passwordChangeUnchanged'],
      [{ ok: false, code: 'PASSWORD_REJECTED' }, 422, 'passwordChangeRejected'],
      [{ ok: false, code: 'PASSWORD_CHANGE_FAILED' }, 502, 'passwordChangeFailed'],
    ]) {
      fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
      await submitPassword('a brand new password');
      expect(host.textContent).toContain(zh.settings[key]);
    }
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await submitPassword('a brand new password');
    expect(host.textContent).toContain(zh.settings.passwordChangeFailed);
    expect(assign).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(pwForm().querySelectorAll('input[type="password"]')).toHaveLength(2);
    await submitPassword('a brand new password');
    expect(assign).toHaveBeenCalledWith('/');
  });
  it('409 PASSWORD_CHANGE_NOT_REQUIRED (finished in another tab / response lost) counts as done', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, code: 'PASSWORD_CHANGE_NOT_REQUIRED' }, { status: 409 }));
    await render();
    await submitPassword('a brand new password');
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/');
  });
  it('validates locally before any request: too short, mismatch, longer than 72', async () => {
    await render();
    await submitPassword('short');
    expect(host.textContent).toContain('至少');
    await submitPassword('a brand new password', 'a brand new passwore');
    await submitPassword('x'.repeat(73));
    expect(host.textContent).toContain('72');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('the path follows the live value at submit time: page loaded flagged but cleared elsewhere -> updateUser', async () => {
    await render();
    flagged = false;
    await submitPassword('a brand new password');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'a brand new password' });
    expect(assign).not.toHaveBeenCalled();
  });
  it('a failed live lookup stops the submit: neither updateUser nor the server route', async () => {
    await render();
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'down' } });
    await submitPassword('a brand new password');
    expect(host.textContent).toContain(zh.settings.passwordChangeFailed);
    auth.getUser.mockRejectedValueOnce(new Error('offline'));
    await submitPassword('a brand new password');
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });
  it('an unflagged account is unchanged: updateUser, no server route, no redirect', async () => {
    flagged = false;
    await render();
    await submitPassword('a brand new password');
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'a brand new password' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(auth.refreshSession).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(host.textContent).toContain(zh.settings.passwordUpdated);
  });
});
