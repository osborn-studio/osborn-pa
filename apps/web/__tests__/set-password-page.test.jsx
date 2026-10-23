// @vitest-environment jsdom
// /auth/set-password (second-user §4.1 step 4): with the invite session the invitee sets a password, then the
// page asks the server to mark the invite accepted; without a session it explains the link is invalid.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = { getSession: vi.fn(), updateUser: vi.fn() };
vi.mock('next-intl', () => ({ useTranslations: () => (key) => key }));
vi.mock('../lib/supabase/client', () => ({ getBrowserSupabase: () => ({ auth }) }));
const { default: SetPasswordPage } = await import('../app/auth/set-password/page.js');

let root, host, fetchMock, serverSession, serverSetPassword, events;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const setValue = async (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const render = async () => { await act(async () => root.render(<SetPasswordPage />)); await flush(); };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  auth.getSession.mockReset().mockResolvedValue({ data: { session: { user: { id: 'u' } } } });
  auth.updateUser.mockReset().mockResolvedValue({ error: null });
  fetchMock = vi.fn(async () => Response.json({ ok: true, status: 'accepted' })); // /api/invite/accept
  serverSession = vi.fn(async () => Response.json({ ok: false }, { status: 401 }));
  serverSetPassword = vi.fn(async () => Response.json({ ok: true }));
  events = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (url === '/api/auth/set-password/event') { events.push(JSON.parse(init.body)); return Response.json({ ok: true }); }
    if (url === '/api/auth/session') return serverSession(url, init);
    if (url === '/api/auth/set-password') return serverSetPassword(url, init);
    return fetchMock(url, init);
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('set-password page', () => {
  it('sets the password, then marks the invite accepted exactly once', async () => {
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'correct horse' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/invite/accept', { method: 'POST', credentials: 'same-origin' });
    expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
    expect(host.textContent).toContain('setPasswordDone');
  });
  it('validates locally and never accepts when the password update fails', async () => {
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'short'); await setValue(pw2, 'short');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(host.textContent).toContain('passwordTooShort');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horsf');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(host.textContent).toContain('passwordMismatch');
    auth.updateUser.mockResolvedValueOnce({ error: { message: 'weak', code: 'weak_password' } });
    await setValue(pw2, 'correct horse');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('a failed accept shows a retryable error, never reports success, and the retry only re-sends the accept', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, code: 'INVITE_UNAVAILABLE' }, { status: 503 }))
      .mockRejectedValueOnce(new Error('offline'));
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    const submit = () => act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await submit(); await flush();
    expect(host.textContent).toContain('inviteAcceptFailed');
    expect(host.textContent).not.toContain('setPasswordDone');
    expect(host.querySelectorAll('input[type="password"]')).toHaveLength(0);
    expect(host.querySelector('button[type="submit"]').textContent).toBe('inviteAcceptRetry');
    await submit(); await flush();
    expect(host.textContent).toContain('inviteAcceptFailed');
    await submit(); await flush();
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain('setPasswordDone');
  });
  it('a revoked invite is reported as such', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, code: 'INVITE_REVOKED' }, { status: 403 }));
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(host.textContent).toContain('inviteAcceptRevoked');
    expect(host.textContent).not.toContain('setPasswordDone');
  });
  it('reports the session source and the update outcome (bounded events, no password)', async () => {
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(events).toEqual([{ event: 'session_browser' }, { event: 'update_ok' }]);
    expect(serverSession).not.toHaveBeenCalled();
  });
  it('a browser update failure is reported with the stable code only', async () => {
    auth.updateUser.mockResolvedValueOnce({ error: { message: 'Failed to fetch', code: 'x' } });
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(events).toContainEqual({ event: 'update_failed', code: 'auth_error' });
    expect(JSON.stringify(events)).not.toContain('correct horse');
  });
  it('without a browser session but with a server session the password is set through the server', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    serverSession.mockResolvedValue(Response.json({ ok: true, user_id: 'u' }));
    await render();
    expect(host.querySelector('form')).not.toBeNull();
    expect(host.textContent).not.toContain('inviteLinkInvalid');
    expect(events).toEqual([{ event: 'session_server_only' }]);
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(serverSetPassword).toHaveBeenCalledTimes(1);
    const [, init] = serverSetPassword.mock.calls[0];
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(JSON.parse(init.body)).toEqual({ password: 'correct horse' });
    expect(fetchMock).toHaveBeenCalledWith('/api/invite/accept', { method: 'POST', credentials: 'same-origin' });
    expect(host.textContent).toContain('setPasswordDone');
  });
  it('a getSession that throws also falls back to the server session', async () => {
    auth.getSession.mockRejectedValue(new Error('storage blocked'));
    serverSession.mockResolvedValue(Response.json({ ok: true, user_id: 'u' }));
    await render();
    expect(host.querySelector('form')).not.toBeNull();
  });
  it('a server-side password failure shows a stable error and does not accept the invite', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    serverSession.mockResolvedValue(Response.json({ ok: true, user_id: 'u' }));
    serverSetPassword.mockResolvedValueOnce(Response.json({ ok: false, code: 'rate_limited' }, { status: 422 }));
    await render();
    const [pw, pw2] = host.querySelectorAll('input[type="password"]');
    await setValue(pw, 'correct horse'); await setValue(pw2, 'correct horse');
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(host.textContent).toContain('errors.rate_limited');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('without any session the link is reported invalid, no form, with the forgot-password way out', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    await render();
    expect(host.textContent).toContain('inviteLinkInvalid');
    expect(host.querySelector('form')).toBeNull();
    expect(host.querySelector('a[href="/auth/reset"]')).not.toBeNull();
    expect(host.textContent).toContain('inviteUseForgotPassword');
    expect(events).toEqual([]);
  });
  it('a transient server failure is a retryable state, not an expired link', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null } });
    serverSession.mockResolvedValueOnce(Response.json({ ok: false, code: 'AUTH_UNAVAILABLE' }, { status: 503 }));
    await render();
    expect(host.textContent).not.toContain('inviteLinkInvalid');
    expect(host.textContent).toContain('inviteCheckFailed');
    expect(host.querySelector('form')).toBeNull();
    serverSession.mockRejectedValueOnce(new Error('offline'));
    await act(async () => host.querySelector('button[data-retry-check]').click()); await flush();
    expect(host.textContent).toContain('inviteCheckFailed');
    serverSession.mockResolvedValueOnce(Response.json({ ok: true, user_id: 'u' }));
    await act(async () => host.querySelector('button[data-retry-check]').click()); await flush();
    expect(host.querySelector('form')).not.toBeNull();
  });
});
