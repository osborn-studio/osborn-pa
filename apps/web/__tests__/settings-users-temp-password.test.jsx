// @vitest-environment jsdom
// W1 design §3.6: /settings/users "设临时密码": button only where an account exists, confirm first, the password
// shown once in a dialog and dropped on close, stable error text, no password anywhere else in the page.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UserInvites from '../components/settings/UserInvites.jsx';
import { FEATURE_CATALOGUE, PHASE1_INVITE_GRANTS } from '../app/api/lib/invite/grants.js';

const ID = { pending: '1', created: '2', expired: '3', accepted: '4', revoked: '5' };
const uuid = n => `33333333-3333-4333-8333-33333333333${n}`;
const row = status => ({ id: uuid(ID[status]), email: `${status}@example.com`, status, invited_at: '2026-10-20T10:00:00Z', expires_at: '2026-10-21T10:00:00Z', user_created_at: null, accepted_at: null, grants: PHASE1_INVITE_GRANTS });
const PW = 'Kq7mXw3RtVn9Zc';
let calls, root, host, postReply, confirmSpy, writeText;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const rowEl = status => host.querySelector(`[data-invite-row="${status}@example.com"]`);

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls = []; postReply = null;
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (!init.method || init.method === 'GET') return Response.json({ ok: true, invites: Object.keys(ID).map(row), catalogue: FEATURE_CATALOGUE, defaults: PHASE1_INVITE_GRANTS });
    return postReply ? postReply(JSON.parse(init.body)) : Response.json({ ok: true, invite: row('accepted'), temporary_password: PW, must_change: true });
  }));
  confirmSpy = vi.fn(() => true); vi.stubGlobal('confirm', confirmSpy); window.confirm = confirmSpy;
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<UserInvites />)); await flush();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('UserInvites temporary password', () => {
  it('offers the button only for invites whose account exists (created / expired / accepted)', () => {
    for (const status of ['created', 'expired', 'accepted']) expect(rowEl(status).querySelector('[data-action="temp-password"]'), status).not.toBeNull();
    for (const status of ['pending', 'revoked']) expect(rowEl(status).querySelector('[data-action="temp-password"]'), status).toBeNull();
  });
  it('asks for confirmation first; declining sends nothing', async () => {
    confirmSpy.mockReturnValueOnce(false);
    await act(async () => rowEl('created').querySelector('[data-action="temp-password"]').click()); await flush();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
    expect(host.querySelector('[data-temp-password]')).toBeNull();
  });
  it('posts the action, shows the password once, copies it, and forgets it on close', async () => {
    await act(async () => rowEl('created').querySelector('[data-action="temp-password"]').click()); await flush();
    const sent = calls.find(c => c.method === 'POST');
    expect(sent).toMatchObject({ url: '/api/admin/invite', body: { action: 'temporary_password', id: uuid(ID.created) } });
    const dialog = host.querySelector('[data-temp-password]');
    expect(dialog.querySelector('[data-temp-password-value]').textContent).toBe(PW);
    expect(dialog.textContent).toContain('只显示这一次');
    // the list was reloaded, and the password is not part of any other element
    expect(calls.filter(c => c.method === 'GET')).toHaveLength(2);
    expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain(PW);
    await act(async () => dialog.querySelector('[data-action="copy-temp-password"]').click()); await flush();
    expect(writeText).toHaveBeenCalledWith(PW);
    expect(dialog.textContent).toContain('已复制');
    await act(async () => host.querySelector('[data-action="close-temp-password"]').click());
    expect(host.querySelector('[data-temp-password]')).toBeNull();
    expect(host.textContent).not.toContain(PW);
  });
  it('a new request drops a previous password before showing the next', async () => {
    await act(async () => rowEl('created').querySelector('[data-action="temp-password"]').click()); await flush();
    postReply = () => Response.json({ ok: true, invite: row('accepted'), temporary_password: 'Zz8yYy2XxWw5Vv', must_change: true });
    await act(async () => rowEl('accepted').querySelector('[data-action="temp-password"]').click()); await flush();
    expect(host.querySelectorAll('[data-temp-password]')).toHaveLength(1);
    expect(host.textContent).not.toContain(PW);
    expect(host.querySelector('[data-temp-password-value]').textContent).toBe('Zz8yYy2XxWw5Vv');
  });
  it('failures show a stable message and no dialog', async () => {
    for (const [code, status, text] of [['INVITE_NO_ACCOUNT', 409, '还没有账号'], ['TEMP_PASSWORD_FAILED', 502, '没有设置成功'], ['TEMP_PASSWORD_SUPERSEDED', 409, '覆盖'], ['ADMIN_REQUIRED', 403, '仅管理员']]) {
      postReply = () => Response.json({ ok: false, code }, { status });
      await act(async () => rowEl('created').querySelector('[data-action="temp-password"]').click()); await flush();
      expect(host.querySelector('[role="status"]').textContent, code).toContain(text);
      expect(host.querySelector('[data-temp-password]')).toBeNull();
    }
  });
});
