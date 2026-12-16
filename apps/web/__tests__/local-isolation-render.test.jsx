// @vitest-environment jsdom
// Design §3.7 / I10 — the cache-first render of the real TideCalendar never
// shows another account's cached goals, and shows nothing cached without a session.
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import Dexie from 'dexie';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import TideCalendar from '../components/TideCalendar.jsx';
import { dbName, storageKey, _resetScopeForTests } from '../lib/local/scope.js';
import { _resetDbSingletonForTests } from '../lib/local/db.js';
import { _configureSessionScopeForTests } from '../lib/local/session-scope.js';
import goalRepo from '../lib/local/repos/goal.js';

vi.mock('../components/lib', () => ({
  S: {}, I: new Proxy({}, { get: () => () => null }), SK: {}, COLS: [], TIMEZONES: [],
  ld: async (_key, fallback) => fallback, sv: () => {},
  todayStr: () => '2026-10-09', todayLabel: () => 'Today', setTZ: () => {}, getTZ: () => 'UTC',
}));
vi.mock('../components/GoalPriorityMatrix', () => ({ default: () => null }));
vi.mock('../components/ProjectPriorityMatrix', () => ({ default: () => null }));
vi.mock('../components/HumanerDiary', () => ({ default: () => null }));
vi.mock('../components/GoalBoard', () => ({ default: ({ goals }) => <ul data-board>{goals.map(g => <li key={g.id}>{g.text}</li>)}</ul> }));
vi.mock('../components/WeekGridView', () => ({ default: () => null }));
vi.mock('../components/WeekScheduleView', () => ({ default: () => null }));
vi.mock('../components/MonthCalendarView', () => ({ default: () => null }));
vi.mock('../components/TaskPanel', () => ({ default: () => null }));
vi.mock('../components/MorningView', () => ({ default: () => null }));
vi.mock('../components/EveningView', () => ({ default: () => null }));
vi.mock('../components/AppHeaderNav', () => ({ default: () => null }));
vi.mock('next/link', () => ({ default: ({ href, children, ...props }) => <a {...props} href={href}>{children}</a> }));

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const A_GOAL = 'alpha-secret goal';
const B_GOAL = 'bravo-secret goal';
const goal = (id, text) => ({ id, text, column: 'today', done: false, status: 'todo', archived: false, createdAt: '2026-10-01' });

