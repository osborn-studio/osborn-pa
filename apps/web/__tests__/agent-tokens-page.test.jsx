// @vitest-environment jsdom
// __tests__/agent-tokens-page.test.jsx — agent gateway G-a (spec §5): /settings/agents. The issuing response shows the
// plaintext once with the install snippets (token placeholder only); later visits show scopes, expiry, last use and
// the 7-day call count with a 吊销 button. The page gates on the session like /settings/clipper.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AgentTokens, { INSTALL_TOKEN_PLACEHOLDER, installSnippets } from '../components/settings/AgentTokens.jsx';

const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const tokenId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const plaintext = 'Z'.repeat(43); // test-only shape
const NOW = Date.parse('2026-10-23T12:00:00Z');
const listing = (tokens = []) => ({ ok: true, principal: user, app_url: 'https://osbornpa.com', tokens });
const existing = { id: tokenId, kind: 'agent', label: 'Claude Code', created_at: '2026-10-23T00:00:00Z', last_used_at: null, scopes: ['knowledge:read', 'life:write'], expires_at: '2026-11-22T00:00:00Z', calls_7d: 12 };

let root, host;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); root = null; vi.unstubAllGlobals(); });
async function mount(request) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<AgentTokens principal={user} appUrl="https://osbornpa.com" request={request} now={() => NOW} />));
  return request;
}
const setValue = (input, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); };
const submit = () => act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
const scopeBox = scope => host.querySelector(`input[type=checkbox][value="${scope}"]`);
const toggle = scope => act(async () => scopeBox(scope).click());

describe('AgentTokens', () => {
  it('lists agent tokens with scopes, expiry, last use and the 7-day call count; the list URL carries kind=agent', async () => {
    const request = await mount(vi.fn().mockResolvedValue(listing([existing, { ...existing, id: other, label: 'Old', expires_at: '2026-10-01T00:00:00Z', last_used_at: '2026-10-20T00:00:00Z', calls_7d: null, scopes: ['life:read'] }])));
    expect(request.mock.calls[0][0]).toBe('/api/settings/clipper-tokens?kind=agent');
    const text = host.textContent;
    expect(text).toContain('Claude Code'); expect(text).toContain('knowledge:read'); expect(text).toContain('life:write');
    expect(text).toContain('近 7 天调用 12 次'); expect(text).toContain('从未使用');
    const rows = [...host.querySelectorAll('[data-token-id]')];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).not.toContain('已过期'); expect(rows[1].textContent).toContain('已过期');
    expect(rows[1].textContent).toContain('近 7 天调用 —');
    expect([...host.querySelectorAll('button')].filter(b => b.textContent === '吊销')).toHaveLength(2);
    expect(host.querySelector('a[data-bookmarklet]')).toBeNull(); expect(text).not.toContain(plaintext);
  });

  it('the issue form defaults to knowledge:read only, 30 days; at least one scope is required', async () => {
    await mount(vi.fn().mockResolvedValue(listing([])));
    const checked = [...host.querySelectorAll('input[type=checkbox]')].filter(b => b.checked).map(b => b.value);
    expect(checked).toEqual(['knowledge:read']);
    expect([...host.querySelectorAll('input[type=checkbox]')].map(b => b.value)).toEqual(['knowledge:read', 'knowledge:capture', 'life:read', 'life:write']);
    const select = host.querySelector('select[aria-label="有效期"]');
    expect(select.value).toBe('30'); expect([...select.options].map(o => o.value)).toEqual(['1', '7', '30', '90']);
    await toggle('knowledge:read');
    expect(host.querySelector('form button[type=submit]').disabled).toBe(true);
    await toggle('life:read');
    expect(host.querySelector('form button[type=submit]').disabled).toBe(false);
  });

  it('issuing posts kind, label, the checked scopes and the expiry; the plaintext and snippets appear once, then the list refreshes', async () => {
    const issued = { ...existing, token: plaintext };
    const request = vi.fn()
      .mockResolvedValueOnce(listing([]))
      .mockResolvedValueOnce({ ok: true, principal: user, app_url: 'https://osbornpa.com', issued })
      .mockResolvedValueOnce(listing([existing]));
    await mount(request);
    await act(async () => setValue(host.querySelector('input[aria-label="标签"]'), ' Claude Code '));
    await toggle('life:write'); await toggle('knowledge:capture');
    await act(async () => { const select = host.querySelector('select[aria-label="有效期"]'); select.value = '7'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await submit();
    const [url, options] = request.mock.calls[1];
    expect(url).toBe('/api/settings/clipper-tokens');
    expect(options.method).toBe('POST'); expect(options.headers['X-PA-Expected-Principal']).toBe(user);
    expect(JSON.parse(options.body)).toEqual({ kind: 'agent', label: 'Claude Code', scopes: ['knowledge:read', 'knowledge:capture', 'life:write'], expires_in_days: 7 });
    expect(host.textContent).toContain('只显示这一次'); expect(host.textContent).toContain('离开或刷新本页后不再显示');
    expect(host.querySelector('input[aria-label="Agent 令牌"]').value).toBe(plaintext);
    // The three install snippets use a placeholder, never the token itself.
    const snippets = Object.fromEntries([...host.querySelectorAll('pre[data-snippet]')].map(pre => [pre.dataset.snippet, pre.textContent]));
    expect(Object.keys(snippets).sort()).toEqual(['claude-code', 'codex', 'stdio']);
    for (const text of Object.values(snippets)) expect(text).not.toContain(plaintext);
    expect(snippets['claude-code']).toContain('"url": "https://osbornpa.com/api/mcp"'); expect(snippets['claude-code']).toContain('Bearer ${PA_AGENT_TOKEN}');
    expect(snippets.codex).toContain('url = "https://osbornpa.com/api/mcp"'); expect(snippets.codex).toContain('bearer_token_env_var = "PA_AGENT_TOKEN"');
    expect(snippets.stdio).toContain('@osborn-pa/mcp'); expect(snippets.stdio).toContain(`"PA_AGENT_TOKEN": "${INSTALL_TOKEN_PLACEHOLDER}"`);
    expect(request.mock.calls[2][0]).toBe('/api/settings/clipper-tokens?kind=agent');
  });

  it('installSnippets builds from the app origin and never takes a token', () => {
    const out = installSnippets('https://example.test/');
    expect(installSnippets.length).toBe(1);
    expect(out['claude-code']).toContain('https://example.test/api/mcp'); expect(out.codex).toContain('https://example.test/api/mcp');
    expect(JSON.parse(out['claude-code']).mcpServers['osborn-pa']).toEqual({ type: 'http', url: 'https://example.test/api/mcp', headers: { Authorization: 'Bearer ${PA_AGENT_TOKEN}' } });
    expect(JSON.parse(out.stdio)).toEqual({ command: 'npx', args: ['-y', '@osborn-pa/mcp'], env: { PA_AGENT_TOKEN: INSTALL_TOKEN_PLACEHOLDER } });
  });

  it('revoking calls DELETE with the id, drops a just-issued panel and refreshes', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(listing([existing]))
      .mockResolvedValueOnce({ ok: true, principal: user, revoked: { id: tokenId } })
      .mockResolvedValueOnce(listing([]));
    await mount(request);
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '吊销').click());
    const [, options] = request.mock.calls[1];
    expect(options.method).toBe('DELETE'); expect(JSON.parse(options.body)).toEqual({ id: tokenId });
    expect(host.textContent).toContain('还没有 Agent 令牌');
  });

  it.each([['TOKEN_LIMIT', '已达上限'], ['NETWORK_ERROR', '网络连接失败'], ['UNAUTHORIZED', '登录状态已变化'], ['INVALID_INPUT', '请求未完成']])('shows %s as an alert without a one-time panel', async (code, text) => {
    const request = vi.fn().mockResolvedValueOnce(listing([])).mockRejectedValueOnce(Object.assign(new Error(code), { status: 409 }));
    await mount(request); await submit();
    expect(host.querySelector('[role=alert]').textContent).toContain(text);
    expect(host.textContent).not.toContain('只显示这一次');
  });

  it('does not render another account\'s listing or plaintext', async () => {
    await mount(vi.fn().mockResolvedValue({ ...listing([{ ...existing, label: 'Foreign laptop' }]), principal: other }));
    expect(host.textContent).not.toContain('Foreign laptop'); expect(host.querySelector('[role=alert]')).not.toBeNull();
    const request = vi.fn().mockResolvedValueOnce(listing([])).mockResolvedValueOnce({ ok: true, principal: other, issued: { ...existing, token: plaintext } });
    await act(async () => root.unmount()); host.remove();
    await mount(request); await submit();
    expect(host.textContent).not.toContain(plaintext);
  });
});

