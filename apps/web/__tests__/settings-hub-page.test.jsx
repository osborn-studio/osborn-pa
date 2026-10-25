// /settings hub (design 2026-10-18 §3, §8 "服务端渲染"): a Server Component rendered the way the
// server renders it (await, then static markup) for owner / unauthorized second user / allowlisted
// second user / no session. Client islands are mocked to markers; the real message catalog backs
// getTranslations so a missing key fails here instead of in production.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const zh = JSON.parse(readFileSync(new URL('../messages/zh-CN.json', import.meta.url), 'utf8')).settings;
const en = JSON.parse(readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8')).settings;
let identity, allowlist;
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn(path => { throw new Error(`REDIRECT:${path}`); }) }));
vi.mock('next-intl/server', () => ({ getTranslations: async ns => key => { if (ns !== 'settings' || !(key in zh)) throw new Error(`missing message ${ns}.${key}`); return zh[key]; } }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn(async () => identity) }));
vi.mock('../app/api/lib/knowledge/source-policy-rollout.js', () => ({ knowledgeSourceSettingsEnabled: id => id === undefined || allowlist.includes(id) }));
vi.mock('../components/settings/AccountSummary.jsx', () => ({ default: props => React.createElement('div', { 'data-account-summary': JSON.stringify(props) }) }));
vi.mock('../components/settings/SignOutButton.jsx', () => ({ default: () => React.createElement('button', { 'data-sign-out': true }) }));
vi.mock('../components/settings/SettingsHubNav.jsx', () => ({ default: ({ items }) => React.createElement('nav', { 'data-hub-nav': items.map(i => i.id).join(',') }) }));
import SettingsHubPage from '../app/settings/page.js';
import { resolveAuthorizedUser } from '../app/api/lib/auth/resolve-user.js';

const render = async () => renderToStaticMarkup(await SettingsHubPage());
const hrefs = html => [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
beforeEach(() => { vi.stubEnv('OWNER_USER_ID', OWNER); allowlist = []; identity = { userId: OWNER, source: 'session' }; });
afterEach(() => vi.unstubAllEnvs());

describe('/settings hub page', () => {
  it('redirects to /login without a session, before rendering anything', async () => {
    identity = { userId: null, source: null };
    await expect(render()).rejects.toThrow('REDIRECT:/login');
    identity = { userId: OWNER, source: 'integration_token' };
    await expect(render()).rejects.toThrow('REDIRECT:/login');
    expect(resolveAuthorizedUser.mock.calls.at(-1)[1]).toMatchObject({ integrationToken: null });
  });

  it('owner: three groups, LLM row marked owner-only, sources row, identity card as owner, sign-out', async () => {
    allowlist = [OWNER];
    const html = await render();
    for (const title of [zh.groupAccount, zh.groupConnect, zh.groupKnowledge]) expect(html).toContain(title);
    expect(hrefs(html)).toEqual(expect.arrayContaining(['/settings/account#profile', '/settings/account#security', '/settings/channels', '/settings/clipper', '/settings/agents', '/settings/llm', '/settings/sources']));
    expect(html).toContain(zh.ownerOnly);
    expect(html).toContain('data-hub-nav="group-account,group-connect,group-knowledge"');
    expect(html).toContain(`&quot;role&quot;:&quot;${zh.roleOwner}&quot;`);
    expect(html).toContain('data-sign-out');
    expect(html).toMatch(/<h1[^>]*>设置<\/h1>/);
    expect(html).toContain('OSBORN PA');
    for (const row of ['rowProfile', 'rowSecurity', 'rowChannels', 'rowClipper', 'rowAgents', 'rowLlm', 'rowSources']) {
      expect(html).toContain(zh[row]); expect(html).toContain(zh[`${row}Hint`]);
    }
  });

  it('second user without the sources allowlist: two groups, no knowledge group at all', async () => {
    identity = { userId: B, source: 'session' };
    const html = await render();
    expect(html).toContain(zh.groupAccount); expect(html).toContain(zh.groupConnect);
    expect(html).not.toContain(zh.groupKnowledge);
    expect(html).not.toContain('/settings/llm'); expect(html).not.toContain('/settings/sources');
    expect(html).not.toContain(zh.ownerOnly);
    expect(html).toContain('data-hub-nav="group-account,group-connect"');
    expect(html).toContain(`&quot;role&quot;:&quot;${zh.roleUser}&quot;`);
  });

  it('allowlisted second user: knowledge group with sources only, never the LLM row', async () => {
    identity = { userId: B, source: 'session' }; allowlist = [B];
    const html = await render();
    expect(html).toContain(zh.groupKnowledge);
    expect(html).toContain('/settings/sources');
    expect(html).not.toContain('/settings/llm');
    expect(html).not.toContain(zh.ownerOnly);
  });

  it('never renders a link the target page would 404 (links are exactly the directory output)', async () => {
    identity = { userId: B, source: 'session' };
    const links = hrefs(await render()).filter(h => h.startsWith('/settings/'));
    expect(links).toEqual(['/settings/account#profile', '/settings/account#security', '/settings/channels', '/settings/clipper', '/settings/agents']);
  });

  it('settings keys the hub and sub-page headers use exist in both locales', () => {
    for (const key of ['hubTitle', 'groupAccount', 'groupConnect', 'groupKnowledge', 'ownerOnly', 'backToSettings', 'roleOwner', 'roleUser', 'signOut',
      'rowProfile', 'rowProfileHint', 'rowSecurity', 'rowSecurityHint', 'rowChannels', 'rowChannelsHint', 'rowClipper', 'rowClipperHint', 'rowAgents', 'rowAgentsHint', 'rowLlm', 'rowLlmHint', 'rowSources', 'rowSourcesHint']) {
      expect(zh[key], `zh-CN.settings.${key}`).toBeTruthy(); expect(en[key], `en.settings.${key}`).toBeTruthy();
    }
    for (const gone of ['moreSettings', 'clipperSettings', 'sourceSettings', 'llmSettings']) { expect(zh[gone]).toBeUndefined(); expect(en[gone]).toBeUndefined(); }
  });
});
