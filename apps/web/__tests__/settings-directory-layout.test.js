import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
let identity;
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k) => ({ moreSettings: '更多设置', clipperSettings: '剪藏令牌', sourceSettings: '知识来源', llmSettings: '大语言模型配置' })[k] }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: async () => identity }));
vi.mock('../app/api/lib/knowledge/source-policy-rollout.js', () => ({ knowledgeSourceSettingsEnabled: (id) => id === undefined || id === OWNER }));
import AccountSettingsLayout from '../app/settings/account/layout.js';

// The layout is a Server Component: render it the way the server does (await, then static markup),
// so a client-reference import or a thrown style access shows up here instead of in production.
const render = async () => renderToStaticMarkup(await AccountSettingsLayout({ children: React.createElement('main', null, 'account page') }));
beforeEach(() => { vi.stubEnv('OWNER_USER_ID', OWNER); });
describe('AccountSettingsLayout', () => {
  it('owner: account page plus clipper, sources and LLM links', async () => {
    identity = { userId: OWNER, source: 'session' };
    const html = await render();
    expect(html).toContain('account page');
    expect(html).toContain('href="/settings/llm"'); expect(html).toContain('href="/settings/sources"'); expect(html).toContain('href="/settings/clipper"');
    expect(html).toContain('大语言模型配置');
  });
  it('second user: no LLM link, no sources link', async () => {
    identity = { userId: B, source: 'session' };
    const html = await render();
    expect(html).toContain('href="/settings/clipper"');
    expect(html).not.toContain('/settings/llm'); expect(html).not.toContain('/settings/sources');
  });
  it('no session: just the page, no directory', async () => {
    identity = { userId: null, source: null };
    expect(await render()).not.toContain('data-settings-directory');
  });
});
