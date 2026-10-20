// Second-user §4.1: public sign-up stays closed and OAuth stays hidden unless explicitly enabled.
//   /register renders the invitation notice (never the signUp form) unless SIGNUPS_ENABLED === 'true';
//   /login and /register pass oauthEnabled only when OAUTH_PROVIDERS_ENABLED === 'true';
//   /settings/users is owner-only (same rule as /settings/llm).
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

vi.mock('../app/register/RegisterForm.jsx', () => ({ default: props => React.createElement('div', { 'data-register-form': JSON.stringify(props) }) }));
vi.mock('../app/register/InviteOnly.jsx', () => ({ default: () => React.createElement('div', { 'data-invite-only': true }) }));
vi.mock('../app/login/LoginForm.jsx', () => ({ default: props => React.createElement('div', { 'data-login-form': JSON.stringify(props) }) }));
let identity;
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn(p => { throw new Error(`REDIRECT:${p}`); }), notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }) }));
vi.mock('../app/api/lib/auth/resolve-user.js', () => ({ resolveAuthorizedUser: vi.fn(async () => identity) }));
vi.mock('../components/settings/UserInvites.jsx', () => ({ default: () => React.createElement('div', { 'data-user-invites': true }) }));
import RegisterPage from '../app/register/page.js';
import LoginPage from '../app/login/page.js';
import UsersPage from '../app/settings/users/page.jsx';
import OAuthProviderButtons from '../components/OAuthProviderButtons.jsx';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const render = async (Page) => renderToStaticMarkup(await Page());
afterEach(() => vi.unstubAllEnvs());

describe('invite-only registration', () => {
  it('shows the invitation notice unless SIGNUPS_ENABLED is exactly true', async () => {
    for (const v of ['', 'false', 'yes', 'TRUE', '1']) {
      vi.stubEnv('SIGNUPS_ENABLED', v);
      const html = await render(RegisterPage);
      expect(html).toContain('data-invite-only');
      expect(html).not.toContain('data-register-form');
    }
    vi.stubEnv('SIGNUPS_ENABLED', 'true');
    expect(await render(RegisterPage)).toContain('data-register-form');
  });
  it('the invitation notice never calls signUp, and signUp( appears only in the gated form', () => {
    expect(readFileSync(new URL('../app/register/InviteOnly.jsx', import.meta.url), 'utf8')).not.toMatch(/signUp/);
    const appRoot = resolve(new URL('../app', import.meta.url).pathname);
    const hits = [];
    const walk = dir => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(js|jsx)$/.test(n) && readFileSync(p, 'utf8').includes('signUp(')) hits.push(p.slice(appRoot.length + 1)); } };
    walk(appRoot);
    expect(hits).toEqual(['register/RegisterForm.jsx']);
  });
  it('zh-CN and en carry the invitation copy', () => {
    for (const lang of ['zh-CN', 'en']) {
      const auth = JSON.parse(readFileSync(new URL(`../messages/${lang}.json`, import.meta.url), 'utf8')).auth;
      for (const key of ['inviteOnlyTitle', 'inviteOnlySubtitle', 'inviteOnlyBody', 'setPasswordTitle', 'setPasswordSubtitle', 'setPassword', 'setPasswordDone', 'inviteLinkInvalid']) expect(auth[key], `${lang} auth.${key}`).toBeTruthy();
    }
  });
});

describe('OAuth buttons', () => {
  it('login and register pass oauthEnabled only for OAUTH_PROVIDERS_ENABLED=true', async () => {
    vi.stubEnv('SIGNUPS_ENABLED', 'true');
    for (const [v, expected] of [['', false], ['false', false], ['yes', false], ['true', true]]) {
      vi.stubEnv('OAUTH_PROVIDERS_ENABLED', v);
      expect(await render(LoginPage)).toContain(`data-login-form="{&quot;oauthEnabled&quot;:${expected}}"`);
      expect(await render(RegisterPage)).toContain(`data-register-form="{&quot;oauthEnabled&quot;:${expected}}"`);
    }
  });
  it('the shared component renders nothing unless enabled, whatever providers are configured', () => {
    vi.stubEnv('NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS', 'google,github');
    expect(renderToStaticMarkup(<OAuthProviderButtons />)).toBe('');
    expect(renderToStaticMarkup(<OAuthProviderButtons enabled={false} />)).toBe('');
  });
});

describe('/settings/users', () => {
  it('owner only; no session → login', async () => {
    vi.stubEnv('OWNER_USER_ID', OWNER);
    identity = { userId: OWNER, source: 'session' };
    expect(await render(UsersPage)).toContain('data-user-invites');
    identity = { userId: B, source: 'session' };
    await expect(render(UsersPage)).rejects.toThrow('NOT_FOUND');
    identity = { userId: OWNER, source: 'integration_token' };
    await expect(render(UsersPage)).rejects.toThrow('REDIRECT:/login');
  });
});