const stubAuth = (user) => ({
  getUser: async () => user ? { data: { user: { id: user } }, error: null } : { data: { user: null }, error: Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError' }) },
  getSession: async () => ({ data: { session: null } }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
});

let root, host, frames, observer, fetchResolvers, goalsRequested;
const render = () => act(async () => root.render(<TideCalendar surface="shell" queryView="board" />));
const text = () => host.textContent;

beforeEach(async () => {
  globalThis.React = React;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  _resetDbSingletonForTests(); _resetScopeForTests();
  await Dexie.delete(dbName(A)); await Dexie.delete(dbName(B));
  localStorage.clear();
  // A's caches, as the previous session left them, plus a pre-upgrade unsuffixed cache.
  localStorage.setItem(storageKey('humaner_notion_goals_cache', A), JSON.stringify({ data: [goal('a1', A_GOAL)], ts: Date.now() }));
  localStorage.setItem('humaner_notion_goals_cache', JSON.stringify({ data: [goal('a0', `${A_GOAL} legacy`)], ts: Date.now() }));
  // The goals API answers B only; the fetch is held until the test releases it so the cache-first frame is observable.
  fetchResolvers = [];
  goalsRequested = Promise.withResolvers();
  vi.stubGlobal('fetch', vi.fn((url) => new Promise((resolve) => {
    const isGoals = String(url).startsWith('/api/life/goals');
    fetchResolvers.push(() => resolve({ ok: true, status: 200, json: async () => (isGoals ? [goal('b1', B_GOAL)] : []) }));
    if (isGoals) goalsRequested.resolve();
  })));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  frames = new Set();
  observer = new MutationObserver(() => frames.add(host.textContent));
  observer.observe(host, { childList: true, subtree: true, characterData: true });
});
afterEach(async () => {
  observer.disconnect();
  await act(async () => root.unmount()); host.remove();
  vi.unstubAllGlobals(); _configureSessionScopeForTests({});
});

const release = () => act(async () => { for (const r of fetchResolvers.splice(0)) r(); });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
// Under load (CI, a concurrent build) a fixed delay is not enough: poll until the text appears.
const until = async (needle) => { for (let i = 0; i < 100 && !text().includes(needle); i++) await flush(); };

it('B signing in after A never sees A\'s cached goals in any frame, online', async () => {
  _configureSessionScopeForTests({ auth: stubAuth(B) });
  await render();
  // B reads IndexedDB first. Wait for the actual request before releasing its response.
  await act(async () => { await goalsRequested.promise; });
  expect(text()).not.toContain(A_GOAL);
  await release(); await until(B_GOAL);
  expect(text()).toContain(B_GOAL);
  for (const frame of frames) expect(frame).not.toContain(A_GOAL);
  // B's response is cached under B's key only; A's cache is untouched (its namespace, not ours to delete here).
  expect(JSON.parse(localStorage.getItem(storageKey('humaner_notion_goals_cache', B))).data[0].text).toBe(B_GOAL);
  expect(localStorage.getItem(storageKey('humaner_notion_goals_cache', A))).toContain(A_GOAL);
});

it('B offline (fetch never answers) gets no cache another account filled, not even from IndexedDB', async () => {
  _resetScopeForTests();
  const { setScope } = await import('../lib/local/scope.js');
  setScope({ userId: A, verified: true });
  await goalRepo.replaceGoals([goal('a2', `${A_GOAL} idb`)]);
  _resetScopeForTests(); _resetDbSingletonForTests();
  _configureSessionScopeForTests({ auth: stubAuth(B) });
  await render(); await flush(); await flush();
  expect(text()).not.toContain(A_GOAL);
  for (const frame of frames) expect(frame).not.toContain(A_GOAL);
});

it('A, signed in, still gets the cache-first fast path from its own namespace', async () => {
  _configureSessionScopeForTests({ auth: stubAuth(A) });
  await render(); await until(A_GOAL);
  expect(text()).toContain(A_GOAL);
  expect(text()).not.toContain('legacy'); // the unsuffixed cache is never read
});

it('a goals response that lands after an account switch is dropped, not cached for the new account', async () => {
  const { setScope } = await import('../lib/local/scope.js');
  _configureSessionScopeForTests({ auth: stubAuth(A) });
  await render(); await until(A_GOAL);
  // The browser switches to B while A's request is still on the wire.
  localStorage.removeItem(storageKey('humaner_notion_goals_cache', A));
  setScope({ userId: B, verified: true });
  fetchResolvers.splice(0).forEach((r) => r()); // answers with B_GOAL... for A's request
  await flush(); await flush();
  expect(localStorage.getItem(storageKey('humaner_notion_goals_cache', B))).toBeNull();
  expect(localStorage.getItem(storageKey('humaner_notion_goals_cache', A))).toBeNull();
  expect(await goalRepo.getCachedGoals()).toEqual([]); // B's IndexedDB cache untouched
  expect(text()).not.toContain(B_GOAL);
});

it('another tab\'s write to this account\'s cache key refreshes; other keys are ignored', async () => {
  _configureSessionScopeForTests({ auth: stubAuth(A) });
  await render(); await until(A_GOAL);
  await release(); await flush();
  const calls = fetch.mock.calls.length;
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'humaner_notion_goals_cache' })); await new Promise((r) => setTimeout(r, 300)); });
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: storageKey('humaner_notion_goals_cache', B) })); await new Promise((r) => setTimeout(r, 300)); });
  expect(fetch.mock.calls.length).toBe(calls);
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: storageKey('humaner_notion_goals_cache', A) })); await new Promise((r) => setTimeout(r, 300)); });
  expect(fetch.mock.calls.length).toBe(calls + 1);
});

it('an account switch in another tab clears A\'s goals immediately and then shows only B\'s', async () => {
  const { setScope } = await import('../lib/local/scope.js');
  _configureSessionScopeForTests({ auth: stubAuth(A) });
  await render(); await until(A_GOAL);
  await release(); await flush();
  frames.clear();
  await act(async () => { setScope({ userId: B, verified: true }); }); // what session-scope does on SIGNED_IN for B
  expect(text()).not.toContain(A_GOAL);
  // B's request is issued only after B's (empty) IndexedDB cache was consulted: release as it arrives.
  for (let i = 0; i < 100 && !text().includes(B_GOAL); i++) { await release(); await flush(); }
  expect(text()).toContain(B_GOAL);
  for (const frame of frames) expect(frame).not.toContain(A_GOAL);
  // ...and a sign-out leaves nothing of either account on screen.
  await act(async () => { setScope({ userId: null }); });
  expect(text()).not.toContain(B_GOAL);
  expect(text()).not.toContain(A_GOAL);
});

it('without a session nothing cached is rendered', async () => {
  _configureSessionScopeForTests({ auth: stubAuth(null) });
  await render(); await flush();
  for (const frame of frames) { expect(frame).not.toContain(A_GOAL); }
  expect(localStorage.getItem('humaner_notion_goals_cache')).toContain(A_GOAL); // untouched without a verified session
});
