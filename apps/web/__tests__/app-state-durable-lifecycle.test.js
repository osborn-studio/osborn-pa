import { afterEach, expect, it, vi } from 'vitest';
import { createAppStateAccountLifecycle } from '../lib/app-state-account-lifecycle.js';
const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
let lifecycle;
afterEach(() => { lifecycle?.dispose(); vi.useRealTimers(); });
async function fixture() {
  vi.useFakeTimers();
  let user = A, callback;
  const auth = { getUser: vi.fn(async () => ({ data: { user: { id: user } } })), onAuthStateChange: vi.fn(cb => { callback = cb; return { data: { subscription: { unsubscribe: vi.fn() } } }; }) };
  const boxes = [], options = [], page = new EventTarget(), document = new EventTarget(); document.visibilityState = 'visible';
  const onRevoke = vi.fn();
  lifecycle = createAppStateAccountLifecycle({ durable: true, getAuth: () => auth, page, document, onRevoke,
    createOutbox: option => { options.push(option); const box = { close: vi.fn(async () => {}) }; boxes.push(box); return box; },
    createSession: () => { throw new Error('legacy data plane'); },
  });
  lifecycle.start(); await vi.advanceTimersByTimeAsync(0);
  return { auth, boxes, options, page, document, onRevoke, event: (event, id) => { user = id; callback(event, { user: { id } }); } };
}
it('binds real invocation-time getUser and active principal to the exact capability across A/B/A', async () => {
  const f = await fixture(), old = lifecycle.getSnapshot().capability;
  expect(await f.options[0].getAuthenticatedUser()).toEqual({ id: A });
  f.event('SIGNED_IN', B);
  expect(old.isCurrent()).toBe(false); expect(f.options[0].getActivePrincipal()).toBe(null); expect(f.boxes[0].close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(0); f.event('SIGNED_IN', A); await vi.advanceTimersByTimeAsync(0);
  expect(lifecycle.getSnapshot().capability).not.toBe(old); expect(f.options[0].getActivePrincipal()).toBe(null);
  await expect(f.options[0].getAuthenticatedUser()).rejects.toThrow('AUTH_REQUIRED');
});
it.each(['SIGNED_IN', 'INITIAL_SESSION', 'TOKEN_REFRESHED'])('same visible principal %s preserves editor capability and one outbox', async event => {
  const f = await fixture(), old = lifecycle.getSnapshot().capability;
  f.event(event, A); expect(f.auth.getUser).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(lifecycle.getSnapshot().capability).toBe(old); expect(f.boxes).toHaveLength(1);
});
it.each(['pagehide', 'visibilitychange'])('synchronously revokes on %s; synthetic resume requires fresh getUser', async event => {
  const f = await fixture(), old = lifecycle.getSnapshot().capability;
  let checked = false;
  lifecycle.subscribe(() => { if (!lifecycle.getSnapshot().capability) { expect(f.boxes[0].close).toHaveBeenCalledOnce(); checked = true; } });
  if (event === 'pagehide') f.page.dispatchEvent(new Event(event));
  else { f.document.visibilityState = 'hidden'; f.document.dispatchEvent(new Event(event)); }
  expect(checked).toBe(true); expect(old.isCurrent()).toBe(false); expect(f.onRevoke).toHaveBeenCalledOnce();
  f.event('SIGNED_IN', A); await vi.advanceTimersByTimeAsync(0); expect(f.auth.getUser).toHaveBeenCalledTimes(1);
  f.document.visibilityState = 'visible'; f.page.dispatchEvent(new Event('pageshow'));
  expect(lifecycle.getSnapshot().capability).toBe(null); await vi.advanceTimersByTimeAsync(0);
  expect(f.auth.getUser).toHaveBeenCalledTimes(2); expect(lifecycle.getSnapshot().capability).not.toBe(old);
});
it('dispose removes page events and timers; restart uses a fresh subscription/outbox', async () => {
  const f = await fixture(); lifecycle.dispose();
  f.page.dispatchEvent(new Event('pageshow')); f.event('SIGNED_IN', A);
  await vi.advanceTimersByTimeAsync(20_000); expect(f.auth.getUser).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0); expect(f.boxes[0].close).toHaveBeenCalledOnce();
});
it.each([B, null])('invocation-time definitive identity %s revokes without an SDK event', async id => {
  const f = await fixture(), old = lifecycle.getSnapshot().capability;
  f.auth.getUser.mockResolvedValueOnce({ data: { user: id ? { id } : null }, error: null });
  await expect(f.options[0].getAuthenticatedUser()).rejects.toThrow();
  expect(old.isCurrent()).toBe(false);
  expect(f.options[0].getActivePrincipal()).toBe(null);
  expect(f.boxes[0].close).toHaveBeenCalledOnce();
  expect(f.onRevoke).toHaveBeenCalledOnce();
  expect(lifecycle.getSnapshot().capability).toBe(null);
});
it('transient invocation-time auth failure pauses cloud but retains warm local authority', async () => {
  const f = await fixture(), old = lifecycle.getSnapshot().capability;
  f.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'private network detail' } });
  await expect(f.options[0].getAuthenticatedUser()).rejects.toThrow('AUTH_UNAVAILABLE');
  expect(old.isCurrent()).toBe(true); expect(f.boxes[0].close).not.toHaveBeenCalled();
  f.auth.getUser.mockRejectedValueOnce(new Error('private transport failure'));
  await expect(f.options[0].getAuthenticatedUser()).rejects.toThrow('AUTH_UNAVAILABLE');
  expect(old.isCurrent()).toBe(true);
});
it('late verification of an old capability cannot revoke the new capability', async () => {
  const f = await fixture(); let finish;
  f.auth.getUser.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = f.options[0].getAuthenticatedUser();
  f.event('SIGNED_IN', B); await vi.advanceTimersByTimeAsync(0);
  const current = lifecycle.getSnapshot().capability;
  finish({ data: { user: null }, error: null });
  await expect(pending).rejects.toThrow();
  expect(current.isCurrent()).toBe(true); expect(f.boxes[1].close).not.toHaveBeenCalled();
});
