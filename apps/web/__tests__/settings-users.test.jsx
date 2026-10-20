// @vitest-environment jsdom
// /settings/users (second-user §4.1): owner-only invite list, invite form (Phase-1 grants preselected),
// resend / revoke. fetch is mocked; the page talks only to /api/admin/invite.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UserInvites from '../components/settings/UserInvites.jsx';
import { FEATURE_CATALOGUE, PHASE1_INVITE_GRANTS } from '../app/api/lib/invite/grants.js';

const row = (o) => ({ id: '33333333-3333-4333-8333-333333333333', email: 'b@example.com', status: 'pending', invited_at: '2026-10-20T10:00:00Z', expires_at: '2026-10-21T10:00:00Z', user_created_at: null, accepted_at: null, grants: PHASE1_INVITE_GRANTS, ...o });
let invites, calls, root, host, postReply;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const $ = sel => host.querySelector(sel);
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);
const setValue = async (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  invites = [row({}), row({ id: '44444444-4444-4444-8444-444444444444', email: 'done@example.com', status: 'accepted', accepted_at: '2026-10-20T12:00:00Z' })];
  calls = []; postReply = null;
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, init });
    if (!init.method || init.method === 'GET') return Response.json({ ok: true, invites, catalogue: FEATURE_CATALOGUE, defaults: PHASE1_INVITE_GRANTS });
    return postReply ? postReply(JSON.parse(init.body)) : Response.json({ ok: true, invite: row({ email: JSON.parse(init.body).email || 'b@example.com' }) });
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<UserInvites />)); await flush();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('UserInvites', () => {
  it('lists invites with their status and offers resend/revoke only where allowed', () => {
    expect(calls[0]).toMatchObject({ url: '/api/admin/invite', method: 'GET' });
    const rows = [...host.querySelectorAll('[data-invite-row]')];
    expect(rows.map(r => r.getAttribute('data-invite-row'))).toEqual(['b@example.com', 'done@example.com']);
    expect(rows[0].textContent).toContain('待接受');
    expect(rows[1].textContent).toContain('已接受');
    expect(rows[0].querySelector('[data-action="resend"]')).not.toBeNull();
    expect(rows[0].querySelector('[data-action="revoke"]')).not.toBeNull();
    expect(rows[1].querySelector('[data-action="resend"]')).toBeNull();
    expect(rows[1].querySelector('[data-action="revoke"]')).toBeNull();
  });
  it('preselects exactly the Phase-1 grants and offers the whole catalogue', () => {
    const boxes = [...host.querySelectorAll('input[type="checkbox"][name="grant"]')];
    expect(boxes.map(b => b.value).sort()).toEqual([...FEATURE_CATALOGUE].sort());
    expect(boxes.filter(b => b.checked).map(b => b.value).sort()).toEqual([...PHASE1_INVITE_GRANTS].sort());
  });
  it('sends an invite with the email and the checked grants, then reloads the list', async () => {
    await setValue($('input[type="email"]'), 'new@example.com');
    const translate = host.querySelector('input[name="grant"][value="translate"]');
    await act(async () => translate.click());
    await act(async () => $('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    const sent = calls.find(c => c.method === 'POST');
    expect(sent.url).toBe('/api/admin/invite');
    expect(sent.init.headers['content-type']).toBe('application/json');
    expect(sent.body.email).toBe('new@example.com');
    expect([...sent.body.grants].sort()).toEqual([...PHASE1_INVITE_GRANTS, 'translate'].sort());
    expect(calls.filter(c => c.method === 'GET')).toHaveLength(2);
    expect(host.textContent).toContain('邀请已发送');
  });
  it('shows a stable message for refusals and email failures', async () => {
    postReply = () => Response.json({ ok: false, code: 'INVITE_EXISTS' }, { status: 409 });
    await setValue($('input[type="email"]'), 'b@example.com');
    await act(async () => $('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(host.textContent).toContain('该邮箱已有有效邀请');
    postReply = () => Response.json({ ok: false, code: 'INVITE_EMAIL_FAILED', invite: row({}) }, { status: 502 });
    await act(async () => $('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await flush();
    expect(host.textContent).toContain('邀请邮件发送失败');
  });
  it('resend and revoke post the action with the invite id', async () => {
    const first = host.querySelector('[data-invite-row="b@example.com"]');
    await act(async () => first.querySelector('[data-action="resend"]').click()); await flush();
    expect(calls.filter(c => c.method === 'POST').at(-1).body).toEqual({ action: 'resend', id: '33333333-3333-4333-8333-333333333333' });
    vi.stubGlobal('confirm', () => true);
    const again = host.querySelector('[data-invite-row="b@example.com"]');
    await act(async () => again.querySelector('[data-action="revoke"]').click()); await flush();
    expect(calls.filter(c => c.method === 'POST').at(-1).body).toEqual({ action: 'revoke', id: '33333333-3333-4333-8333-333333333333' });
  });
});
