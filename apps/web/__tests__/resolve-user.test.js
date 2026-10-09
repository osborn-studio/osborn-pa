// __tests__/resolve-user.test.js
// Phase 3 foundation (design doc 37) — request → user_id resolution.
//
// Fully dependency-injected: no live Supabase session / cookies needed.
// Resolution order under test (second-user design §3.2, plan P0-b1 §2):
//   session → api_token → service_principal (single tenant) → INTEGRATION_TOKEN → INBOX_TOKEN → CRON_SECRET → null,
// with every legacy credential mapping to the OWNER account. `{userId, source}` is unchanged from
// before P0-b1; `principal` is additive and `source` is derived from it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  PRINCIPAL_CONFLICT,
  resolveUserId,
  resolveUserIdOrOwner,
  resolveAuthorizedUser,
  getOwnerUserId,
  multiTenantReadsEnabled,
  buildScope,
} from '../app/api/lib/auth/resolve-user.js';
import { NO_PRINCIPAL } from '../app/api/lib/auth/principal.js';
import { hashToken } from '../app/api/lib/auth/api-token.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const TOKEN = 'inbox-secret-token';
const CRON = 'cron-secret';

/** Build a minimal Request-like object the helper understands. */
function req({ auth, url = 'https://osbornpa.com/api/notion-goals', cronHeader, cookie, method = 'GET' } = {}) {
  const headers = new Map();
  if (auth) headers.set('authorization', auth);
  if (cronHeader) headers.set('x-cron-secret', cronHeader);
  if (cookie) headers.set('cookie', cookie);
  return {
    url,
    method,
    headers: { get: (k) => headers.get(k.toLowerCase()) ?? null },
  };
}

/** A service client whose RPCs never find a native credential (production today). */
const noNativeDb = () => ({ rpc: vi.fn(async () => ({ data: { ok: false, code: 'NOT_FOUND' }, error: null })) });

const baseDeps = (over = {}) => ({
  inboxToken: TOKEN,
  cronSecret: CRON,
  ownerUserId: OWNER,
  checkSession: false, // default: dark-launch, no session round-trip
  getServiceSupabaseImpl: noNativeDb,
  observe: () => false,
  ...over,
});

/** `{userId, source}` exactly as before P0-b1, plus the derived principal. */
function expectResolved(r, userId, source, principal = {}) {
  expect(Object.keys(r).sort()).toEqual(['principal', 'source', 'userId']);
  expect(r.userId).toBe(userId);
  expect(r.source).toBe(source);
  expect(r.principal.user_id).toBe(userId);
  expect(r.principal).toMatchObject(principal);
}
const LEGACY = {
  inbox_token: { principal_type: 'legacy', kind: 'inbox', provenance: 'legacy_inbox' },
  integration_token: { principal_type: 'legacy', kind: 'integration', provenance: 'legacy_integration' },
  cron: { principal_type: 'legacy', kind: 'cron', provenance: 'legacy_cron' },
};

