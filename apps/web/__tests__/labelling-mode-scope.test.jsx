// @vitest-environment jsdom
// Blind labelling mode is per signed-in user (design §3.7): the hook reports nothing
// (not even "off") until the session user is known, whatever other tabs write meanwhile.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useLabellingMode, LABELLING_KEY } from '../components/knowledge/useLabellingMode.js';
import { storageKey, _resetScopeForTests } from '../lib/local/scope.js';
import { _configureSessionScopeForTests } from '../lib/local/session-scope.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
let host, root, state;
function Probe() { const [on, , ready] = useLabellingMode(); state = { on, ready }; return null; }
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); _resetScopeForTests(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); _configureSessionScopeForTests({}); });

it('stays not-ready (verdicts hidden) until the scope resolves, even when another tab writes storage', async () => {
  let answer;
  const auth = { getUser: () => new Promise((resolve) => { answer = () => resolve({ data: { user: { id: A } }, error: null }); }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) };
  _configureSessionScopeForTests({ auth });
  localStorage.setItem(storageKey(LABELLING_KEY, A), 'on');
  await act(async () => root.render(<Probe />));
  await flush();
  expect(state).toEqual({ on: false, ready: false });
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: storageKey(LABELLING_KEY, B) })); });
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' })); });
  expect(state).toEqual({ on: false, ready: false });
  answer();
  await flush(); await flush();
  expect(state).toEqual({ on: true, ready: true });
  // Another tab turning this user's mode off is applied; another user's key is ignored.
  await act(async () => { localStorage.setItem(storageKey(LABELLING_KEY, A), 'off'); window.dispatchEvent(new StorageEvent('storage', { key: storageKey(LABELLING_KEY, A) })); });
  expect(state).toEqual({ on: false, ready: true });
  await act(async () => { localStorage.setItem(storageKey(LABELLING_KEY, B), 'on'); window.dispatchEvent(new StorageEvent('storage', { key: storageKey(LABELLING_KEY, B) })); });
  expect(state).toEqual({ on: false, ready: true });
});
