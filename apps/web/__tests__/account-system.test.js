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
    const login = read('app/login/LoginForm.jsx');
    expect(login).toMatch(/OAuthProviderButtons/);
    expect(login).toMatch(/stableAuthErrorCode/);
    expect(login).not.toMatch(/error\.message\s*===/);
  });

  it('wires OAuth, stable errors, and confirmation resend into registration', () => {
    const register = read('app/register/RegisterForm.jsx');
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

  it('rate-limits recovery email requests and uses stable errors', () => {
    const reset = read('app/auth/reset/page.js');
    expect(reset).toMatch(/emailCooldownStorageKey\(['"]recovery['"]\)/);
    expect(reset).toMatch(/remainingEmailCooldownSeconds/);
    expect(reset).toMatch(/stableAuthErrorCode/);
    expect(reset).toMatch(/authCallbackUrl/);
    expect(reset).not.toMatch(/error\.message|e2\?\.message/);
  });
});

describe('session boundary redirects', () => {
  it('normalizes callback destinations and never exposes provider errors', () => {
    const callback = read('app/auth/callback/route.js');
    const login = read('app/login/LoginForm.jsx');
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

describe('account profile migration', () => {
  const migrationPath = '../../supabase/migrations/20260904090000_account_profiles.sql';
  const rollbackPath = '../../supabase/rollbacks/20260904090000_account_profiles.rollback.sql';

  it('creates a one-to-one profile with constrained server-controlled fields', () => {
    const sql = read(migrationPath);
    expect(sql).toMatch(/create table if not exists public\.profiles/);
    expect(sql).toMatch(/id\s+uuid primary key references auth\.users\(id\) on delete cascade/);
    expect(sql).toMatch(/check \(plan in \('free', 'pro'\)\)/);
    expect(sql).toMatch(/check \(role in \('user', 'admin'\)\)/);
  });

  it('allows self-read but prevents direct entitlement writes', () => {
    const sql = read(migrationPath);
    expect(sql).toMatch(/enable row level security/);
    expect(sql).toMatch(/for select[\s\S]*auth\.uid\(\) = id/);
    expect(sql).toMatch(/revoke (insert, update, delete|all)[\s\S]*from authenticated/);
    expect(sql).toMatch(/grant select on public\.profiles to authenticated/);
  });

  it('updates only allowlisted profile fields through an authenticated RPC', () => {
    const sql = read(migrationPath);
    const rpc = sql.match(/create or replace function public\.update_own_profile[\s\S]*?\$\$;/)?.[0] || '';
    expect(rpc).toMatch(/security definer/);
    expect(rpc).toMatch(/auth\.uid\(\)/);
    expect(rpc).toMatch(/display_name\s*=/);
    expect(rpc).toMatch(/locale\s*=/);
    expect(rpc).toMatch(/timezone\s*=/);
    expect(rpc).not.toMatch(/plan\s*=/);
    expect(rpc).not.toMatch(/role\s*=/);
    expect(rpc).not.toMatch(/usage\s*=/);
    expect(sql).toMatch(/grant execute on function public\.update_own_profile/);
  });

  it('creates profiles for new users, syncs email, and backfills existing users', () => {
    const sql = read(migrationPath);
    expect(sql).toMatch(/after insert on auth\.users/);
    expect(sql).toMatch(/after update of email on auth\.users/);
    expect(sql).toMatch(/select[\s\S]*from auth\.users/);
    expect(sql).toMatch(/on conflict \(id\) do nothing/);
  });

  it('is transactional and has an explicit rollback', () => {
    const sql = read(migrationPath);
    const rollback = read(rollbackPath);
    expect(sql).toMatch(/^begin;/m);
    expect(sql).toMatch(/^commit;/m);
    expect(rollback).toMatch(/drop trigger if exists on_auth_user_profile_created/);
    expect(rollback).toMatch(/drop table if exists public\.profiles/);
  });
});

describe('account settings profile and identities', () => {
  it('reads the current profile and saves only through the allowlisted RPC', () => {
    const page = read('app/settings/account/page.js');
    expect(page).toMatch(/from\(['"]profiles['"]\)/);
    expect(page).toMatch(/select\(['"]display_name, locale, timezone, plan['"]\)/);
    expect(page).toMatch(/rpc\(['"]update_own_profile['"]/);
    expect(page).toMatch(/p_display_name/);
    expect(page).toMatch(/p_locale/);
    expect(page).toMatch(/p_timezone/);
    expect(page).not.toMatch(/p_plan|p_role|p_usage/);
  });

  it('shows the plan as read-only account metadata', () => {
    const page = read('app/settings/account/page.js');
    expect(page).toMatch(/profile\.plan/);
    expect(page).toMatch(/readOnlyPlan/);
    expect(page).not.toMatch(/setProfile\([^)]*plan:/);
  });

  it('only links configured OAuth providers and preserves a final identity', () => {
    expect(existsSync(resolve(appRoot, 'components/AccountIdentitySettings.jsx'))).toBe(true);
    const component = read('components/AccountIdentitySettings.jsx');
    expect(component).toMatch(/configuredOAuthProviders/);
    expect(component).toMatch(/NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS/);
    expect(component).toMatch(/auth\.linkIdentity/);
    expect(component).toMatch(/auth\.unlinkIdentity/);
    expect(component).toMatch(/identities\.length <= 1/);
    expect(component).toMatch(/authCallbackUrl/);
  });
});

describe('account deployment boundary', () => {
  it('removes the legacy shared-password endpoint and runtime references', () => {
    expect(existsSync(resolve(appRoot, 'app/api/auth/route.js'))).toBe(false);
    for (const path of [
      'lib/supabase/middleware.js',
      'app/api/vault-image/route.js',
    ]) {
      expect(read(path)).not.toMatch(/SITE_PASSWORD|humaner_session/);
    }
  });

  it('documents migration-first rollout and explicit signup/OAuth enablement', () => {
    const runbookPath = '../../docs/osborn-pa-cloud/41_ACCOUNT_SYSTEM_RUNBOOK.md';
    expect(existsSync(resolve(appRoot, runbookPath))).toBe(true);
    const runbook = read(runbookPath);
    expect(runbook).toMatch(/20260904090000_account_profiles\.sql/);
    expect(runbook).toMatch(/SIGNUPS_ENABLED=false/);
    expect(runbook).toMatch(/NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS/);
    expect(runbook).toMatch(/\/auth\/callback/);
    expect(runbook).toMatch(/two-user RLS/i);
    expect(runbook).toMatch(/rollback/i);
  });
});
