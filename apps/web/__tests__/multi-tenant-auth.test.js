// __tests__/multi-tenant-auth.test.js
// Phase 1 of the multi-tenant auth migration (design doc 37).
//
// Source-level structural guards — the auth flows talk to live Supabase
// so we don't exercise the network here; we assert the wiring is correct
// (right Supabase Auth methods, right redirects, proxy gate shape,
// migration ordering).

import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');
const exists = (rel) => existsSync(resolve(__dirname, '..', rel));

// ── Supabase client factories ───────────────────────────────────────────────
describe('Supabase client factories', () => {
  it('browser client uses createBrowserClient + NEXT_PUBLIC_ env', () => {
    const src = read('lib/supabase/client.js');
    expect(src).toMatch(/createBrowserClient/);
    expect(src).toMatch(/NEXT_PUBLIC_SUPABASE_URL/);
    expect(src).toMatch(/NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  });

  it('server client uses createServerClient + Next cookies()', () => {
    const src = read('lib/supabase/server.js');
    expect(src).toMatch(/createServerClient/);
    expect(src).toMatch(/from ['"]next\/headers['"]/);
    expect(src).toMatch(/cookieStore\.getAll\(\)/);
  });
});

describe('Goal card labels migration SQL', () => {
  const sql = read('scripts/migrations/0010-goal-card-labels.sql');

  it('adds additive label columns to canonical goals', () => {
    expect(sql).toMatch(/alter table goals\s+add column if not exists label_name text/);
    expect(sql).toMatch(/alter table goals\s+add column if not exists label_color text/);
  });

  it('adds a lightweight index for label filtering later', () => {
    expect(sql).toMatch(/create index if not exists idx_goals_label_name\s+on goals \(label_name\)/);
  });
});

// ── Middleware gate ─────────────────────────────────────────────────────────
describe('proxy auth gate', () => {
  const helper = read('lib/supabase/middleware.js');
  const root = read('proxy.js');

  it('root proxy delegates to updateSession (Supabase, not shared password)', () => {
    expect(root).toMatch(/updateSession/);
    expect(root).not.toMatch(/humaner_session/);
    expect(root).not.toMatch(/SITE_PASSWORD/);
  });

  it('validates the user with getUser(), not getSession()', () => {
    // getUser() re-validates the JWT; getSession() only decodes the cookie.
    expect(helper).toMatch(/supabase\.auth\.getUser\(\)/);
    const gateBlock = helper.match(/if \(!user && !isPublicPath[\s\S]*?\}/)?.[0] || '';
    expect(gateBlock).toMatch(/redirect/);
  });

  it('keeps /login, /register, /auth, /api public', () => {
    for (const p of ['/login', '/register', '/auth', '/api']) {
      expect(helper).toContain(`'${p}'`);
    }
  });

  it('redirects unauthenticated non-public routes to /login', () => {
    expect(helper).toMatch(/new URL\(['"]\/login['"]/);
  });
});

// ── Login page ──────────────────────────────────────────────────────────────
describe('login page — email + password', () => {
  const src = read('app/login/page.js');
  it('calls signInWithPassword with email + password', () => {
    expect(src).toMatch(/signInWithPassword\(\{\s*[\s\S]*?email[\s\S]*?password[\s\S]*?\}/);
  });
  it('no longer posts to the shared-password /api/auth', () => {
    expect(src).not.toMatch(/\/api\/auth/);
    expect(src).not.toMatch(/password:\s*pw\s*\}\)/); // old POST body shape
  });
  it('links to register + reset', () => {
    expect(src).toMatch(/href=["']\/register["']/);
    expect(src).toMatch(/href=["']\/auth\/reset["']/);
  });
});

// ── Register page ───────────────────────────────────────────────────────────
describe('register page', () => {
  const src = read('app/register/page.js');
  it('exists and calls signUp with emailRedirectTo /auth/callback', () => {
    expect(exists('app/register/page.js')).toBe(true);
    expect(src).toMatch(/supabase\.auth\.signUp\(/);
    expect(src).toMatch(/emailRedirectTo:\s*`\$\{origin\}\/auth\/callback`/);
  });
  it('validates password length + confirmation match', () => {
    expect(src).toMatch(/MIN_PW/);
    expect(src).toMatch(/两次输入的密码不一致|pw !== pw2/);
  });
  it('shows a "check your inbox" state when confirmation is required', () => {
    expect(src).toMatch(/setDone\(true\)/);
  });
});

// ── Auth callback route ─────────────────────────────────────────────────────
describe('auth callback route', () => {
  const src = read('app/auth/callback/route.js');
  it('exchanges the code for a session and redirects', () => {
    expect(src).toMatch(/exchangeCodeForSession\(code\)/);
    expect(src).toMatch(/searchParams\.get\(['"]next['"]\)/);
    expect(src).toMatch(/NextResponse\.redirect/);
  });
});

// ── Password reset ──────────────────────────────────────────────────────────
describe('password reset page', () => {
  const src = read('app/auth/reset/page.js');
  it('stage "request" calls resetPasswordForEmail with redirect back to reset?stage=set', () => {
    expect(src).toMatch(/resetPasswordForEmail\(/);
    expect(src).toMatch(/\/auth\/reset\?stage=set/);
  });
  it('stage "set" calls updateUser({ password })', () => {
    expect(src).toMatch(/updateUser\(\{\s*password:\s*pw\s*\}\)/);
  });
});

// ── Account settings ────────────────────────────────────────────────────────
describe('account settings page', () => {
  const src = read('app/settings/account/page.js');
  it('exists and wires change-email via updateUser({ email })', () => {
    expect(exists('app/settings/account/page.js')).toBe(true);
    expect(src).toMatch(/updateUser\(\s*\{\s*email:/);
  });
  it('wires change-password via updateUser({ password })', () => {
    expect(src).toMatch(/updateUser\(\{\s*password:\s*pw\s*\}\)/);
  });
  it('wires sign out', () => {
    expect(src).toMatch(/supabase\.auth\.signOut\(\)/);
    expect(src).toMatch(/\/login/);
  });
});

// ── Settings dropdown entry point ───────────────────────────────────────────
describe('settings dropdown links to account settings', () => {
  it('TideCalendar settings dropdown has an /settings/account link', () => {
    const src = read('components/TideCalendar.jsx');
    expect(src).toMatch(/href=["']\/settings\/account["']/);
  });
});

// ── Phase 2 migration (written now, applied by owner later) ──────────────────
describe('Phase 2 multi-tenant migration SQL', () => {
  const sql = read('scripts/migrations/0011-multi-tenant.sql');

  it('adds user_id to all three tables referencing auth.users', () => {
    for (const t of ['goals', 'calendar_events', 'saved_urls']) {
      expect(sql).toMatch(new RegExp(`alter table ${t}\\s+add column if not exists user_id uuid references auth\\.users`));
    }
  });

  it('backfills with :owner_id BEFORE enforcing NOT NULL (ordering matters)', () => {
    const backfillIdx = sql.indexOf('set user_id = :owner_id');
    const notNullIdx = sql.indexOf('set not null');
    expect(backfillIdx).toBeGreaterThan(-1);
    expect(notNullIdx).toBeGreaterThan(-1);
    expect(backfillIdx).toBeLessThan(notNullIdx);
  });

  it('enables RLS AFTER the backfill (so owner rows survive)', () => {
    const backfillIdx = sql.indexOf('set user_id = :owner_id');
    const rlsIdx = sql.indexOf('enable row level security');
    expect(rlsIdx).toBeGreaterThan(backfillIdx);
  });

  it('creates per-user RLS policies using auth.uid() = user_id', () => {
    expect(sql).toMatch(/using \(auth\.uid\(\) = user_id\) with check \(auth\.uid\(\) = user_id\)/);
  });

  it('wraps the whole thing in a transaction', () => {
    expect(sql).toMatch(/^begin;/m);
    expect(sql).toMatch(/^commit;/m);
  });
});
