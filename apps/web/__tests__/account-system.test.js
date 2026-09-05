import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configuredOAuthProviders } from '../lib/auth/providers.js';
import { stableAuthErrorCode } from '../lib/auth/errors.js';
import {
  EMAIL_REQUEST_COOLDOWN_MS,
  emailCooldownStorageKey,
  remainingEmailCooldownSeconds,
} from '../lib/auth/email-cooldown.js';
import { authCallbackUrl, safeNextPath } from '../lib/auth/redirects.js';

const testDir = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(testDir, '..');
const read = (path) => readFileSync(resolve(appRoot, path), 'utf8');

describe('account provider configuration', () => {
  it('returns only supported providers in stable de-duplicated order', () => {
    expect(configuredOAuthProviders(' Google,github,google,unknown, APPLE ')).toEqual([
      'google',
      'github',
      'apple',
    ]);
  });

  it('defaults to no OAuth providers when configuration is absent', () => {
    expect(configuredOAuthProviders(undefined)).toEqual([]);
    expect(configuredOAuthProviders('')).toEqual([]);
  });
});

describe('stable authentication errors', () => {
  it.each([
    ['Email not confirmed', 'email_not_confirmed'],
    ['Invalid login credentials', 'invalid_credentials'],
    ['over_email_send_rate_limit', 'rate_limited'],
    ['Email address is invalid', 'invalid_email'],
    ['Failed to fetch', 'network_error'],
    ['Unexpected provider response', 'auth_error'],
  ])('maps %s to %s', (message, expected) => {
    expect(stableAuthErrorCode(new Error(message))).toBe(expected);
  });

  it('does not throw for non-Error values', () => {
    expect(stableAuthErrorCode(null)).toBe('auth_error');
  });
});

describe('authentication email cooldown', () => {
  it('uses an OSBORN PA-specific storage namespace', () => {
    expect(emailCooldownStorageKey('signup')).toBe('osborn-pa:auth-email:signup:cooldown-until');
    expect(emailCooldownStorageKey('recovery')).toBe('osborn-pa:auth-email:recovery:cooldown-until');
  });

  it('rounds remaining cooldown up and clamps expired/invalid values to zero', () => {
    expect(EMAIL_REQUEST_COOLDOWN_MS).toBe(60_000);
    expect(remainingEmailCooldownSeconds(70_001, 10_000)).toBe(61);
    expect(remainingEmailCooldownSeconds(10_000, 10_001)).toBe(0);
    expect(remainingEmailCooldownSeconds(Number.NaN, 10_000)).toBe(0);
  });
});

describe('post-auth redirects', () => {
  it('keeps same-origin relative paths including query strings and hashes', () => {
    expect(safeNextPath('/knowledge?view=queue#item-4')).toBe('/knowledge?view=queue#item-4');
  });

  it.each([
    'https://evil.example/phish',
    '//evil.example/phish',
    '/\\evil.example/phish',
    'javascript:alert(1)',
    'goal',
    '',
    null,
  ])('rejects unsafe redirect destination %s', (value) => {
    expect(safeNextPath(value, '/')).toBe('/');
  });

  it('builds a callback URL with an encoded safe destination', () => {
    expect(authCallbackUrl('https://osbornpa.com', '/goal?column=now')).toBe(
      'https://osbornpa.com/auth/callback?next=%2Fgoal%3Fcolumn%3Dnow',
    );
  });
});

describe('login and registration account flows', () => {
  it('renders only configured OAuth providers through a shared component', () => {
    expect(existsSync(resolve(appRoot, 'components/OAuthProviderButtons.jsx'))).toBe(true);
    const component = read('components/OAuthProviderButtons.jsx');
    expect(component).toMatch(/configuredOAuthProviders/);
    expect(component).toMatch(/NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS/);
    expect(component).toMatch(/signInWithOAuth/);
    expect(component).toMatch(/authCallbackUrl/);
  });

  it('wires OAuth and stable errors into login', () => {
    const login = read('app/login/page.js');
    expect(login).toMatch(/OAuthProviderButtons/);
    expect(login).toMatch(/stableAuthErrorCode/);
    expect(login).not.toMatch(/error\.message\s*===/);
  });

  it('wires OAuth, stable errors, and confirmation resend into registration', () => {
    const register = read('app/register/page.js');
    expect(register).toMatch(/OAuthProviderButtons/);
    expect(register).toMatch(/stableAuthErrorCode/);
    expect(register).toMatch(/supabase\.auth\.resend/);
    expect(register).toMatch(/emailCooldownStorageKey/);
    expect(register).toMatch(/remainingEmailCooldownSeconds/);
  });

  it('keeps OAuth providers disabled unless explicitly configured', () => {
    const example = read('.env.example');
    expect(example).toMatch(/NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS=/);
    expect(example).not.toMatch(/NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS=(google|github|apple)/);
  });
});

describe('session boundary redirects', () => {
  it('normalizes callback destinations and never exposes provider errors', () => {
    const callback = read('app/auth/callback/route.js');
    const login = read('app/login/page.js');
    expect(callback).toMatch(/safeNextPath/);
    expect(callback).toMatch(/safeNextPath\(searchParams\.get\(['"]next['"]\), ['"]\/['"]\)/);
    expect(callback).not.toMatch(/error\.message/);
    expect(callback).toMatch(/error=auth_failed/);
    expect(login).toMatch(/searchParams\.get\(['"]error['"]\)/);
    expect(login).toMatch(/errors\.auth_error/);
  });

  it('returns authenticated users from auth entry pages to the app', () => {
    const middleware = read('lib/supabase/middleware.js');
    expect(middleware).toMatch(/isAuthEntryPath/);
    expect(middleware).toMatch(/user && isAuthEntryPath\(pathname\)/);
    expect(middleware).toMatch(/safeNextPath/);
  });

  it('preserves the requested protected path through the login redirect', () => {
    const middleware = read('lib/supabase/middleware.js');
    expect(middleware).toMatch(/searchParams\.set\(['"]next['"]/);
    expect(middleware).toMatch(/request\.nextUrl\.search/);
  });
});
