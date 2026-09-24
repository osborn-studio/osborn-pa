import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAppStateAccountLifecycle } from '../lib/app-state-account-lifecycle.js';

const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const user = id => ({ data: { user: id === null ? null : { id } }, error: null });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
let auth, callback, calls, lifecycle, unsubscribe;
const tick = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
  vi.useFakeTimers(); calls = []; unsubscribe = vi.fn();
  auth = {
    getUser: vi.fn(() => { const d = deferred(); calls.push(d); return d.promise; }),
    onAuthStateChange: vi.fn(cb => { callback = cb; return { data: { subscription: { unsubscribe } } }; }),
  };
  lifecycle = createAppStateAccountLifecycle({ getAuth: () => auth });
});
afterEach(() => { lifecycle.dispose(); vi.useRealTimers(); });

it('subscribes before verification, synchronously revokes before notifying, and rejects late A after expected B', async () => {
  lifecycle.start(); expect(auth.onAuthStateChange).toHaveBeenCalledOnce(); expect(auth.getUser).not.toHaveBeenCalled();
  await tick(); calls[0].resolve(user(A)); await tick();
  const cap = lifecycle.getSnapshot().capability;
  expect(cap.isCurrent()).toBe(true);
  const changes = [];
  lifecycle.subscribe(() => changes.push(cap.isCurrent()));
  expect(callback('SIGNED_IN', { user: { id: B } })).toBeUndefined();
  expect(cap.isCurrent()).toBe(false); expect(changes).toEqual([false]);
  expect(lifecycle.getSnapshot().capability).toBeNull();
  await tick(); calls[1].resolve(user(A)); await tick();
  expect(lifecycle.getSnapshot().status).toBe('error');
  expect(lifecycle.getSnapshot().capability).toBeNull();
});

it.each(['resolve', 'reject'])('supersedes an inflight getUser %s and never restores old identity', async method => {
  lifecycle.start(); await tick();
  callback('SIGNED_IN', { user: { id: B } }); await tick();
  calls[1].resolve(user(B)); await tick();
  calls[0][method](method === 'resolve' ? user(A) : new Error('private payload')); await tick();
  expect(lifecycle.getSnapshot().capability.principal).toBe(B);
});

it.each(['TOKEN_REFRESHED', 'INITIAL_SESSION', 'SIGNED_IN'])('preserves the verified capability on same-principal %s', async event => {
  lifecycle.start(); await tick(); calls[0].resolve(user(A)); await tick();
  const cap = lifecycle.getSnapshot().capability;
  callback(event, { user: { id: A } });
  expect(lifecycle.getSnapshot().capability).toBe(cap); expect(cap.isCurrent()).toBe(true);
  await Promise.resolve(); expect(auth.getUser).toHaveBeenCalledOnce();
  await tick(); expect(auth.getUser).toHaveBeenCalledTimes(2);
  expect(lifecycle.getSnapshot().capability).toBe(cap);
  calls[1].resolve(user(A)); await tick(); expect(lifecycle.getSnapshot().capability).toBe(cap);
});

it('revokes on inconclusive events, signout cancels verification without fallback', async () => {
  lifecycle.start(); await tick(); calls[0].resolve(user(A)); await tick();
  const cap = lifecycle.getSnapshot().capability;
  callback('TOKEN_REFRESHED', null); expect(cap.isCurrent()).toBe(false);
  await tick(); callback('SIGNED_OUT', null);
  calls[1].resolve(user(A)); await tick();
  expect(lifecycle.getSnapshot().status).toBe('signed-out');
  expect(auth.getUser).toHaveBeenCalledTimes(2);
});

it('bounds never-resolving verification at 15 seconds and retries a fresh generation', async () => {
  lifecycle.start(); await tick(); await vi.advanceTimersByTimeAsync(14999);
  expect(lifecycle.getSnapshot().status).toBe('verifying');
  await vi.advanceTimersByTimeAsync(1); expect(lifecycle.getSnapshot().status).toBe('error');
  lifecycle.retry(); await tick(); calls[1].resolve(user(B)); await tick();
  calls[0].reject(new Error('late private error')); await tick();
  expect(lifecycle.getSnapshot().capability.principal).toBe(B);
});

