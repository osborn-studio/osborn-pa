// __tests__/resolve-user.test.js
// Phase 3 foundation (design doc 37) — request → user_id resolution.
//
// Fully dependency-injected: no live Supabase session / cookies needed.
// Resolution order under test: session → INBOX_TOKEN → CRON_SECRET → null,
// with token/cron mapping to the OWNER account.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  resolveUserId,
  resolveUserIdOrOwner,
  resolveAuthorizedUser,
  getOwnerUserId,
  multiTenantReadsEnabled,
  buildScope,
} from '../app/api/lib/auth/resolve-user.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const TOKEN = 'inbox-secret-token';
const CRON = 'cron-secret';

/** Build a minimal Request-like object the helper understands. */
function req({ auth, url = 'https://osbornpa.com/api/notion-goals', cronHeader } = {}) {
  const headers = new Map();
  if (auth) headers.set('authorization', auth);
  if (cronHeader) headers.set('x-cron-secret', cronHeader);
  return {
    url,
    headers: { get: (k) => headers.get(k.toLowerCase()) ?? null },
  };
}

const baseDeps = (over = {}) => ({
  inboxToken: TOKEN,
  cronSecret: CRON,
  ownerUserId: OWNER,
  checkSession: false, // default: dark-launch, no session round-trip
  ...over,
});

describe('resolveUserId — token / cron / none', () => {
  it('maps a valid INBOX_TOKEN bearer to the owner', async () => {
    const r = await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps());
    expect(r).toEqual({ userId: OWNER, source: 'inbox_token' });
  });

  it('is case-insensitive on the Bearer keyword and trims the token', async () => {
    const r = await resolveUserId(req({ auth: `bearer   ${TOKEN}  ` }), baseDeps());
    expect(r.userId).toBe(OWNER);
  });

  it('rejects a wrong token → null', async () => {
    const r = await resolveUserId(req({ auth: 'Bearer nope' }), baseDeps());
    expect(r).toEqual({ userId: null, source: null });
  });

  it('maps a CRON_SECRET query param to the owner', async () => {
    const r = await resolveUserId(
      req({ url: `https://osbornpa.com/api/notify?secret=${CRON}` }),
      baseDeps(),
    );
    expect(r).toEqual({ userId: OWNER, source: 'cron' });
  });

  it('maps an x-cron-secret header to the owner', async () => {
    const r = await resolveUserId(req({ cronHeader: CRON }), baseDeps());
    expect(r).toEqual({ userId: OWNER, source: 'cron' });
  });

  it('no auth at all → null', async () => {
    const r = await resolveUserId(req(), baseDeps());
    expect(r).toEqual({ userId: null, source: null });
  });

  it('does NOT do a session lookup when checkSession is false', async () => {
    let called = false;
    await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps({
      checkSession: false,
      getServerSupabaseImpl: async () => { called = true; return { auth: { getUser: async () => ({ data: { user: { id: 'x' } } }) } }; },
    }));
    expect(called).toBe(false);
  });
});

describe('resolveUserId — private INTEGRATION_TOKEN decoupled from INBOX_TOKEN', () => {
  const INTEG = 'private-integration-token';

  it('maps a valid INTEGRATION_TOKEN bearer to the owner with its own source', async () => {
    const r = await resolveUserId(
      req({ auth: `Bearer ${INTEG}` }),
      baseDeps({ integrationToken: INTEG }),
    );
    expect(r).toEqual({ userId: OWNER, source: 'integration_token' });
  });

  it('keeps INBOX_TOKEN working unchanged when both tokens are configured', async () => {
    const r = await resolveUserId(
      req({ auth: `Bearer ${TOKEN}` }),
      baseDeps({ integrationToken: INTEG }),
    );
    expect(r).toEqual({ userId: OWNER, source: 'inbox_token' });
  });

  it('rejects a token matching neither credential', async () => {
    const r = await resolveUserId(
      req({ auth: 'Bearer nope' }),
      baseDeps({ integrationToken: INTEG }),
    );
    expect(r).toEqual({ userId: null, source: null });
  });

  it('accepts INTEGRATION_TOKEN when INBOX_TOKEN is not configured', async () => {
    const r = await resolveUserId(
      req({ auth: `Bearer ${INTEG}` }),
      baseDeps({ inboxToken: undefined, integrationToken: INTEG }),
    );
    expect(r).toEqual({ userId: OWNER, source: 'integration_token' });
  });

  it('an unset INTEGRATION_TOKEN never matches an empty bearer value', async () => {
    const r = await resolveUserId(
      req({ auth: 'Bearer ' }),
      baseDeps({ inboxToken: undefined, integrationToken: undefined }),
    );
    expect(r).toEqual({ userId: null, source: null });
  });
});

