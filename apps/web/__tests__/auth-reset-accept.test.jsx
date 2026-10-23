// @vitest-environment jsdom
// /auth/reset?stage=set: an invitee who arrives through a recovery link (resend after the invite link was used,
// 2026-10-23 invite fix) sets a password; the page then reports it with /api/invite/accept exactly like
// /auth/set-password. The report is best effort: it never hides a successful password change, and it is never
// sent when the password update failed.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = { getSession: vi.fn(), updateUser: vi.fn(), resetPasswordForEmail: vi.fn() };
vi.mock('next-intl', () => ({ useTranslations: () => (key) => key }));
vi.mock('../lib/supabase/client', () => ({ getBrowserSupabase: () => ({ auth }) }));
const { default: ResetPage } = await import('../app/auth/reset/page.js');

let root, host, fetchMock;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const setValue = async (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = async () => { await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush(); };
const render = async () => { await act(async () => root.render(<ResetPage />)); await flush(); };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // The page keeps its email-request cooldown in localStorage; give it a plain in-memory store so the test does
  // not depend on the host's jsdom/Node localStorage wiring.
  const store = new Map();
  vi.stubGlobal('localStorage', { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear() });
  window.history.replaceState({}, '', '/auth/reset?stage=set');
  auth.getSession.mockReset().mockResolvedValue({ data: { session: { user: { id: 'u' } } } });
  auth.updateUser.mockReset().mockResolvedValue({ error: null });
  fetchMock = vi.fn(async () => Response.json({ ok: true, status: 'accepted' }));
  vi.stubGlobal('fetch', fetchMock);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('reset page, stage=set', () => {
  it('sets the password, then reports the invite accepted once, after the update', async () => {
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await submit();
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'correct horse' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/invite/accept', { method: 'POST', credentials: 'same-origin' });
    expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
    expect(host.textContent).toContain('resetSuccess');
  });
  it('a failed or refused accept never hides the successful password change', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await render();
    let [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await submit();
    expect(host.textContent).toContain('resetSuccess');
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, code: 'INVITE_REVOKED' }, { status: 403 }));
    await act(async () => root.unmount()); host.remove(); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    await render();
    [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await submit();
    expect(host.textContent).toContain('resetSuccess');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('never reports when the password update fails or local validation refuses', async () => {
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'short'); await setValue(pw2, 'short');
    await submit();
    expect(host.textContent).toContain('passwordTooShort');
    auth.updateUser.mockResolvedValueOnce({ error: { message: 'weak', code: 'weak_password' } });
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await submit();
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