vi.mock('next/navigation', () => ({ redirect: vi.fn(path => { throw new Error(`REDIRECT:${path}`); }) }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => key => `t:${key}` }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn() }));
import { renderToStaticMarkup } from 'react-dom/server';
import AgentsSettingsPage from '../app/settings/agents/page.js';
import { resolveAuthorizedUser } from '../app/api/lib/auth/resolve-user.js';
describe('server page gate', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('is session-only (no legacy bearer, no token in the environment) and renders the component for the session user', async () => {
    const source = readFileSync(resolve(process.cwd(), 'app/settings/agents/page.js'), 'utf8');
    expect(source).not.toMatch(/process\.env\.(INBOX_TOKEN|INTEGRATION_TOKEN|CRON_SECRET)/);
    resolveAuthorizedUser.mockResolvedValueOnce({ userId: null, source: null });
    await expect(AgentsSettingsPage()).rejects.toThrow('REDIRECT:/login');
    resolveAuthorizedUser.mockResolvedValueOnce({ userId: user, source: 'integration_token' });
    await expect(AgentsSettingsPage()).rejects.toThrow('REDIRECT:/login');
    resolveAuthorizedUser.mockResolvedValueOnce({ userId: user, source: 'api_token' });
    await expect(AgentsSettingsPage()).rejects.toThrow('REDIRECT:/login');
    expect(resolveAuthorizedUser.mock.calls[0][1]).toMatchObject({ integrationToken: null, checkSession: true });
    vi.stubEnv('APP_URL', 'https://osbornpa.com/');
    resolveAuthorizedUser.mockResolvedValueOnce({ userId: user.toUpperCase(), source: 'session' });
    const page = await AgentsSettingsPage();
    const component = JSON.stringify(page);
    expect(component).toContain(`"principal":"${user}"`); expect(component).toContain('"appUrl":"https://osbornpa.com"');
    const html = renderToStaticMarkup(page);
    expect(html).toMatch(/<a [^>]*href="\/settings"[^>]*aria-label="t:backToSettings"/);
    expect(html).toContain('t:hubTitle › t:groupConnect');
    expect(html).toMatch(/<h1[^>]*>t:rowAgents<\/h1>/);
    expect(html).toContain('Agent 令牌');
  });
});
