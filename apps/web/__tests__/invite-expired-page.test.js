// /auth/invite-expired (invitee first-session trace): a failed invite link lands here instead of the
// generic login error. Without a session the page explains the link is invalid or expired and that the
// administrator can resend it from 设置 → 用户; with a valid session (the link was opened twice) it offers
// to continue to /auth/set-password. The middleware never bounces a logged-in user off /auth/*.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

const messages = { zh: JSON.parse(readFileSync(new URL('../messages/zh-CN.json', import.meta.url), 'utf8')), en: JSON.parse(readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8')) };
const state = vi.hoisted(() => ({ locale: 'zh', user: null, fail: false }));
vi.mock('../lib/supabase/server', () => ({ getServerSupabase: async () => ({ auth: { getUser: async () => {
  if (state.fail) throw new Error('network');
  return { data: { user: state.user }, error: state.user ? null : { message: 'no session' } };
} } }) }));
const { default: InviteExpiredPage } = await import('../app/auth/invite-expired/page.js');
const html = async () => renderToStaticMarkup(createElement(NextIntlClientProvider, { locale: state.locale, messages: messages[state.locale] }, await InviteExpiredPage()));

beforeEach(() => { state.locale = 'zh'; state.user = null; state.fail = false; });

describe('/auth/invite-expired', () => {
  it('without a session: explains the link is invalid/expired and how to get a new one', async () => {
    const out = await html();
    expect(out).toContain('邀请链接无效或已过期');
    expect(out).toContain('设置 → 用户');
    expect(out).not.toContain('href="/auth/set-password"');
    expect(out).toContain('href="/login"');
  });
  it('an auth lookup failure is treated as no session', async () => {
    state.fail = true;
    const out = await html();
    expect(out).toContain('设置 → 用户');
    expect(out).not.toContain('href="/auth/set-password"');
  });
  it('with a valid session: offers to continue setting the password', async () => {
    state.user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    const out = await html();
    expect(out).toContain('href="/auth/set-password"');
    expect(out).toContain('继续设置密码');
  });
  it('renders in English too', async () => {
    state.locale = 'en';
    expect(await html()).toContain('Settings → Users');
    state.user = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    expect(await html()).toContain('Continue setting your password');
  });
});

describe('middleware keeps /auth/* reachable', () => {
  const user = vi.hoisted(() => ({ value: null }));
  vi.mock('@supabase/ssr', () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: user.value } }) } }) }));
  beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://sb.example'); vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon'); });
  afterEach(() => { vi.unstubAllEnvs(); user.value = null; });
  it('does not bounce a logged-in invitee away from /auth/set-password or /auth/invite-expired', async () => {
    const { NextRequest } = await import('next/server');
    const { updateSession } = await import('../lib/supabase/middleware');
    for (const value of [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, null]) {
      user.value = value;
      for (const path of ['/auth/set-password', '/auth/invite-expired']) {
        const res = await updateSession(new NextRequest(`https://pa.example${path}`));
        expect(res.headers.get('location'), `${path} user=${Boolean(value)}`).toBeNull();
      }
    }
  });
});
