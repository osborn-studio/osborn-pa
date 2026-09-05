import { describe, expect, it } from 'vitest';
import { configuredOAuthProviders } from '../lib/auth/providers.js';
import { stableAuthErrorCode } from '../lib/auth/errors.js';
import {
  EMAIL_REQUEST_COOLDOWN_MS,
  emailCooldownStorageKey,
  remainingEmailCooldownSeconds,
} from '../lib/auth/email-cooldown.js';
import { authCallbackUrl, safeNextPath } from '../lib/auth/redirects.js';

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
