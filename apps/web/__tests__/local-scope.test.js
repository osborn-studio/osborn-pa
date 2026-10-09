// __tests__/local-scope.test.js
// Design 2026-10-09 §3.7 / I10 — per-user browser storage scope.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';

import {
  DB_BASE_NAME, storageKey, durableStorageKey, dbName, isUserCacheKey, isUserId,
  setScope, clearScope, getScopeUserId, isScopeVerified, onScopeChange,
  scopedGetItem, scopedSetItem, scopedRemoveItem, clearUserCaches, _resetScopeForTests,
} from '../lib/local/scope.js';
import { getDb, getDbForUser, openLegacyDb, clearUserCacheTables, CACHE_TABLES, DURABLE_TABLES, USER_STORES, DB_NAME, _resetDbSingletonForTests } from '../lib/local/db.js';
import { ensureScope, signOutAndClear, purgeUserCaches, PURGE_MARKER_KEY, _configureSessionScopeForTests } from '../lib/local/session-scope.js';
import outbox, { enqueue, listPending, replay } from '../lib/local/outbox.js';
import goalRepo from '../lib/local/repos/goal.js';
import knowledgeRepo from '../lib/local/repos/knowledge.js';
import scheduleRepo from '../lib/local/repos/schedule.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

class MemoryStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

function stubAuth({ user = null, networkDown = false, stored = null } = {}) {
  const listeners = new Set();
  const auth = {
    user,
    getUser: vi.fn(async () => {
      if (networkDown) return { data: { user: null }, error: Object.assign(new Error('fetch failed'), { name: 'AuthRetryableFetchError', status: 0 }) };
      if (!auth.user) return { data: { user: null }, error: Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError', status: 400 }) };
      return { data: { user: { id: auth.user } }, error: null };
    }),
    getSession: vi.fn(async () => ({ data: { session: stored ? { user: { id: stored }, expires_at: Math.floor(Date.now() / 1000) + 3600 } : null }, error: null })),
    onAuthStateChange: vi.fn((cb) => { listeners.add(cb); return { data: { subscription: { unsubscribe: () => listeners.delete(cb) } } }; }),
    signOut: vi.fn(async () => { auth.user = null; for (const cb of listeners) await cb('SIGNED_OUT', null); }),
    emit: (event, session) => { for (const cb of listeners) cb(event, session); },
  };
  return auth;
}

beforeEach(async () => {
  _resetDbSingletonForTests();
  _resetScopeForTests();
  _configureSessionScopeForTests({ auth: null });
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('localStorage', new MemoryStorage());
  vi.stubGlobal('sessionStorage', new MemoryStorage());
  await Dexie.delete(dbName(A)); await Dexie.delete(dbName(B)); await Dexie.delete(DB_NAME);
});
afterEach(async () => {
  _resetDbSingletonForTests();
  _configureSessionScopeForTests({});
  vi.unstubAllGlobals();
});

describe('scope keys', () => {
  it('suffixes every key and database name with the user id', () => {
    expect(storageKey('humaner_notion_goals_cache', A)).toBe(`humaner_notion_goals_cache:${A}`);
    expect(storageKey('pa.reader.labelling', A)).toBe(`pa.reader.labelling:${A}`);
    expect(dbName(A)).toBe(`osborn_pa_local_v1:${A}`);
    expect(DB_BASE_NAME).toBe('osborn_pa_local_v1');
    expect(durableStorageKey('osborn-pa:life-horizon:v1:profile', A)).toBe(`osborn-pa:life-horizon:v1:profile:keep:${A}`);
  });
  it('refuses keys without a verified-looking user id', () => {
    for (const bad of [null, undefined, '', 'owner', 'A', 123]) {
      expect(() => storageKey('x', bad)).toThrow();
      expect(() => dbName(bad)).toThrow();
    }
    expect(isUserId(A)).toBe(true);
    expect(isUserId('not-a-uuid')).toBe(false);
  });
  it('tells cache keys from durable keys of the same user', () => {
    expect(isUserCacheKey(storageKey('x', A), A)).toBe(true);
    expect(isUserCacheKey(durableStorageKey('x', A), A)).toBe(false);
    expect(isUserCacheKey(storageKey('x', B), A)).toBe(false);
    expect(isUserCacheKey('x', A)).toBe(false);
  });
});

describe('scope state and scoped storage', () => {
  it('reads nothing and writes nothing without a user', () => {
    expect(getScopeUserId()).toBeNull();
    expect(scopedSetItem('k', 'v')).toBe(false);
    expect(scopedGetItem('k')).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(getDb()).toBeNull();
  });
  it('isolates values per user and notifies listeners', () => {
    const seen = [];
    onScopeChange((s) => seen.push(s.userId));
    setScope({ userId: A, verified: true });
    expect(isScopeVerified()).toBe(true);
    scopedSetItem('cache', 'A-data');
    expect(localStorage.getItem(`cache:${A}`)).toBe('A-data');
    setScope({ userId: B });
    expect(isScopeVerified()).toBe(false);
    expect(scopedGetItem('cache')).toBeNull();
    scopedSetItem('cache', 'B-data', { kind: 'session' });
    expect(sessionStorage.getItem(`cache:${B}`)).toBe('B-data');
    scopedRemoveItem('cache', { kind: 'session' });
    expect(sessionStorage.length).toBe(0);
    clearScope();
    expect(seen).toEqual([A, B, null]);
  });
  it('rejects an invalid user id as no scope', () => {
    setScope({ userId: 'owner', verified: true });
    expect(getScopeUserId()).toBeNull();
  });
});

describe('clearUserCaches', () => {
  it('removes only the user\'s cache keys, keeping durable keys and other users', () => {
    localStorage.setItem(storageKey('humaner_notion_goals_cache', A), '[A]');
    sessionStorage.setItem(storageKey('gen', A), 'A');
    localStorage.setItem(durableStorageKey('osborn-pa:life-horizon:v1:profile', A), 'health');
    localStorage.setItem(storageKey('humaner_notion_goals_cache', B), '[B]');
    localStorage.setItem('pa.reader.list', 'open');
    expect(clearUserCaches(A)).toBe(2);
    expect(localStorage.getItem(storageKey('humaner_notion_goals_cache', A))).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.getItem(durableStorageKey('osborn-pa:life-horizon:v1:profile', A))).toBe('health');
    expect(localStorage.getItem(storageKey('humaner_notion_goals_cache', B))).toBe('[B]');
    expect(localStorage.getItem('pa.reader.list')).toBe('open');
  });
});