describe('resolveUserId — token / cron / none', () => {
  it('maps a valid INBOX_TOKEN bearer to the owner', async () => {
    const r = await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps());
    expectResolved(r, OWNER, 'inbox_token', LEGACY.inbox_token);
  });

  it('is case-insensitive on the Bearer keyword and trims the token', async () => {
    const r = await resolveUserId(req({ auth: `bearer   ${TOKEN}  ` }), baseDeps());
    expect(r.userId).toBe(OWNER);
  });

  it('rejects a wrong token → null', async () => {
    const r = await resolveUserId(req({ auth: 'Bearer nope' }), baseDeps());
    expectResolved(r, null, null, NO_PRINCIPAL);
  });

  it('maps a CRON_SECRET query param to the owner', async () => {
    const r = await resolveUserId(
      req({ url: `https://osbornpa.com/api/notify?secret=${CRON}` }),
      baseDeps(),
    );
    expectResolved(r, OWNER, 'cron', LEGACY.cron);
  });

  it('maps an x-cron-secret header to the owner', async () => {
    const r = await resolveUserId(req({ cronHeader: CRON }), baseDeps());
    expectResolved(r, OWNER, 'cron', LEGACY.cron);
  });

  it('no auth at all → null', async () => {
    const r = await resolveUserId(req(), baseDeps());
    expectResolved(r, null, null, NO_PRINCIPAL);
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
    expectResolved(r, OWNER, 'integration_token', LEGACY.integration_token);
  });

  it('keeps INBOX_TOKEN working unchanged when both tokens are configured', async () => {
    const r = await resolveUserId(
      req({ auth: `Bearer ${TOKEN}` }),
      baseDeps({ integrationToken: INTEG }),
    );
    expectResolved(r, OWNER, 'inbox_token', LEGACY.inbox_token);
  });

  it('rejects a token matching neither credential', async () => {
    const r = await resolveUserId(
      req({ auth: 'Bearer nope' }),
      baseDeps({ integrationToken: INTEG }),
    );
    expectResolved(r, null, null, NO_PRINCIPAL);
  });

  it('accepts INTEGRATION_TOKEN when INBOX_TOKEN is not configured', async () => {
    const r = await resolveUserId(
      req({ auth: `Bearer ${INTEG}` }),
      baseDeps({ inboxToken: undefined, integrationToken: INTEG }),
    );
    expectResolved(r, OWNER, 'integration_token', LEGACY.integration_token);
  });

  it('an unset INTEGRATION_TOKEN never matches an empty bearer value', async () => {
    const r = await resolveUserId(
      req({ auth: 'Bearer ' }),
      baseDeps({ inboxToken: undefined, integrationToken: undefined }),
    );
    expectResolved(r, null, null, NO_PRINCIPAL);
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
    // P0-b1: the session user is the owner here because a session and a bearer naming DIFFERENT
    // users is now a PRINCIPAL_CONFLICT (see below); the inbox token always maps to the owner.
    const r = await resolveUserId(
      req({ auth: `Bearer ${TOKEN}` }),
      sessionDeps(OWNER),
    );
    expectResolved(r, OWNER, 'session', { principal_type: 'session', kind: null, provenance: 'native' });
  });

  it('falls through to the token when there is no session user', async () => {
    const r = await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), sessionDeps(null));
    expectResolved(r, OWNER, 'inbox_token', LEGACY.inbox_token);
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
    expectResolved(r, 'session-user-123', 'session', { principal_type: 'session' });
  });

  it('does not silently fall back to the owner for an unauthenticated request', async () => {
    const r = await resolveAuthorizedUser(req(), baseDeps({
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    expectResolved(r, null, null, NO_PRINCIPAL);
  });

  it('REJECTS the public inbox token — it ships in browser bundles', async () => {
    const r = await resolveAuthorizedUser(req({ auth: `Bearer ${TOKEN}` }), baseDeps({
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    expectResolved(r, null, null, NO_PRINCIPAL);
  });

  it('REJECTS the cron secret as an authenticated-user credential', async () => {
    const r = await resolveAuthorizedUser(req({ cronHeader: CRON }), baseDeps({
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    expectResolved(r, null, null, NO_PRINCIPAL);
  });

  it('accepts the private INTEGRATION_TOKEN and maps to the owner', async () => {
    const r = await resolveAuthorizedUser(req({ auth: 'Bearer private-integ' }), baseDeps({
      integrationToken: 'private-integ',
      getServerSupabaseImpl: async () => ({
        auth: { getUser: async () => ({ data: { user: null } }) },
      }),
    }));
    expectResolved(r, OWNER, 'integration_token', LEGACY.integration_token);
  });
});

describe('resolveUserIdOrOwner — never-null transition variant', () => {
  it('unresolved request still maps to the owner', async () => {
    const r = await resolveUserIdOrOwner(req(), baseDeps());
    expectResolved(r, OWNER, 'owner_fallback', { principal_type: 'legacy', kind: null, provenance: 'owner_fallback' });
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

// ── P0-b1: native credential tables, conflicts and observation ────────────────────────────────────
const native = () => randomBytes(32).toString('base64url');
const B = randomUUID();
/** A caller that accepts every native kind (resolve-user deps.principals). */
const NATIVE = { api_token: ['clipper', 'ima_connector', 'bot'], service_principal: ['owner_integration', 'brain_worker', 'materializer_device', 'scheduler'] };
/** A service client with the given api_tokens and service_principal rows (keyed by sha256 hex). */
function nativeDb({ tokens = {}, principals = {} } = {}) {
  const rpc = vi.fn(async (name, { p_hash }) => {
    const table = name === 'resolve_api_token' ? tokens : name === 'resolve_service_principal' ? principals : null;
    if (!table) return { data: null, error: { message: 'unknown rpc' } };
    const row = table[p_hash];
    return { data: row ? { ok: true, ...row } : { ok: false, code: 'NOT_FOUND' }, error: null };
  });
  return { rpc };
}

describe('resolveUserId — personal api_tokens and service principals (plan P0-b1 §2)', () => {
  it('a personal token resolves to its user with kind, before any legacy credential', async () => {
    const tok = native(), id = randomUUID();
    const db = nativeDb({ tokens: { [hashToken(tok)]: { id, user_id: B, kind: 'clipper' } } });
    const r = await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => db, integrationToken: tok, principals: NATIVE }));
    expectResolved(r, B, 'api_token', { principal_type: 'api_token', kind: 'clipper', provenance: 'native' });
    expect(db.rpc).toHaveBeenCalledWith('resolve_api_token', { p_hash: hashToken(tok) });
    expect(JSON.stringify(db.rpc.mock.calls)).not.toContain(tok);
  });

  it('a single-tenant service principal resolves to that tenant with its kind', async () => {
    const tok = native();
    const db = nativeDb({ principals: { [hashToken(tok)]: { id: randomUUID(), kind: 'owner_integration', tenant_scope: { users: [OWNER] } } } });
    const r = await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: NATIVE }));
    expectResolved(r, OWNER, 'service_principal', { principal_type: 'service_principal', kind: 'owner_integration', provenance: 'native' });
  });

  it('a multi-tenant or empty-scope service principal does not resolve to a user (P3-a)', async () => {
    for (const tenant_scope of [{ users: [OWNER, B] }, { users: [] }, {}, { users: 'x' }, { users: ['not-a-uuid'] }]) {
      const tok = native();
      const db = nativeDb({ principals: { [hashToken(tok)]: { id: randomUUID(), kind: 'brain_worker', tenant_scope } } });
      const r = await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: NATIVE }));
      expectResolved(r, null, null, NO_PRINCIPAL);
    }
  });

  it('only a 43-character base64url bearer is looked up; legacy bearers never reach the database', async () => {
    const db = nativeDb();
    await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: NATIVE }));
    await resolveUserId(req({ auth: 'Bearer nope' }), baseDeps({ getServiceSupabaseImpl: () => db, principals: NATIVE }));
    await resolveUserId(req(), baseDeps({ getServiceSupabaseImpl: () => db, principals: NATIVE }));
    expect(db.rpc).not.toHaveBeenCalled();
    await resolveUserId(req({ auth: `Bearer ${native()}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: NATIVE }));
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['resolve_api_token', 'resolve_service_principal']);
  });

  it('a caller with an empty principal allowlist never consults the credential tables', async () => {
    const tok = native();
    const db = nativeDb({ tokens: { [hashToken(tok)]: { id: randomUUID(), user_id: B, kind: 'clipper' } } });
    const getServiceSupabaseImpl = vi.fn(() => db);
    for (const principals of [null, {}, { api_token: [], service_principal: [] }, { api_token: 'clipper' }]) {
      expectResolved(await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl, principals })), null, null, NO_PRINCIPAL);
      expectResolved(await resolveAuthorizedUser(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl, principals,
        getServerSupabaseImpl: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) })), null, null, NO_PRINCIPAL);
      expectResolved(await resolveUserIdOrOwner(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl, principals })), OWNER, 'owner_fallback');
    }
    expect(getServiceSupabaseImpl).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('P0-c: the owner-resolving helpers accept service_principal:owner_integration by default, never personal tokens; the base resolver stays opt-in', async () => {
    const sp = native(), tok = native();
    const db = nativeDb({ tokens: { [hashToken(tok)]: { id: randomUUID(), user_id: B, kind: 'clipper' } },
      principals: { [hashToken(sp)]: { id: randomUUID(), kind: 'owner_integration', tenant_scope: { users: [OWNER] } } } });
    const getServiceSupabaseImpl = vi.fn(() => db);
    const noSession = async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } });
    expectResolved(await resolveAuthorizedUser(req({ auth: `Bearer ${sp}` }), baseDeps({ getServiceSupabaseImpl, getServerSupabaseImpl: noSession })), OWNER, 'service_principal', { kind: 'owner_integration' });
    expectResolved(await resolveUserIdOrOwner(req({ auth: `Bearer ${sp}` }), baseDeps({ getServiceSupabaseImpl })), OWNER, 'service_principal', { kind: 'owner_integration' });
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['resolve_service_principal', 'resolve_service_principal']);
    // A personal token is never a default credential: the api_tokens table is not consulted.
    expectResolved(await resolveAuthorizedUser(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl, getServerSupabaseImpl: noSession })), null, null, NO_PRINCIPAL);
    expectResolved(await resolveUserIdOrOwner(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl })), OWNER, 'owner_fallback');
    expect(db.rpc.mock.calls.map(([name]) => name)).not.toContain('resolve_api_token');
    // Disabling the private bearer disables its successor too; an explicit allowlist wins.
    db.rpc.mockClear(); getServiceSupabaseImpl.mockClear();
    expectResolved(await resolveAuthorizedUser(req({ auth: `Bearer ${sp}` }), baseDeps({ getServiceSupabaseImpl, getServerSupabaseImpl: noSession, integrationToken: null })), null, null, NO_PRINCIPAL);
    expectResolved(await resolveAuthorizedUser(req({ auth: `Bearer ${sp}` }), baseDeps({ getServiceSupabaseImpl, getServerSupabaseImpl: noSession, principals: {} })), null, null, NO_PRINCIPAL);
    expectResolved(await resolveUserId(req({ auth: `Bearer ${sp}` }), baseDeps({ getServiceSupabaseImpl })), null, null, NO_PRINCIPAL);
    expect(getServiceSupabaseImpl).not.toHaveBeenCalled();
  });

  it('a resolved principal of a kind the caller does not accept is not a credential for it, and only the accepted tables are queried', async () => {
    const tok = native(), sp = native();
    const db = nativeDb({ tokens: { [hashToken(tok)]: { id: randomUUID(), user_id: B, kind: 'clipper' } },
      principals: { [hashToken(sp)]: { id: randomUUID(), kind: 'owner_integration', tenant_scope: { users: [OWNER] } } } });
    expectResolved(await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: { api_token: ['bot'] } })), null, null, NO_PRINCIPAL);
    expectResolved(await resolveUserId(req({ auth: `Bearer ${sp}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: { service_principal: ['brain_worker'] } })), null, null, NO_PRINCIPAL);
    db.rpc.mockClear();
    expectResolved(await resolveUserId(req({ auth: `Bearer ${sp}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: { service_principal: ['owner_integration'] } })), OWNER, 'service_principal', { kind: 'owner_integration' });
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['resolve_service_principal']);
    db.rpc.mockClear();
    expectResolved(await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: { api_token: ['clipper'] } })), B, 'api_token', { kind: 'clipper' });
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['resolve_api_token']);
    // Unaccepted native bearers still fall through to the legacy exact match (P0-c registers INTEGRATION_TOKEN as a principal before removing the env).
    expectResolved(await resolveUserId(req({ auth: `Bearer ${sp}` }), baseDeps({ getServiceSupabaseImpl: () => db, principals: { api_token: ['clipper'] }, integrationToken: sp })), OWNER, 'integration_token');
  });

  it('a shaped bearer unknown to both tables still matches the legacy credentials (production today)', async () => {
    const tok = native();
    const r = await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ integrationToken: tok, principals: NATIVE }));
    expectResolved(r, OWNER, 'integration_token', LEGACY.integration_token);
    const inbox = await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ inboxToken: tok, principals: NATIVE }));
    expectResolved(inbox, OWNER, 'inbox_token', LEGACY.inbox_token);
  });

  it('an unavailable service client or a failing RPC falls through to the legacy chain, never throws', async () => {
    const tok = native();
    const noClient = () => { throw new Error('SUPABASE_SERVICE_ROLE_KEY required'); };
    expectResolved(await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: noClient, inboxToken: tok, principals: NATIVE })), OWNER, 'inbox_token');
    const failing = { rpc: vi.fn(async () => { throw new Error('network'); }) };
    expectResolved(await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => failing, inboxToken: tok, principals: NATIVE })), OWNER, 'inbox_token');
    expectResolved(await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => failing, principals: NATIVE })), null, null);
  });

  it('resolveAuthorizedUser accepts native credentials only for the kinds its caller declares', async () => {
    const tok = native();
    const db = nativeDb({ tokens: { [hashToken(tok)]: { id: randomUUID(), user_id: B, kind: 'bot' } } });
    const session = async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } });
    const r = await resolveAuthorizedUser(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => db, getServerSupabaseImpl: session, principals: { api_token: ['bot'] } }));
    expectResolved(r, B, 'api_token', { kind: 'bot' });
    expectResolved(await resolveAuthorizedUser(req({ auth: `Bearer ${tok}` }), baseDeps({ getServiceSupabaseImpl: () => db, getServerSupabaseImpl: session })), null, null);
  });
});

describe('resolveUserId — session and bearer must agree (§3.2, I9)', () => {
  const session = (userId) => async () => ({ auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null } }) } });
  const CONFLICT = { userId: null, source: null, principal: NO_PRINCIPAL, error: { code: 'PRINCIPAL_CONFLICT', statusCode: 409 } };

  it('a session and a bearer that resolve to different users → a PRINCIPAL_CONFLICT refusal (409), never a throw', async () => {
    const tok = native();
    const db = nativeDb({ tokens: { [hashToken(tok)]: { id: randomUUID(), user_id: B, kind: 'clipper' } } });
    const deps = baseDeps({ checkSession: true, getServerSupabaseImpl: session(OWNER), getServiceSupabaseImpl: () => db, principals: NATIVE });
    expect(await resolveUserId(req({ auth: `Bearer ${tok}` }), deps)).toEqual(CONFLICT);
    expect(PRINCIPAL_CONFLICT).toBe('PRINCIPAL_CONFLICT');
    // Legacy bearers map to the owner, so a non-owner session with one conflicts too.
    expect(await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps({ checkSession: true, getServerSupabaseImpl: session(B) }))).toEqual(CONFLICT);
    expect(await resolveAuthorizedUser(req({ auth: 'Bearer integ' }), baseDeps({ integrationToken: 'integ', getServerSupabaseImpl: session(B) }))).toEqual(CONFLICT);
  });

  it('resolveUserIdOrOwner THROWS on a conflict — never the owner, never a null its callers would read as unscoped', async () => {
    const observe = vi.fn(() => true);
    await expect(resolveUserIdOrOwner(req({ auth: `Bearer ${TOKEN}` }), baseDeps({ checkSession: true, getServerSupabaseImpl: session(B), observe })))
      .rejects.toMatchObject({ code: 'PRINCIPAL_CONFLICT', statusCode: 409 });
    expect(observe).not.toHaveBeenCalled();
    // buildScope on a conflict must be unreachable: the only non-throwing answers carry a user.
    for (const r of [await resolveUserIdOrOwner(req(), baseDeps()), await resolveUserIdOrOwner(req({ auth: `Bearer ${TOKEN}` }), baseDeps())]) {
      expect(r.userId).toBe(OWNER);
    }
  });

  it('the same user through both, or a session with an unknown bearer, resolves to the session', async () => {
    const deps = baseDeps({ checkSession: true, getServerSupabaseImpl: session(OWNER) });
    expectResolved(await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), deps), OWNER, 'session', { principal_type: 'session' });
    expectResolved(await resolveUserId(req({ auth: `Bearer ${TOKEN.toUpperCase()}` }), deps), OWNER, 'session');
    expectResolved(await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps({ checkSession: true, getServerSupabaseImpl: session(OWNER.toUpperCase()) })), OWNER.toUpperCase(), 'session');
  });

  it('a non-owner session with a cron secret for the owner is a conflict as well', async () => {
    expect(await resolveUserId(req({ cronHeader: CRON }), baseDeps({ checkSession: true, getServerSupabaseImpl: session(B) }))).toEqual(CONFLICT);
  });

  it('every ordinary resolution carries no error field', async () => {
    for (const r of [await resolveUserId(req(), baseDeps()), await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps()),
      await resolveUserIdOrOwner(req(), baseDeps()), await resolveUserId(req({ auth: 'Bearer nope' }), baseDeps({ checkSession: true, getServerSupabaseImpl: session(OWNER) }))]) {
      expect(r).not.toHaveProperty('error');
    }
  });
});

describe('resolveUserId — observation of legacy credentials and the owner fallback (plan P0-b1 §3)', () => {
  it('observes every legacy_* outcome with the request and provenance, and nothing else', async () => {
    const observe = vi.fn(() => true);
    const deps = baseDeps({ observe, integrationToken: 'integ' });
    const inbox = req({ auth: `Bearer ${TOKEN}` });
    await resolveUserId(inbox, deps);
    const integ = req({ auth: 'Bearer integ' });
    await resolveUserId(integ, deps);
    const cron = req({ cronHeader: CRON });
    await resolveUserId(cron, deps);
    await resolveUserId(req({ auth: 'Bearer nope' }), deps);
    await resolveUserId(req(), deps);
    expect(observe.mock.calls).toEqual([[inbox, 'legacy_inbox'], [integ, 'legacy_integration'], [cron, 'legacy_cron']]);
  });

  it('observes owner_fallback from resolveUserIdOrOwner, but not when the owner is unset or a credential resolved', async () => {
    const observe = vi.fn(() => true);
    const r = req();
    await resolveUserIdOrOwner(r, baseDeps({ observe }));
    expect(observe.mock.calls).toEqual([[r, 'owner_fallback']]);
    await resolveUserIdOrOwner(req(), baseDeps({ observe, ownerUserId: null }));
    await resolveUserIdOrOwner(req({ auth: `Bearer ${TOKEN}` }), baseDeps({ observe }));
    expect(observe.mock.calls.map(([, p]) => p)).toEqual(['owner_fallback', 'legacy_inbox']);
  });

  it('never observes a session or a native credential', async () => {
    const observe = vi.fn(() => true);
    const tok = native();
    const db = nativeDb({ tokens: { [hashToken(tok)]: { id: randomUUID(), user_id: B, kind: 'clipper' } } });
    await resolveUserId(req({ auth: `Bearer ${tok}` }), baseDeps({ observe, getServiceSupabaseImpl: () => db, principals: NATIVE }));
    await resolveUserId(req(), baseDeps({ observe, checkSession: true, getServerSupabaseImpl: async () => ({ auth: { getUser: async () => ({ data: { user: { id: OWNER } } }) } }) }));
    expect(observe).not.toHaveBeenCalled();
  });

  it('a throwing observer never affects the resolution', async () => {
    const observe = () => { throw new Error('sink exploded'); };
    expectResolved(await resolveUserId(req({ auth: `Bearer ${TOKEN}` }), baseDeps({ observe })), OWNER, 'inbox_token');
    expectResolved(await resolveUserIdOrOwner(req(), baseDeps({ observe })), OWNER, 'owner_fallback');
  });

  it('uses the real observer by default (scheduled, content-free)', async () => {
    const { __setPrincipalObservationForTests } = await import('../app/api/lib/auth/principal-observation.js');
    const sink = vi.fn(async () => {}), scheduled = [];
    __setPrincipalObservationForTests({ sink, schedule: (fn) => scheduled.push(fn), now: () => 5_000_000 });
    try {
      const { observe: _omit, ...deps } = baseDeps();
      await resolveUserIdOrOwner(req({ url: 'https://osbornpa.com/api/life/tasks?x=1', method: 'POST', cookie: 'sb=1' }), deps);
      while (scheduled.length) await scheduled.shift()();
      expect(sink).toHaveBeenCalledWith({ route: '/api/life/tasks', method: 'POST', provenance: 'owner_fallback', had_bearer: false, had_cookie: true });
    } finally {
      __setPrincipalObservationForTests({ sink: async () => {}, schedule: () => {} }); // unit-test default (setup/llm-config.js)
    }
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