it.each([null, {}, { id: 'owner' }, { id: 12 }])('fails malformed SDK identity %j closed', async malformed => {
  lifecycle.start(); await tick(); calls[0].resolve({ data: { user: malformed } }); await tick();
  expect(lifecycle.getSnapshot().status).toBe(malformed === null ? 'signed-out' : 'error');
  expect(lifecycle.getSnapshot().capability).toBeNull();
});

it.each(['unavailable', 'subscription', 'invalid-subscription', 'getUser', 'error'])('fails %s closed without exposing native errors', async kind => {
  lifecycle.dispose();
  if (kind === 'subscription') auth.onAuthStateChange.mockImplementation(() => { throw new Error('private'); });
  if (kind === 'invalid-subscription') auth.onAuthStateChange.mockReturnValue({ data: {} });
  if (kind === 'getUser') auth.getUser.mockImplementation(() => { throw new Error('private'); });
  lifecycle = createAppStateAccountLifecycle({ getAuth: () => kind === 'unavailable' ? null : auth });
  lifecycle.start(); await tick();
  if (kind === 'error') { calls[0].resolve({ ...user(A), error: new Error('private') }); await tick(); }
  expect(lifecycle.getSnapshot().status).toBe('error');
  expect(JSON.stringify(lifecycle.getSnapshot())).not.toContain('private');
});

