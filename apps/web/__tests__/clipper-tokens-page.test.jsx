// @vitest-environment jsdom
// __tests__/clipper-tokens-page.test.jsx — P0-c: /settings/clipper is a two-state page. The issuing
// response shows the plaintext + bookmarklet + extension config once; every other render shows
// metadata and a 吊销 button. The page reads no INBOX_TOKEN and gates on the session.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ClipperTokens, { buildBookmarklet } from '../components/settings/ClipperTokens.jsx';

const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const tokenId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const plaintext = 'Q'.repeat(43); // test-only shape
const listing = (tokens = []) => ({ ok: true, principal: user, app_url: 'https://osbornpa.com', tokens });
const existing = { id: tokenId, kind: 'clipper', label: 'MacBook', created_at: '2026-10-11T00:00:00Z', last_used_at: null };

const setValue = (input, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); };
let root, host;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); root = null; vi.unstubAllGlobals(); });
async function mount(request) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<ClipperTokens principal={user} appUrl="https://osbornpa.com" request={request} />));
  return request;
}
const submit = () => act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

describe('ClipperTokens two states', () => {
  it('listing state: metadata only, no plaintext, no bookmarklet, a 吊销 button per token', async () => {
    await mount(vi.fn().mockResolvedValue(listing([existing])));
    expect(host.textContent).toContain('MacBook'); expect(host.textContent).toContain('从未使用');
    expect(host.querySelectorAll('button').length).toBe(2); // 生成 + 吊销
    expect(host.textContent).toContain('吊销');
    expect(host.querySelector('a[data-bookmarklet]')).toBeNull();
    expect(host.textContent).not.toContain(plaintext);
  });
  it('issuing state: the POST response shows plaintext, bookmarklet and extension config once; the list refreshes', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(listing([]))
      .mockResolvedValueOnce({ ok: true, principal: user, app_url: 'https://osbornpa.com', issued: { ...existing, label: 'Chrome', token: plaintext } })
      .mockResolvedValueOnce(listing([{ ...existing, label: 'Chrome' }]));
    await mount(request);
    expect(host.textContent).toContain('还没有剪藏凭据');
    const input = host.querySelector('input[aria-label="标签"]');
    await act(async () => setValue(input, 'Chrome'));
    await submit();
    const [, options] = request.mock.calls[1];
    expect(options.method).toBe('POST'); expect(options.headers['X-PA-Expected-Principal']).toBe(user);
    expect(JSON.parse(options.body)).toEqual({ label: 'Chrome' });
    expect(host.textContent).toContain('只显示这一次'); expect(host.textContent).toContain('离开或刷新本页后不再显示');
    const link = host.querySelector('a[data-bookmarklet]');
    expect(link.getAttribute('href')).toBe(buildBookmarklet('https://osbornpa.com', plaintext));
    expect(host.querySelector('textarea[aria-label="书签 URL"]').value).toContain(plaintext);
    expect(host.querySelector('input[aria-label="剪藏凭据"]').value).toBe(plaintext);
    // The Chrome/Safari extensions append /api/knowledge-save themselves (popup.js normalizeDestination).
    expect(host.querySelector('input[aria-label="API URL"]').value).toBe('https://osbornpa.com');
    expect(request.mock.calls[2][0]).toBe('/api/settings/clipper-tokens'); // refreshed list
    expect(host.textContent).toContain('Chrome');
  });
  it('revoking calls DELETE with the id and drops a just-issued token from the one-time panel', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(listing([existing]))
      .mockResolvedValueOnce({ ok: true, principal: user, revoked: { id: tokenId } })
      .mockResolvedValueOnce(listing([]));
    await mount(request);
    const revoke = [...host.querySelectorAll('button')].find(b => b.textContent === '吊销');
    await act(async () => revoke.click());
    const [, options] = request.mock.calls[1];
    expect(options.method).toBe('DELETE'); expect(JSON.parse(options.body)).toEqual({ id: tokenId });
    expect(host.textContent).toContain('还没有剪藏凭据');
  });
  it.each(['TOKEN_LIMIT', 'NETWORK_ERROR', 'UNAUTHORIZED'])('shows %s as an alert without a one-time panel', async code => {
    const request = vi.fn().mockResolvedValueOnce(listing([])).mockRejectedValueOnce(Object.assign(new Error(code), { status: 409 }));
    await mount(request); await submit();
    expect(host.querySelector('[role=alert]')).not.toBeNull();
    expect(host.textContent).not.toContain('只显示这一次');
  });
  it('does not render another account\'s listing', async () => {
    await mount(vi.fn().mockResolvedValue({ ...listing([existing]), principal: other }));
    expect(host.textContent).not.toContain('MacBook'); expect(host.querySelector('[role=alert]')).not.toBeNull();
  });
});

