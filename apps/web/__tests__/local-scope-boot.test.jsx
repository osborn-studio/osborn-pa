// @vitest-environment jsdom
// LocalScopeBoot (design §3.7): an account change underneath a mounted page reloads it so no
// view keeps the previous account's in-memory state; a verified flip of the same user does not.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import LocalScopeBoot from '../components/LocalScopeBoot.jsx';
import { setScope, getScopeUserId, _resetScopeForTests } from '../lib/local/scope.js';
import { _configureSessionScopeForTests, signOutAndClear } from '../lib/local/session-scope.js';

vi.mock('next-intl', () => ({ useTranslations: () => (key, vars) => `${key}${vars ? JSON.stringify(vars) : ''}` }));
vi.mock('../lib/local/legacy-migration', () => ({ runLegacyMigration: async () => ({ status: 'none' }), listQuarantine: async () => [], exportQuarantine: async () => '{}' }));
vi.mock('../lib/local/outbox', () => ({ default: { replay: async () => ({}) } }));

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
let host, root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); _resetScopeForTests(); _configureSessionScopeForTests({ auth: null }); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); _configureSessionScopeForTests({}); });

it('reloads on sign-out or account switch, not on the first resolution or a verified flip', async () => {
  const reload = vi.fn();
  await act(async () => root.render(<LocalScopeBoot reload={reload} />));
  await flush();
  await act(async () => { setScope({ userId: A, verified: false }); }); // first resolution (provisional)
  await act(async () => { setScope({ userId: A, verified: true }); }); // reconnect verified the same user
  expect(reload).not.toHaveBeenCalled();
  await act(async () => { setScope({ userId: B, verified: true }); }); // switch in another tab
  expect(reload).toHaveBeenCalledTimes(1);
  await act(async () => { setScope({ userId: null }); }); // sign-out broadcast
  expect(reload).toHaveBeenCalledTimes(2);
});

it('observes from the account already resolved when it mounts', async () => {
  setScope({ userId: A, verified: true }); // resolved before the component mounts (remount, late mount)
  const reload = vi.fn();
  await act(async () => root.render(<LocalScopeBoot reload={reload} />));
  await flush();
  await act(async () => { setScope({ userId: null }); });
  expect(reload).toHaveBeenCalledTimes(1);
});

it('does not reload under an explicit sign-out: the logout request completes and the page navigates itself', async () => {
  const reload = vi.fn();
  await act(async () => root.render(<LocalScopeBoot reload={reload} />));
  await act(async () => { setScope({ userId: A, verified: true }); });
  let finish;
  const auth = { signOut: vi.fn(() => new Promise((resolve) => { finish = resolve; })) };
  let done = false;
  const signingOut = act(async () => { await signOutAndClear({ auth }); done = true; });
  await flush();
  expect(getScopeUserId()).toBeNull(); // scope cleared while the logout request is still in flight
  expect(reload).not.toHaveBeenCalled();
  finish(); await signingOut;
  expect(done).toBe(true);
  expect(reload).not.toHaveBeenCalled();
});