it('dispose revokes capabilities, subscriptions, timers and inflight work', async () => {
  lifecycle.start(); await tick(); calls[0].resolve(user(A)); await tick();
  const cap = lifecycle.getSnapshot().capability;
  callback('TOKEN_REFRESHED', { user: { id: A } }); await tick(); lifecycle.dispose();
  expect(cap.isCurrent()).toBe(false); expect(unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  calls[1].reject(new Error('private')); callback('SIGNED_IN', { user: { id: B } }); await tick();
  expect(vi.getTimerCount()).toBe(0); expect(auth.getUser).toHaveBeenCalledTimes(2);
});

it('ignores callbacks retained by a replaced subscription after retry', async () => {
  lifecycle.start(); await tick(); calls[0].resolve(user(A)); await tick();
  const oldCallback = callback;
  lifecycle.retry(); await tick(); calls[1].resolve(user(B)); await tick();
  const cap = lifecycle.getSnapshot().capability;
  oldCallback('SIGNED_OUT', null);
  expect(cap.isCurrent()).toBe(true); expect(lifecycle.getSnapshot().capability).toBe(cap);
});

it('ignores callbacks from an invalid subscription even if the SDK emits later', async () => {
  auth.onAuthStateChange.mockImplementation(cb => { callback = cb; return {}; });
  lifecycle.start(); callback('SIGNED_IN', { user: { id: A } }); await tick();
  expect(auth.getUser).not.toHaveBeenCalled(); expect(lifecycle.getSnapshot().status).toBe('error');
});

it('handles synchronous INITIAL_SESSION before subscription returns, verifying once outside that callback', async () => {
  let inside = false;
  auth.onAuthStateChange.mockImplementation(cb => {
    inside = true; cb('INITIAL_SESSION', { user: { id: B } });
    expect(auth.getUser).not.toHaveBeenCalled(); inside = false;
    return { data: { subscription: { unsubscribe } } };
  });
  lifecycle.start(); await tick(); expect(inside).toBe(false); expect(calls).toHaveLength(1);
  calls[0].resolve(user(B)); await tick(); expect(lifecycle.getSnapshot().capability.principal).toBe(B);
});

it('cancels verification scheduled by an event if subscription then throws', async () => {
  auth.onAuthStateChange.mockImplementation(cb => { callback = cb; cb('SIGNED_IN', { user: { id: A } }); throw new Error('private'); });
  lifecycle.start(); await tick(); callback('SIGNED_IN', { user: { id: B } }); await tick();
  expect(auth.getUser).not.toHaveBeenCalled(); expect(lifecycle.getSnapshot().status).toBe('error');
  expect(vi.getTimerCount()).toBe(0);
});

it('does not revive a timed-out identity if it succeeds before retry', async () => {
  lifecycle.start(); await tick(); await vi.advanceTimersByTimeAsync(15_000);
  calls[0].resolve(user(A)); await tick();
  expect(lifecycle.getSnapshot().status).toBe('error'); expect(lifecycle.getSnapshot().capability).toBeNull();
});


it.each(['mismatch', 'error', 'reject', 'null', 'timeout'])('revokes preserved SIGNED_IN capability on verification %s', async kind => {
  lifecycle.start(); await tick(); calls[0].resolve(user(A)); await tick();
  const cap = lifecycle.getSnapshot().capability;
  callback('SIGNED_IN', { user: { id: A } }); await tick();
  expect(lifecycle.getSnapshot().capability).toBe(cap); expect(cap.isCurrent()).toBe(true);
  const changes = []; lifecycle.subscribe(() => changes.push(cap.isCurrent()));
  if (kind === 'timeout') await vi.advanceTimersByTimeAsync(15_000);
  else {
    if (kind === 'reject') calls[1].reject(new Error('private'));
    else calls[1].resolve(kind === 'error' ? { ...user(A), error: new Error('private') } : user(kind === 'null' ? null : B));
    await tick();
  }
  expect(cap.isCurrent()).toBe(false); expect(changes).toEqual([false]);
  expect(lifecycle.getSnapshot().capability).toBeNull();
  expect(lifecycle.getSnapshot().status).toBe(kind === 'null' ? 'signed-out' : 'error');
  calls[1].resolve(user(A)); await tick();
  expect(lifecycle.getSnapshot().capability).toBeNull(); expect(vi.getTimerCount()).toBe(0);
});

it.each([B, null, 'owner'])('revokes synchronously for different or unknown SIGNED_IN principal %s', async id => {
  lifecycle.start(); await tick(); calls[0].resolve(user(A)); await tick();
  const cap = lifecycle.getSnapshot().capability;
  callback('SIGNED_IN', id === null ? null : { user: { id } });
  expect(cap.isCurrent()).toBe(false); expect(lifecycle.getSnapshot().capability).toBeNull();
  expect(auth.getUser).toHaveBeenCalledOnce();
  await tick(); expect(lifecycle.getSnapshot().capability).toBeNull();
  calls[1].resolve(user(B)); await tick();
  expect(lifecycle.getSnapshot().capability.principal).toBe(B);
});

it('does not grant identity from SIGNED_IN before initial verification', async () => {
  lifecycle.start(); callback('SIGNED_IN', { user: { id: A } });
  expect(lifecycle.getSnapshot().capability).toBeNull(); expect(auth.getUser).not.toHaveBeenCalled();
  await tick(); expect(lifecycle.getSnapshot().capability).toBeNull();
  calls[0].resolve(user(A)); await tick();
  expect(lifecycle.getSnapshot().capability.principal).toBe(A);
});

it.each(['resolve', 'reject'])('repeated same-principal SIGNED_IN fences superseded verification %s', async method => {
  lifecycle.start(); await tick(); calls[0].resolve(user(A)); await tick();
  const cap = lifecycle.getSnapshot().capability;
  callback('SIGNED_IN', { user: { id: A } }); await tick();
  callback('SIGNED_IN', { user: { id: A } }); await tick();
  expect(lifecycle.getSnapshot().capability).toBe(cap);
  calls[1][method](method === 'resolve' ? user(B) : new Error('superseded'));
  await tick(); expect(lifecycle.getSnapshot().capability).toBe(cap);
  calls[2].resolve(user(A)); await tick(); expect(lifecycle.getSnapshot().capability).toBe(cap);
  callback('SIGNED_IN', { user: { id: A } }); await tick();
  callback('SIGNED_IN', { user: { id: A } }); await tick();
  calls[4].resolve(user(null)); await tick();
  calls[3].resolve(user(A)); await tick();
  expect(cap.isCurrent()).toBe(false); expect(lifecycle.getSnapshot().capability).toBeNull();
  expect(lifecycle.getSnapshot().status).toBe('signed-out'); expect(vi.getTimerCount()).toBe(0);
});