describe('ClipperTokens kind=ima_connector', () => {
  const imaExisting = { ...existing, kind: 'ima_connector', label: 'Mac mini' };
  async function mountIma(request) {
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    await act(async () => root.render(<ClipperTokens principal={user} appUrl="https://osbornpa.com" kind="ima_connector" request={request} />));
  }
  it('lists with ?kind=ima_connector and revokes', async () => {
    const request = vi.fn().mockResolvedValueOnce(listing([imaExisting])).mockResolvedValueOnce({ ok: true, principal: user, revoked: { id: tokenId } }).mockResolvedValueOnce(listing([]));
    await mountIma(request);
    expect(request.mock.calls[0][0]).toBe('/api/settings/clipper-tokens?kind=ima_connector');
    expect(host.textContent).toContain('Mac mini');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '吊销').click());
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ id: tokenId });
    expect(host.textContent).toContain('还没有 IMA 连接器令牌');
  });
  it('issues with kind in the body; shows the token once with no bookmarklet', async () => {
    const request = vi.fn().mockResolvedValueOnce(listing([]))
      .mockResolvedValueOnce({ ok: true, principal: user, app_url: 'https://osbornpa.com', issued: { ...imaExisting, token: plaintext } })
      .mockResolvedValueOnce(listing([imaExisting]));
    await mountIma(request); await submit();
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ label: null, kind: 'ima_connector' });
    expect(host.textContent).toContain('只显示这一次');
    expect(host.querySelector('input[aria-label="IMA 连接器令牌"]').value).toBe(plaintext);
    expect(host.querySelector('a[data-bookmarklet]')).toBeNull();
    expect(host.querySelector('textarea[aria-label="书签 URL"]')).toBeNull();
  });
  it('TOKEN_LIMIT uses the IMA wording', async () => {
    const request = vi.fn().mockResolvedValueOnce(listing([])).mockRejectedValueOnce(Object.assign(new Error('TOKEN_LIMIT'), { status: 409 }));
    await mountIma(request); await submit();
    expect(host.querySelector('[role=alert]').textContent).toContain('IMA 连接器令牌已达上限');
  });
});

describe('buildBookmarklet', () => {
  it('loads /clipper.js from the app origin with the token', () => {
    const url = buildBookmarklet('https://osbornpa.com/', plaintext);
    expect(url.startsWith('javascript:')).toBe(true);
    expect(url).toContain(`window.__OSBORN_TOKEN__='${plaintext}'`);
    expect(url).toContain("s.src='https://osbornpa.com/clipper.js?'");
  });
});

vi.mock('next/navigation', () => ({ redirect: vi.fn(path => { throw new Error(`REDIRECT:${path}`); }) }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => key => `t:${key}` }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn() }));
import { renderToStaticMarkup } from 'react-dom/server';
import ClipperSetupPage from '../app/settings/clipper/page.js';
import { resolveAuthorizedUser } from '../app/api/lib/auth/resolve-user.js';
describe('server page gate', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('reads no INBOX_TOKEN and redirects anyone without a session; renders the component for the session user', async () => {
    const source = readFileSync(resolve(process.cwd(), 'app/settings/clipper/page.js'), 'utf8');
    expect(source).not.toMatch(/process\.env\.INBOX_TOKEN/);
    resolveAuthorizedUser.mockResolvedValueOnce({ userId: null, source: null });
    await expect(ClipperSetupPage()).rejects.toThrow('REDIRECT:/login');
    resolveAuthorizedUser.mockResolvedValueOnce({ userId: user, source: 'integration_token' });
    await expect(ClipperSetupPage()).rejects.toThrow('REDIRECT:/login');
    expect(resolveAuthorizedUser.mock.calls[0][1]).toMatchObject({ integrationToken: null, checkSession: true });
    vi.stubEnv('APP_URL', 'https://osbornpa.com/');
    resolveAuthorizedUser.mockResolvedValueOnce({ userId: user.toUpperCase(), source: 'session' });
    const page = await ClipperSetupPage();
    const component = JSON.stringify(page);
    expect(component).toContain(`"principal":"${user}"`); expect(component).toContain('"appUrl":"https://osbornpa.com"');
    // Unified settings header (design 2026-10-18 §2): back → /settings, breadcrumb 设置 › 连接, h1 = the hub's clipper row title.
    const html = renderToStaticMarkup(page);
    expect(html).toMatch(/<a [^>]*href="\/settings"[^>]*aria-label="t:backToSettings"/);
    expect(html).toContain('t:hubTitle › t:groupConnect');
    expect(html).toMatch(/<h1[^>]*>t:rowClipper<\/h1>/);
    expect(html).not.toMatch(/font-family:system-ui/);
    // Two sections (phase 2 §3.2): clipper tokens, then IMA connector tokens, one component each.
    expect(html).toContain('剪藏令牌'); expect(html).toContain('IMA 连接器令牌');
    expect(html.indexOf('剪藏令牌')).toBeLessThan(html.indexOf('IMA 连接器令牌'));
    expect(component).toContain('"kind":"clipper"'); expect(component).toContain('"kind":"ima_connector"');
  });
});