describe('resolveUserId — session (flag on)', () => {
  const sessionDeps = (userId) => baseDeps({
    checkSession: true,
    getServerSupabaseImpl: async () => ({
      auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null } }) },
    }),
  });

  it('prefers the browser session over the token', async () => {
    const r = await resolveUserId(
      req({ auth: `Bearer ${TOKEN}` }),
      sessionDeps('session-user-123'),
    );
    expect(r).toEqual({ userId: 'session-user-123', source: 'session' });
  });

  it('falls through to the token when there is no session user', async () => {
    const r = await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), sessionDeps(null));
    expect(r).toEqual({ userId: OWNER, source: 'inbox_token' });
  });

  it('a thrown getServerSupabase (no cookie context) falls through, never crashes', async () => {
    const r = await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps({
      checkSession: true,
      getServerSupabaseImpl: async () => { throw new Error('cookies() outside request'); },
    }));
    expect(r.userId).toBe(OWNER);
  });
});

describe('resolveAuthorizedUser — session or private integration only', () => {
  it('always checks the browser session even while scoped reads are dark', async () => {
    const r = await resolveAuthorizedUser(req(), baseDeps({
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: { id: 'session-user-123' } } }) },
      }),
    }));
    expect(r).toEqual({ userId: 'session-user-123', source: 'session' });
  });

  it('does not silently fall back to the owner for an unauthenticated request', async () => {
    const r = await resolveAuthorizedUser(req(), baseDeps({
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    expect(r).toEqual({ userId: null, source: null });
  });

  it('REJECTS the public inbox token — it ships in browser bundles', async () => {
    const r = await resolveAuthorizedUser(req({ auth: `Bearer ${TOKEN}` }), baseDeps({
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    expect(r).toEqual({ userId: null, source: null });
  });

  it('REJECTS the cron secret as an authenticated-user credential', async () => {
    const r = await resolveAuthorizedUser(req({ cronHeader: CRON }), baseDeps({
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    expect(r).toEqual({ userId: null, source: null });
  });

  it('accepts the private INTEGRATION_TOKEN and maps to the owner', async () => {
    const r = await resolveAuthorizedUser(req({ auth: 'Bearer private-integ' }), baseDeps({
      integrationToken: 'private-integ',
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    expect(r).toEqual({ userId: OWNER, source: 'integration_token' });
  });
});

describe('resolveUserIdOrOwner — never-null transition variant', () => {
  it('unresolved request still maps to the owner', async () => {
    const r = await resolveUserIdOrOwner(req(), baseDeps());
    expect(r).toEqual({ userId: OWNER, source: 'owner_fallback' });
  });

  it('keeps the real source when resolved', async () => {
    const r = await resolveUserIdOrOwner(req({ auth: `Bearer ${TOKEN}` }), baseDeps());
    expect(r.source).toBe('inbox_token');
  });

  it('returns null only when OWNER_USER_ID is unset', async () => {
    const r = await resolveUserIdOrOwner(req(), baseDeps({ ownerUserId: null }));
    expect(r.userId).toBeNull();
  });
});

describe('env-backed helpers + buildScope', () => {
  const ENV = process.env;
  beforeEach(() => { process.env = { ...ENV }; });
  afterEach(() => { process.env = ENV; });

  it('getOwnerUserId trims env whitespace', () => {
    process.env.OWNER_USER_ID = `  ${OWNER}\n`;
    expect(getOwnerUserId()).toBe(OWNER);
  });

  it('getOwnerUserId is null when unset', () => {
    delete process.env.OWNER_USER_ID;
    expect(getOwnerUserId()).toBeNull();
  });

  it('multiTenantReadsEnabled defaults off', () => {
    delete process.env.MULTI_TENANT_READS;
    expect(multiTenantReadsEnabled()).toBe(false);
    process.env.MULTI_TENANT_READS = 'on';
    expect(multiTenantReadsEnabled()).toBe(true);
  });

  it('buildScope: scopeReads only when flag on AND a user is present', () => {
    delete process.env.MULTI_TENANT_READS;
    expect(buildScope({ userId: OWNER })).toEqual({ userId: OWNER, scopeReads: false });
    process.env.MULTI_TENANT_READS = 'on';
    expect(buildScope({ userId: OWNER })).toEqual({ userId: OWNER, scopeReads: true });
    expect(buildScope({ userId: null })).toEqual({ userId: null, scopeReads: false });
  });
});
