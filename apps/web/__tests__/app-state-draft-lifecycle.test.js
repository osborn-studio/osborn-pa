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
it('same verified principal receives a data copy with a new permanently fenced capability', async () => {
  const f = await fixture(), old = lifecycle.getSnapshot().capability;
  old.drafts.set('draft', { text: 'original' });
  f.page.dispatchEvent(new Event('pagehide'));
  old.drafts.set('draft', { text: 'late callback' });
  f.event('TOKEN_REFRESHED', A);
  expect(f.auth.getUser).toHaveBeenCalledTimes(1);
  f.page.dispatchEvent(new Event('pageshow')); await vi.advanceTimersByTimeAsync(0);
  const fresh = lifecycle.getSnapshot().capability;
  expect(fresh).not.toBe(old); expect(fresh.outbox).not.toBe(old.outbox);
  expect(fresh.drafts.get('draft')).toEqual({ text: 'original' });
  expect(old.getController('milestones')).toBeNull();
});
it.each(['SIGNED_OUT', 'USER_UPDATED', 'PASSWORD_RECOVERY', 'ABA', 'null', 'error', 'timeout'])('discards continuity on suspended %s', async kind => {
  const f = await fixture(); lifecycle.getSnapshot().capability.drafts.set('draft', { text: 'private' });
  f.page.dispatchEvent(new Event('pagehide'));
  if (kind === 'ABA') { f.event('SIGNED_IN', B); f.event('SIGNED_IN', A); }
  else if (['SIGNED_OUT', 'USER_UPDATED', 'PASSWORD_RECOVERY'].includes(kind)) f.event(kind, A);
  else if (kind === 'null') f.auth.getUser.mockResolvedValueOnce({ data: { user: null } });
  else if (kind === 'error') f.auth.getUser.mockRejectedValueOnce(new Error('private'));
  else f.auth.getUser.mockImplementationOnce(() => new Promise(() => {}));
  f.page.dispatchEvent(new Event('pageshow')); await vi.advanceTimersByTimeAsync(15001);
  if (!lifecycle.getSnapshot().capability) { lifecycle.retry(); await vi.advanceTimersByTimeAsync(0); }
  expect(lifecycle.getSnapshot().capability.drafts.get('draft')).toBeUndefined();
});
it('stale resume verification cannot restore a draft after a different principal hint', async () => {
  const f = await fixture(); lifecycle.getSnapshot().capability.drafts.set('draft', { text: 'private' });
  f.page.dispatchEvent(new Event('pagehide'));
  let resolve; f.auth.getUser.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  f.page.dispatchEvent(new Event('pageshow')); await vi.advanceTimersByTimeAsync(0);
  f.event('SIGNED_IN', B); f.event('SIGNED_IN', A); await vi.advanceTimersByTimeAsync(0);
  resolve({ data: { user: { id: A } } }); await vi.advanceTimersByTimeAsync(0);
  expect(lifecycle.getSnapshot().capability.drafts.get('draft')).toBeUndefined();
});
it('initial hidden boundary issues no authority or drafts until visible proof', async () => {
  lifecycle?.dispose(); vi.useFakeTimers();
  const page = new EventTarget(), document = new EventTarget(); document.visibilityState = 'hidden';
  const auth = { getUser: vi.fn(async () => ({data:{user:{id:A}}})), onAuthStateChange: () => ({data:{subscription:{unsubscribe(){}}}}) };
  lifecycle = createAppStateAccountLifecycle({durable:true,page,document,getAuth:()=>auth,createOutbox:()=>({close:async()=>{}})});
  lifecycle.start(); await vi.advanceTimersByTimeAsync(16000);
  expect(auth.getUser).not.toHaveBeenCalled(); expect(lifecycle.getSnapshot().capability).toBeNull();
  document.visibilityState = 'visible'; page.dispatchEvent(new Event('pageshow')); await vi.advanceTimersByTimeAsync(0);
  expect(lifecycle.getSnapshot().capability.drafts.entries()).toEqual([]);
});
it('same-account hint during pending resume restarts proof without discarding data', async () => {
  const f = await fixture(); lifecycle.getSnapshot().capability.drafts.set('draft',{text:'retain'});
  f.page.dispatchEvent(new Event('pagehide'));
  f.page.dispatchEvent(new Event('pageshow')); f.event('TOKEN_REFRESHED',A);
  expect(f.auth.getUser).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(lifecycle.getSnapshot().capability.drafts.get('draft')).toEqual({text:'retain'});
});