describe('per-user databases', () => {
  it('opens one database per user with cache and durable stores', async () => {
    setScope({ userId: A, verified: true });
    const db = getDb();
    expect(db.name).toBe(`osborn_pa_local_v1:${A}`);
    expect(db.tables.map((t) => t.name).sort()).toEqual(Object.keys(USER_STORES).sort());
    expect([...CACHE_TABLES, ...DURABLE_TABLES].sort()).toEqual(Object.keys(USER_STORES).sort());
    expect(getDbForUser(B).name).toBe(`osborn_pa_local_v1:${B}`);
    expect(getDbForUser(B)).not.toBe(db);
    const legacy = openLegacyDb();
    expect(legacy.name).toBe('osborn_pa_local_v1');
    legacy.close();
  });
  it('clears cache tables but keeps outbox, quarantine and meta', async () => {
    setScope({ userId: A, verified: true });
    await goalRepo.replaceGoals([{ id: 'g1', text: 'A goal' }]);
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', body: { done: true } } });
    const db = getDb();
    await db.table('quarantine').add({ entity: 'goals' });
    await db.table('meta').put({ key: 'legacy_migration', stage: 'done' });
    expect(await clearUserCacheTables(A)).toBe(true);
    expect(await db.table('goals').count()).toBe(0);
    expect(await db.table('sync_state').count()).toBe(0);
    expect(await db.table('outbox').count()).toBe(1);
    expect(await db.table('quarantine').count()).toBe(1);
    expect(await db.table('meta').count()).toBe(1);
  });
});

