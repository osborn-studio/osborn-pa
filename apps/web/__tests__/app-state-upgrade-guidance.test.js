import { afterEach, expect, it, vi } from 'vitest';
import { createScopedAppStateSession } from '../lib/scoped-app-state-session.js';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const K = 'milestones', exact = { error: 'upgrade_required', required_protocol: 'cas-v2' };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const response = (status, body, principal = A) => ({ ok: status === 200, status, headers: new Headers({ 'X-PA-Principal': principal }), json: async () => body });
function setup(rejection = response(409, exact), cache = []) {
  const storage = { getItem: () => JSON.stringify(cache), setItem: () => { throw Error('quota'); } };
  const fetchImpl = vi.fn(async (_, opts) => opts.method === 'PUT' ? rejection : response(200, { value: [{ id: 'cloud', name: 'Cloud' }] }));
  return { s: createScopedAppStateSession({ principal: A, storage, fetchImpl }), fetchImpl };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
it('keeps union in memory with failed cache and sticky suppression across new loads, edits and other keys', async () => {
  const { s, fetchImpl } = setup(undefined, [{ id: 'local', name: 'Local' }]);
  const seen = vi.fn(); s.subscribe(K, seen);
  const first = await s.load(K);
  expect(first.source).toBe('local'); expect(first.list.map(x => x.id)).toEqual(['local', 'cloud']);
  expect(s.getStatus(K)).toBe('upgrade_required'); expect(seen).toHaveBeenCalledOnce();
  const edited = [...first.list, { id: 'edit', name: 'Edited' }];
  expect(await s.save(K, edited)).toBe(false);
  expect((await s.load(K)).list).toEqual(edited);
  expect(s.getStatus(K)).toBe('upgrade_required');
  expect(fetchImpl.mock.calls.filter(([, o]) => o.method === 'PUT')).toHaveLength(1);
  expect(s.getStatus('project-priority-v2')).toBeNull();
});
it.each([[409, {}], [409, { error:'upgrade_required' }], [500, exact], [409, { ...exact, extra:true }], [409, exact, B], [409, null]])('does not classify generic/malformed/unbound %j', async (status, body, principal) => {
  const { s } = setup(response(status, body, principal)); await s.load(K); expect(await s.save(K, [])).toBe(false);
  expect(s.getStatus(K)).toBeNull();
});
it.each(['timeout', 'generation', 'account'])('ignores late rejection body after %s', async kind => {
  vi.useFakeTimers(); const body = deferred(), entered = deferred();
  const res = response(409, exact); res.json = () => { entered.resolve(); return body.promise; };
  const { s } = setup(res); await s.load(K); const seen = vi.fn(); s.subscribe(K, seen);
  const pending = s.save(K, [{ id:'draft' }]); await entered.promise;
  if (kind === 'timeout') await vi.advanceTimersByTimeAsync(15000);
  if (kind === 'generation') await s.load(K);
  if (kind === 'account') s.invalidate();
  body.resolve(exact); expect(await pending).toBe(false); await vi.advanceTimersByTimeAsync(0);
  expect(seen).not.toHaveBeenCalled(); expect(s.getStatus(K)).toBeNull();
  const later = setup(); expect(later.s.getStatus(K)).toBeNull();
});
it('shares the original 15s deadline between headers and error body without late side effects or private diagnostics', async () => {
  vi.useFakeTimers(); const headers=deferred(), body=deferred(), entered=deferred();
  const {s,fetchImpl}=setup(); await s.load(K);
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  fetchImpl.mockReturnValueOnce(headers.promise);
  const pending=s.save(K,[{id:'private-token-like-content'}]);
  await vi.advanceTimersByTimeAsync(10000);
  headers.resolve({...response(409,exact),json:()=>{entered.resolve();return body.promise;}});await entered.promise;
  await vi.advanceTimersByTimeAsync(5000);expect(await pending).toBe(false);
  body.resolve(exact);await vi.advanceTimersByTimeAsync(0);expect(s.getStatus(K)).toBeNull();
  expect(warn.mock.calls).toEqual([['[app-state-sync] PUT failed',{category:'timeout'}]]);
});
it('keeps a fresh initial union after an earlier successful read and preserves newer edits during a pending rejection', async () => {
  const {s,fetchImpl}=setup();await s.load(K);
  const body=deferred(),entered=deferred();
  fetchImpl.mockResolvedValueOnce({...response(409,exact),json:()=>{entered.resolve();return body.promise;}});
  const first=s.save(K,[{id:'old-edit'}]);await entered.promise;
  fetchImpl.mockResolvedValueOnce(response(500,{}));
  const latest=[{id:'latest-edit'}];expect(await s.save(K,latest)).toBe(false);
  body.resolve(exact);expect(await first).toBe(false);
  expect((await s.load(K)).list).toEqual(latest);
});
it('A to B to A cannot deliver a late old body or retain old subscriptions', async () => {
  const body=deferred(),entered=deferred(),old=setup({...response(409,exact),json:()=>{entered.resolve();return body.promise;}}).s;
  await old.load(K);const observe=vi.fn();old.subscribe(K,observe);
  const pending=old.save(K,[]);await entered.promise;old.invalidate();
  const b=createScopedAppStateSession({principal:B,storage:{getItem:()=>null,setItem:()=>{}},fetchImpl:async()=>response(200,{value:[]},B)});
  await b.load(K);b.invalidate();const current=setup().s;await current.load(K);
  body.resolve(exact);expect(await pending).toBe(false);expect(observe).not.toHaveBeenCalled();expect(current.getStatus(K)).toBeNull();
});
it('a malformed JSON error body stays a generic failure', async () => {
  const {s}=setup({...response(409,exact),json:async()=>{throw SyntaxError('private');}});
  await s.load(K);expect(await s.save(K,[])).toBe(false);expect(s.getStatus(K)).toBeNull();
});
it('revokes remaining observers synchronously if a notification invalidates its session', async()=>{
  const {s}=setup();await s.load(K);const later=vi.fn();
  s.subscribe(K,()=>s.invalidate());s.subscribe(K,later);
  expect(await s.save(K,[])).toBe(false);expect(later).not.toHaveBeenCalled();
});