describe('ensureScope', () => {
  it('sets a verified scope from auth.getUser and memoizes', async () => {
    const auth = stubAuth({ user: A });
    _configureSessionScopeForTests({ auth });
    expect(await ensureScope()).toEqual({ userId: A, verified: true });
    await ensureScope(); await ensureScope();
    expect(auth.getUser).toHaveBeenCalledTimes(1);
  });
  it('leaves no scope when there is no session (nothing cache-first is readable)', async () => {
    _configureSessionScopeForTests({ auth: stubAuth({ user: null, stored: A }) });
    expect(await ensureScope()).toEqual({ userId: null, verified: false });
    expect(await goalRepo.getCachedGoals()).toEqual([]);
    expect(getDb()).toBeNull();
  });
  it('falls back to the locally stored, unexpired session only when the auth server is unreachable', async () => {
    _configureSessionScopeForTests({ auth: stubAuth({ networkDown: true, stored: A }) });
    expect(await ensureScope()).toEqual({ userId: A, verified: false });
    _resetScopeForTests();
    const expired = stubAuth({ networkDown: true, stored: A });
    expired.getSession = async () => ({ data: { session: { user: { id: A }, expires_at: 1 } } });
    _configureSessionScopeForTests({ auth: expired });
    expect(await ensureScope()).toEqual({ userId: null, verified: false });
  });
  it('SIGNED_OUT clears the user\'s caches, keeps pending mutations, and stops replay until the same user returns', async () => {
    const auth = stubAuth({ user: A });
    _configureSessionScopeForTests({ auth });
    await ensureScope();
    await goalRepo.replaceGoals([{ id: 'g1', text: 'A goal' }]);
    scopedSetItem('humaner_notion_goals_cache', JSON.stringify({ data: [{ text: 'A goal' }], ts: Date.now() }));
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', body: { done: true } } });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));

    await auth.signOut();
    expect(getScopeUserId()).toBeNull();
    expect(localStorage.getItem(`humaner_notion_goals_cache:${A}`)).toBeNull();
    // Caches cleared, pending mutation kept, replay refuses to send with no session.
    await vi.waitFor(async () => { expect(await getDbForUser(A).table('goals').count()).toBe(0); });
    expect(await getDbForUser(A).table('outbox').count()).toBe(1);
    expect(await replay({ fetcher })).toEqual({ attempted: 0, synced: 0, failed: 0, dead: 0 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await listPending()).toEqual([]); // invisible without a session

    // B signs in: A's pending mutation is invisible and never sent under B's session.
    auth.user = B;
    auth.emit('SIGNED_IN', { user: { id: B } });
    expect(await ensureScope()).toEqual({ userId: B, verified: true });
    expect(await listPending()).toEqual([]);
    await replay({ fetcher });
    expect(fetcher).not.toHaveBeenCalled();

    // A returns: replay resumes from A's own namespace.
    auth.emit('SIGNED_OUT', null);
    auth.user = A;
    auth.emit('SIGNED_IN', { user: { id: A } });
    expect(await ensureScope()).toEqual({ userId: A, verified: true });
    expect((await listPending()).map((r) => r.user_id)).toEqual([A]);
    expect(await replay({ fetcher })).toMatchObject({ attempted: 1, synced: 1 });
  });
  it('a getUser answer that arrives after SIGNED_OUT never restores the signed-out scope', async () => {
    const auth = stubAuth({ user: A });
    let answer;
    auth.getUser = vi.fn(() => new Promise((resolve) => { answer = () => resolve({ data: { user: { id: A } }, error: null }); }));
    _configureSessionScopeForTests({ auth });
    const pending = ensureScope();
    await vi.waitFor(() => expect(auth.getUser).toHaveBeenCalled());
    auth.emit('SIGNED_OUT', null); // the user signed out while verification was in flight
    answer();
    expect(await pending).toEqual({ userId: null, verified: false });
    expect(getScopeUserId()).toBeNull();
    // ...and a newer account is never overwritten by the older answer either.
    auth.user = B; auth.getUser = async () => ({ data: { user: { id: B } }, error: null });
    auth.emit('SIGNED_IN', { user: { id: B } });
    expect(await ensureScope()).toEqual({ userId: B, verified: true });
  });
  it('a verified sign-in adopts the owner\'s device-only legacy keys synchronously', async () => {
    localStorage.setItem('osborn-pa:life-horizon:v1:profile', '{"version":1,"value":{"height":180}}');
    _configureSessionScopeForTests({ auth: stubAuth({ user: A }) });
    await ensureScope();
    expect(localStorage.getItem('osborn-pa:life-horizon:v1:profile')).toBeNull();
    expect(localStorage.getItem(durableStorageKey('osborn-pa:life-horizon:v1:profile', A))).toBe('{"version":1,"value":{"height":180}}');
  });
  it('a provisional scope is re-verified when the network returns or the token refreshes', async () => {
    vi.stubGlobal('window', new EventTarget());
    const auth = stubAuth({ networkDown: true, stored: A, user: A });
    _configureSessionScopeForTests({ auth });
    expect(await ensureScope()).toEqual({ userId: A, verified: false });
    expect(await ensureScope()).toEqual({ userId: A, verified: false }); // memoized while offline
    auth.getUser = vi.fn(async () => ({ data: { user: { id: A } }, error: null }));
    window.dispatchEvent(new Event('online'));
    expect(await ensureScope()).toEqual({ userId: A, verified: true });
    expect(auth.getUser).toHaveBeenCalledTimes(1);
    // The same for a token refresh of the same user while provisional.
    _resetScopeForTests(); _configureSessionScopeForTests({ auth: stubAuth({ networkDown: true, stored: A, user: A }) });
    const auth2 = stubAuth({ networkDown: true, stored: A, user: A });
    _configureSessionScopeForTests({ auth: auth2 });
    expect(await ensureScope()).toEqual({ userId: A, verified: false });
    auth2.getUser = async () => ({ data: { user: { id: A } }, error: null });
    auth2.emit('TOKEN_REFRESHED', { user: { id: A } });
    expect(await ensureScope()).toEqual({ userId: A, verified: true });
  });
  it('reconnecting verifies a provisional scope on its own (no consumer call needed)', async () => {
    vi.stubGlobal('window', new EventTarget());
    const auth = stubAuth({ networkDown: true, stored: A, user: A });
    _configureSessionScopeForTests({ auth });
    expect(await ensureScope()).toEqual({ userId: A, verified: false });
    const seen = [];
    onScopeChange((s) => seen.push(s));
    auth.getUser = vi.fn(async () => ({ data: { user: { id: A } }, error: null }));
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(isScopeVerified()).toBe(true));
    expect(seen).toEqual([{ userId: A, verified: true }]);
  });
  it('a session that appears while the first getUser is pending is resolved without a consumer asking', async () => {
    const auth = stubAuth({ user: null });
    let answer;
    auth.getUser = vi.fn(() => new Promise((resolve) => { answer = () => resolve({ data: { user: null }, error: Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError' }) }); }));
    _configureSessionScopeForTests({ auth });
    const first = ensureScope();
    await vi.waitFor(() => expect(auth.getUser).toHaveBeenCalled());
    auth.user = A; auth.getUser = vi.fn(async () => ({ data: { user: { id: A } }, error: null }));
    auth.emit('SIGNED_IN', { user: { id: A } }); // sign-in completes while the stale answer is outstanding
    answer();
    expect(await first).toEqual({ userId: null, verified: false }); // the stale answer publishes nothing...
    await vi.waitFor(() => expect(getScopeUserId()).toBe(A)); // ...and the new session resolves on its own
    expect(isScopeVerified()).toBe(true);
    // An account switch likewise establishes the new user's scope by itself.
    auth.user = B; auth.getUser = vi.fn(async () => ({ data: { user: { id: B } }, error: null }));
    auth.emit('SIGNED_IN', { user: { id: B } });
    await vi.waitFor(() => expect(getScopeUserId()).toBe(B));
  });
  it('a verified sign-in never moves health slots another account has claimed', async () => {
    localStorage.setItem('pa.local.legacyClaim', A);
    localStorage.setItem('osborn-pa:life-horizon:v1:profile', 'A-health');
    _configureSessionScopeForTests({ auth: stubAuth({ user: B }) });
    await ensureScope();
    expect(localStorage.getItem('osborn-pa:life-horizon:v1:profile')).toBe('A-health');
    expect(localStorage.getItem(durableStorageKey('osborn-pa:life-horizon:v1:profile', B))).toBeNull();
  });
  it('a blocked localStorage accessor never turns a verified session into an empty scope', async () => {
    vi.stubGlobal('window', new EventTarget());
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
    try {
      _configureSessionScopeForTests({ auth: stubAuth({ user: A }) });
      expect(await ensureScope()).toEqual({ userId: A, verified: true });
      expect(await replay({ fetcher: vi.fn(async () => ({ ok: true, status: 200 })) })).toMatchObject({ attempted: 0 });
      const { runLegacyMigration } = await import('../lib/local/legacy-migration.js');
      await expect(runLegacyMigration({ userId: A, verified: true, replay })).resolves.toMatchObject({ status: expect.any(String) });
    } finally { delete globalThis.localStorage; }
  });
  it('the verdict-exposure history is durable: it survives sign-out and the legacy key is moved, not deleted', async () => {
    const { markVerdictSeen, wasVerdictSeen, SEEN_KEY } = await import('../components/knowledge/useLabellingMode.js');
    localStorage.setItem(SEEN_KEY, JSON.stringify(['legacy-article'])); // pre-upgrade, unsuffixed
    const auth = stubAuth({ user: A });
    _configureSessionScopeForTests({ auth });
    await ensureScope();
    expect(localStorage.getItem(SEEN_KEY)).toBeNull(); // adopted into the user's durable namespace
    expect(wasVerdictSeen('legacy-article')).toBe(true);
    markVerdictSeen('seen-article');
    expect(localStorage.getItem(durableStorageKey(SEEN_KEY, A))).toContain('seen-article');
    await auth.signOut();
    expect(localStorage.getItem(durableStorageKey(SEEN_KEY, A))).toContain('seen-article'); // not a cache
    auth.user = A; auth.emit('SIGNED_IN', { user: { id: A } });
    await ensureScope();
    expect(wasVerdictSeen('seen-article')).toBe(true); // a seen article can never be labelled blind later
  });
  it('a legacy exposure history is unioned into one already written under the new namespace', async () => {
    const { wasVerdictSeen, SEEN_KEY } = await import('../components/knowledge/useLabellingMode.js');
    localStorage.setItem(SEEN_KEY, JSON.stringify(['legacy-only', 'both']));
    localStorage.setItem(durableStorageKey(SEEN_KEY, A), JSON.stringify(['both', 'scoped-only'])); // seen under a provisional scope first
    _configureSessionScopeForTests({ auth: stubAuth({ user: A }) });
    await ensureScope();
    expect(JSON.parse(localStorage.getItem(durableStorageKey(SEEN_KEY, A)))).toEqual(['legacy-only', 'both', 'scoped-only']);
    for (const id of ['legacy-only', 'both', 'scoped-only']) expect(wasVerdictSeen(id)).toBe(true);
    expect(localStorage.getItem(SEEN_KEY)).toBeNull();
  });
  it('a provisional (offline) scope leaves legacy data untouched', async () => {
    localStorage.setItem('osborn-pa:life-horizon:v1:profile', 'legacy');
    _configureSessionScopeForTests({ auth: stubAuth({ networkDown: true, stored: A }) });
    await ensureScope();
    expect(localStorage.getItem('osborn-pa:life-horizon:v1:profile')).toBe('legacy');
  });
  it('an account switch without SIGNED_OUT purges the previous user like a sign-out', async () => {
    const auth = stubAuth({ user: A });
    _configureSessionScopeForTests({ auth });
    await ensureScope();
    scopedSetItem('humaner_notion_goals_cache', 'A');
    auth.emit('SIGNED_IN', { user: { id: B } });
    expect(getScopeUserId()).toBeNull();
    expect(localStorage.getItem(`humaner_notion_goals_cache:${A}`)).toBeNull();
  });
  it('finishes an interrupted IndexedDB purge on the next load', async () => {
    setScope({ userId: A, verified: true });
    await goalRepo.replaceGoals([{ id: 'g1', text: 'A goal' }]);
    _resetScopeForTests();
    localStorage.setItem(PURGE_MARKER_KEY, JSON.stringify([A]));
    _configureSessionScopeForTests({ auth: stubAuth({ user: B }) });
    await ensureScope();
    expect(await getDbForUser(A).table('goals').count()).toBe(0);
    expect(localStorage.getItem(PURGE_MARKER_KEY)).toBeNull();
  });
});

describe('signOutAndClear (account page)', () => {
  it('clears the scope before anything awaits, and nothing re-resolves the still-live session meanwhile', async () => {
    const auth = stubAuth({ user: A });
    _configureSessionScopeForTests({ auth });
    await ensureScope();
    let finish;
    auth.signOut = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const run = signOutAndClear({ auth });
    expect(getScopeUserId()).toBeNull(); // synchronously, before the IndexedDB purge or the logout request
    // A late response for A arrives while the purge/logout is in flight: the requester check fails,
    // and even a direct scoped write is a no-op. Nothing of A comes back into localStorage.
    expect(scopedSetItem('humaner_notion_goals_cache', 'A-late')).toBe(false);
    expect(await ensureScope()).toEqual({ userId: null, verified: false }); // not re-resolved during sign-out
    expect(auth.getUser).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(`humaner_notion_goals_cache:${A}`)).toBeNull();
    await vi.waitFor(() => expect(auth.signOut).toHaveBeenCalled()); // the purge finished; the logout request is in flight
    finish(); await run;
    expect(localStorage.getItem(`humaner_notion_goals_cache:${A}`)).toBeNull();
  });

  it('clears caches and scope before ending the session, keeping the outbox', async () => {
    const auth = stubAuth({ user: A });
    _configureSessionScopeForTests({ auth });
    await ensureScope();
    scopedSetItem('pa.reader.labelling', 'on');
    await goalRepo.replaceGoals([{ id: 'g1', text: 'A goal' }]);
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', body: {} } });
    const order = [];
    auth.signOut = vi.fn(async () => { order.push(['signOut', getScopeUserId(), localStorage.getItem(`pa.reader.labelling:${A}`)]); });
    await signOutAndClear({ auth });
    expect(order).toEqual([['signOut', null, null]]);
    expect(await getDbForUser(A).table('goals').count()).toBe(0);
    expect(await getDbForUser(A).table('outbox').count()).toBe(1);
  });
});

describe('cache writes bound to the requesting account', () => {
  it('writes a response fetched for A into A\'s database even after the scope moved to B', async () => {
    setScope({ userId: B, verified: true });
    await goalRepo.replaceGoals([{ id: 'g1', text: 'A goal' }], { userId: A });
    await knowledgeRepo.replaceArticles([{ id: 'k1', title: 'A article' }], { userId: A });
    await knowledgeRepo.setArticleContent('k1', 'A body', { userId: A });
    await scheduleRepo.replaceRange([{ id: 'e1', date: '2026-10-09', title: 'A event' }], { from: '2026-10-09', to: '2026-10-09', userId: A });
    for (const table of ['goals', 'knowledge', 'schedule']) {
      expect(await getDbForUser(B).table(table).count()).toBe(0);
      expect(await getDbForUser(A).table(table).count()).toBe(1);
    }
    expect((await getDbForUser(A).table('knowledge').get('k1'))._content).toBe('A body');
    expect(await getDbForUser(B).table('sync_state').count()).toBe(0);
    expect((await getDbForUser(A).table('sync_state').toArray()).map((r) => r.entity).sort()).toEqual(['goals', 'knowledge', 'schedule']);
    // B's own reads see nothing of it.
    expect(await goalRepo.getCachedGoals()).toEqual([]);
    expect(await knowledgeRepo.getCachedArticleContent('k1')).toBeNull();
  });
  it('publishes a verified scope only after the owner\'s device-only keys were adopted', async () => {
    localStorage.setItem('osborn-pa:life-horizon:v1:profile', 'health');
    const seen = [];
    onScopeChange((s) => seen.push([s.verified, localStorage.getItem(durableStorageKey('osborn-pa:life-horizon:v1:profile', A))]));
    _configureSessionScopeForTests({ auth: stubAuth({ user: A }) });
    await ensureScope();
    expect(seen).toEqual([[true, 'health']]);
  });
});

describe('outbox user binding', () => {
  it('stamps the creating user and refuses to send under another session', async () => {
    setScope({ userId: A, verified: true });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', body: { done: true } } });
    const [row] = await listPending();
    expect(row.user_id).toBe(A);
    // A foreign entry placed in this database (e.g. a bug or a hand-copied row) is never sent.
    await getDb().table('outbox').add({ ...row, seq: undefined, user_id: B, dedupe_key: 'goals:patch:g2:' });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    const summary = await replay({ fetcher });
    expect(summary).toMatchObject({ attempted: 1, synced: 1, refused: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await getDb().table('outbox').filter((r) => r.user_id === B && r.status === 'pending').count()).toBe(1);
  });
  it('enqueue stamps the owner captured with the database, not the scope after its IDB await', async () => {
    setScope({ userId: A, verified: true });
    const run = enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', body: { done: true } } });
    setScope({ userId: B, verified: true }); // switch while the dedupe query is pending
    expect(await run).toBe(1);
    const [row] = await getDbForUser(A).table('outbox').toArray();
    expect(row.user_id).toBe(A);
    expect(await getDbForUser(B).table('outbox').count()).toBe(0);
  });
  it('enqueue without a session stores nothing and reports null', async () => {
    expect(await outbox.enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/x', method: 'PATCH' } })).toBeNull();
  });
  it('a replay keeps writing to the database it started for after an account switch', async () => {
    // A's request is in flight when B takes over the browser: A's result must not mark B's seq=1 entry.
    setScope({ userId: A, verified: true });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'a1', request: { url: '/api/life/goals?id=a1', method: 'PATCH', body: { done: true } } });
    setScope({ userId: B, verified: true });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'b1', request: { url: '/api/life/goals?id=b1', method: 'PATCH', body: { done: true } } });
    setScope({ userId: A, verified: true });
    let release;
    const fetcher = vi.fn(() => new Promise((resolve) => { release = () => resolve({ ok: true, status: 200 }); }));
    const run = replay({ fetcher });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    setScope({ userId: B, verified: true }); // switch while A's request is on the wire
    release();
    expect(await run).toMatchObject({ attempted: 1, synced: 1 });
    expect((await getDbForUser(A).table('outbox').get(1)).status).toBe('synced');
    expect((await getDbForUser(B).table('outbox').get(1)).status).toBe('pending'); // untouched, never sent
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('a sign-out between preparation and the wire leaves the entry queued', async () => {
    setScope({ userId: A, verified: true });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'a1', request: { url: '/api/life/goals?id=a1', method: 'PATCH', body: { done: true } } });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    const unsubscribe = outbox.subscribe(() => { clearScope(); });
    const summary = await replay({ fetcher });
    unsubscribe();
    expect(fetcher).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ attempted: 0, synced: 0 });
    expect((await getDbForUser(A).table('outbox').get(1)).status).toBe('pending');
  });
  it('purgeUserCaches never touches another user\'s database', async () => {
    setScope({ userId: B, verified: true });
    await goalRepo.replaceGoals([{ id: 'g2', text: 'B goal' }]);
    await purgeUserCaches(A);
    expect(await getDbForUser(B).table('goals').count()).toBe(1);
  });
});
