// @vitest-environment jsdom
import React, { act, StrictMode, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AppStateAccountBoundary, { useAppStateAccount } from '../components/AppStateAccountBoundary.jsx';
import MilestoneView from '../components/MilestoneView.jsx';
import ProjectPriorityMatrix from '../components/ProjectPriorityMatrix.jsx';

const sdk = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../lib/supabase/client.js', () => ({ getBrowserSupabase: sdk.get }));
vi.mock('../components/lib', () => ({
  I: new Proxy({}, { get: () => () => null }), S: {}, toLocalDateString: v => v || null,
  ld: async (key, fallback) => JSON.parse(localStorage.getItem(key) || 'null') ?? fallback,
  sv: async (key, value) => localStorage.setItem(key, JSON.stringify(value)),
}));
vi.mock('../components/GanttView', () => ({ default: () => <div>Static Gantt</div> }));
const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const cases = [
  ['matrix', ProjectPriorityMatrix, 'project-priority-v2', 'tidecal:project-priority-v2', { id: 'proj-qinglvjian', title: 'A private project', status: 'active', importanceManual: 50, urgencyManual: 35, stakeholders: [] }],
  ['milestone', MilestoneView, 'milestones', 'humaner_milestones', { id: 'one', name: 'A private milestone', date: '2026-12-31', status: 'upcoming', note: 'A owner note' }],
];
let root, host, auth, cb, users, requests, unsub;
const render = node => act(async () => root.render(node));
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const verify = async (id, d = users.at(-1)) => act(async () => { d.resolve({ data: { user: id ? { id } : null }, error: null }); });
const event = (name, id) => act(() => cb(name, id ? { user: { id } } : null));
const click = node => act(async () => { expect(node).toBeTruthy(); node.click(); });
const button = label => [...host.querySelectorAll('button')].find(n => n.textContent.trim() === label);
const fill = async (selector, value) => act(async () => {
  const node = host.querySelector(selector); expect(node).toBeTruthy();
  const proto = node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value);
  node.dispatchEvent(new Event('input', { bubbles: true }));
});
const reads = () => requests.filter(r => r.opts.method !== 'PUT');
const writes = () => requests.filter(r => r.opts.method === 'PUT');
const response = (r, value, ok = true) => ({ ok, status: ok ? 200 : 503, headers: new Headers({ 'X-PA-Principal': r.opts.headers.get('X-PA-Expected-Principal') }), json: async () => ({ value }) });
const settle = (r, value, ok = true) => act(async () => { r.resolve(response(r, value, ok)); });
async function hydrate(Component, item) {
  await render(<Component accountScoped />); await tick(); await verify(A);
  await settle(reads().at(-1), [item]);
  for (const r of writes()) await settle(r, null);
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const cache = new Map();
  vi.stubGlobal('localStorage', { getItem: vi.fn(k => cache.get(k) ?? null), setItem: vi.fn((k, v) => cache.set(k, v)) });
  users = []; requests = []; unsub = vi.fn();
  auth = { getUser: vi.fn(() => { const d = deferred(); users.push(d); return d.promise; }), onAuthStateChange: vi.fn(c => { cb = c; return { data: { subscription: { unsubscribe: unsub } } }; }) };
  sdk.get.mockReset().mockReturnValue({ auth });
  vi.stubGlobal('fetch', vi.fn((url, opts) => { const d = deferred(); requests.push({ ...d, url, opts }); return d.promise; }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

for (const [name, Component, key, legacy, item] of cases) describe(name + ' scoped GUI', () => {
  it('renders only identity status before getUser and never touches legacy business cache', async () => {
    const raw = JSON.stringify([item]); localStorage.setItem(legacy, raw); localStorage.setItem(legacy + ':cloudmerged', 'true');
    await render(<Component accountScoped />);
    expect(host.textContent).toContain('正在验证'); expect(host.querySelector('input')).toBeNull();
    expect(requests).toHaveLength(0); expect(localStorage.getItem).not.toHaveBeenCalled();
    await tick(); await verify(A); await settle(reads()[0], [item]);
    expect(host.textContent).toContain(item.title || item.name);
    expect(requests.every(r => r.opts.headers.get('X-PA-Expected-Principal') === A)).toBe(true);
    expect(localStorage.getItem.mock.calls.some(([k]) => k === legacy || k === legacy + ':cloudmerged')).toBe(false);
    expect(localStorage.getItem(legacy)).toBe(raw); expect(localStorage.getItem(legacy + ':cloudmerged')).toBe('true');
  });

  it('removes old content/form before B verification and fences a late A PUT', async () => {
    await hydrate(Component, item);
    if (name === 'matrix') { await fill('[placeholder="输入项目名称"]', 'A unsaved draft'); await click(host.querySelector('[aria-label^="归档 "]')); }
    else { await click(host.querySelector('[title="切换状态"]')); await click(button('新建')); await fill('[placeholder="里程碑名称"]', 'A unsaved draft'); }
    const oldWrite = writes().at(-1), oldCache = localStorage.getItem(`pa:app-state:v1:${A}:${key}`);
    event('SIGNED_IN', B);
    expect(host.textContent).not.toContain('A private'); expect(host.textContent).not.toContain('A owner'); expect(host.querySelector('input')).toBeNull();
    await tick(); await verify(B); const bRead = reads().at(-1);
    await settle(oldWrite, null); expect(localStorage.getItem(`pa:app-state:v1:${A}:${key}`)).toBe(oldCache);
    await settle(bRead, [{ ...item, title: 'B content', name: 'B content', note: '' }]);
    expect(host.textContent).toContain('B content'); expect(host.textContent).not.toContain('A private');
    expect([...host.querySelectorAll('input')].some(n => n.value === 'A unsaved draft')).toBe(false);
  });

  it.each(['GET', 'JSON'])('ignores old %s completion after switch', async phase => {
    await render(<Component accountScoped />); await tick(); await verify(A);
    const old = reads()[0], body = deferred();
    if (phase === 'JSON') await act(async () => old.resolve({ ...response(old, []), json: () => body.promise }));
    event('SIGNED_IN', B); await tick(); await verify(B);
    await settle(reads().at(-1), [{ ...item, title: 'B content', name: 'B content', note: '' }]);
    if (phase === 'GET') await settle(old, [item]); else await act(async () => body.resolve({ value: [item] }));
    expect(host.textContent).not.toContain('A private'); expect(host.textContent).toContain('B content');
    expect(localStorage.getItem(`pa:app-state:v1:${A}:${key}`)).toBeNull();
    expect(writes().every(r => r.opts.headers.get('X-PA-Expected-Principal') === B)).toBe(true);
  });

  it.each(['TOKEN_REFRESHED', 'INITIAL_SESSION', 'SIGNED_IN'])('preserves unsaved form on same-principal %s', async kind => {
    await hydrate(Component, item);
    if (name === 'milestone') await click(button('新建'));
    const selector = name === 'matrix' ? '[placeholder="输入项目名称"]' : '[placeholder="里程碑名称"]';
    await fill(selector, 'unsaved'); const input = host.querySelector(selector), count = reads().length;
    event(kind, A);
    expect(host.querySelector(selector)).toBe(input); expect(input.value).toBe('unsaved');
    expect(auth.getUser).toHaveBeenCalledOnce();
    await tick(); expect(auth.getUser).toHaveBeenCalledTimes(2);
    expect(host.querySelector(selector)).toBe(input); expect(input.value).toBe('unsaved');
    await verify(A);
    expect(host.querySelector(selector)).toBe(input); expect(input.value).toBe('unsaved'); expect(reads()).toHaveLength(count);
  });

  it('preserves the selected editor and draft through repeated same-principal SIGNED_IN', async () => {
    await hydrate(Component, item);
    await click(host.querySelector(name === 'matrix' ? 'button[aria-label="改名项目 A private project"]' : '[title="编辑"]'));
    const selector = name === 'matrix' ? 'textarea[aria-label="改名项目 A private project"]' : '[placeholder="里程碑名称"]';
    await fill(selector, 'unsaved edit'); const input = host.querySelector(selector), count = requests.length;
    event('SIGNED_IN', A); await tick(); const old = users.at(-1);
    event('SIGNED_IN', A); await tick();
    expect(host.querySelector(selector)).toBe(input); expect(input.value).toBe('unsaved edit');
    await verify(B, old); // A superseded mismatch cannot revoke the current generation.
    expect(host.querySelector(selector)).toBe(input); expect(input.value).toBe('unsaved edit');
    await verify(A);
    expect(host.querySelector(selector)).toBe(input); expect(input.value).toBe('unsaved edit');
    expect(requests).toHaveLength(count);
  });

  it.each(['mismatch', 'error', 'null', 'timeout'])('removes preserved SIGNED_IN form on verification %s', async kind => {
    await hydrate(Component, item);
    if (name === 'milestone') await click(button('新建'));
    const selector = name === 'matrix' ? '[placeholder="输入项目名称"]' : '[placeholder="里程碑名称"]';
    await fill(selector, 'unsaved'); const input = host.querySelector(selector), count = requests.length;
    event('SIGNED_IN', A); await tick(); const pending = users.at(-1);
    expect(host.querySelector(selector)).toBe(input); expect(input.value).toBe('unsaved');
    if (kind === 'timeout') await advance(15_000);
    else if (kind === 'error') await act(async () => pending.resolve({ error: new Error('private identity payload') }));
    else await verify(kind === 'null' ? null : B, pending);
    expect(host.querySelector('input')).toBeNull(); expect(host.textContent).not.toContain('A private');
    expect(host.querySelector(kind === 'null' ? '[role="status"]' : '[role="alert"]')).toBeTruthy();
    await verify(A, pending); expect(host.querySelector('input')).toBeNull();
    expect(requests).toHaveLength(count); expect(vi.getTimerCount()).toBe(0);
  });

  it.each([undefined, 'owner'])('revokes unknown SIGNED_IN principal %s before revalidation', async id => {
    await hydrate(Component, item); const count = requests.length;
    event('SIGNED_IN', id);
    expect(host.querySelector('input')).toBeNull(); expect(host.textContent).not.toContain('A private');
    expect(auth.getUser).toHaveBeenCalledOnce(); expect(requests).toHaveLength(count);
    await tick(); await verify(null); expect(host.textContent).toContain('请先登录');
    expect(requests).toHaveLength(count);
  });

  it('signed out never falls back to an owner or starts a business read', async () => {
    await hydrate(Component, item); const count = requests.length;
    event('SIGNED_OUT'); expect(host.textContent).toContain('请先登录'); expect(host.textContent).not.toContain('A private');
    await tick(); expect(requests).toHaveLength(count);
  });
});

async function add(name, title = 'New retained item') {
  if (name === 'matrix') {
    await fill('[placeholder="输入项目名称"]', title);
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  } else {
    await click(button('新建')); await fill('[placeholder="里程碑名称"]', title);
    await fill('input[type="date"]', '2026-12-31'); await click(button('保存'));
  }
}
const stored = (key, id = A) => JSON.parse(localStorage.getItem(`pa:app-state:v1:${id}:${key}`));
const advance = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

for (const [name, Component, key, legacy, item] of cases) describe(name + ' failure and operation boundaries', () => {
  it('fences clicks in the synchronous revocation/render gap', async () => {
    await hydrate(Component, item);
    const old = host.querySelector(name === 'matrix' ? '[aria-label^="归档 "]' : '[title="切换状态"]');
    const count = requests.length;
    act(() => { cb('SIGNED_IN', { user: { id: B } }); old.click(); });
    expect(requests).toHaveLength(count); expect(host.textContent).not.toContain('A private');
    await tick(); await verify(B);
    await settle(reads().at(-1), [{ ...item, title: 'B content', name: 'B content', note: '' }]);
    expect(stored(key, B)[0].status).toBe(item.status);
  });

  it('retains same-account local edits after failed GET but never PUTs from cached permission', async () => {
    const cacheKey = `pa:app-state:v1:${A}:${key}`;
    localStorage.setItem(cacheKey, JSON.stringify([item])); localStorage.setItem(cacheKey + ':cloudmerged', 'true');
    await render(<Component accountScoped />); await tick(); await verify(A);
    expect(host.textContent).not.toContain('A private');
    await settle(reads()[0], null, false);
    expect(host.textContent).toContain(item.name || item.title);
    await add(name); expect(host.textContent).toContain('New retained item');
    expect(stored(key)).toHaveLength(2); expect(writes()).toHaveLength(0);
    expect(host.textContent).toContain('云同步未完成'); expect(host.textContent).not.toMatch(/本机已保存|已保存到本地|自动重试|离线保存/);
    expect(localStorage.getItem(legacy)).toBeNull();
  });

  it('reports detected cache failure and cloud failure without false saved/durability claims or private logs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await hydrate(Component, item);
    localStorage.setItem.mockImplementation(() => { throw new Error('private storage payload'); });
    await add(name, 'private unsynced title'); await settle(writes().at(-1), null, false);
    expect(host.textContent).toContain('private unsynced title'); expect(host.textContent).toContain('本机缓存不可用');
    expect(host.textContent).toContain('云同步未完成'); expect(host.textContent).not.toMatch(/本机已保存|已保存到本地|自动重试|离线保存/);
    expect(JSON.stringify([...warn.mock.calls, ...error.mock.calls])).not.toMatch(/private|A owner/);
  });

  it('keeps controls fenced through the initial read, then enables best-effort edits at the 15s deadline', async () => {
    await render(<Component accountScoped />); await tick(); await verify(A);
    const control = name === 'matrix' ? host.querySelector('button[type="submit"]') : button('新建');
    expect(control.disabled).toBe(true);
    if (name === 'matrix') {
      await fill('[placeholder="输入项目名称"]', 'Premature');
      await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    } else await click(control);
    expect(writes()).toHaveLength(0); expect(stored(key)).toBeNull();
    await advance(14999); expect(control.disabled).toBe(true);
    await advance(1); expect(control.disabled).toBe(false);
    await add(name); expect(writes()).toHaveLength(0);
    const cache = localStorage.getItem(`pa:app-state:v1:${A}:${key}`);
    await settle(reads()[0], [item]);
    expect(localStorage.getItem(`pa:app-state:v1:${A}:${key}`)).toBe(cache);
    expect(host.textContent).not.toContain('A private'); expect(host.textContent).toContain('云同步未完成');
  });

  it('does not grant write permission or seed defaults on failed empty GET', async () => {
    await render(<Component accountScoped />); await tick(); await verify(A);
    await settle(reads()[0], null, false); expect(writes()).toHaveLength(0);
    expect(stored(key)).toBeNull();
    await add(name); expect(stored(key)).toHaveLength(1); expect(writes()).toHaveLength(0);
  });

  it('does not let an older successful PUT acknowledge a newer failed edit', async () => {
    await hydrate(Component, item); await add(name, 'First intent'); const first = writes().at(-1);
    await advance(1); await add(name, 'Second intent'); const second = writes().at(-1);
    await settle(second, null, false); await settle(first, null);
    expect(host.textContent).toContain('云同步未完成'); expect(host.textContent).toContain('Second intent');
  });

  it('preserves create/edit/status/filter operations after verified read', async () => {
    await hydrate(Component, item); await add(name); await settle(writes().at(-1), null);
    expect(stored(key).some(i => (i.title || i.name) === 'New retained item')).toBe(true);
    if (name === 'matrix') {
      await click(host.querySelector('button[aria-label="改名项目 New retained item"]'));
      await fill('textarea[aria-label="改名项目 New retained item"]', 'Renamed item');
      await act(async () => host.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
      await settle(writes().at(-1), null);
      await fill('[aria-label="Renamed item 重要性"]', '90'); await settle(writes().at(-1), null);
      await fill('[aria-label="Renamed item 紧急性"]', '90'); await settle(writes().at(-1), null);
      expect(stored(key).find(i => i.title === 'Renamed item').importanceManual).toBe(90);
      await click(button('立即处理')); expect(host.querySelector('[aria-label="归档 A private project"]')).toBeNull();
      await click(button('全部')); expect(host.querySelector('[aria-label="归档 A private project"]')).toBeTruthy();
      await click(host.querySelector('[aria-label="归档 Renamed item"]')); await settle(writes().at(-1), null);
      expect(stored(key).find(i => i.title === 'Renamed item').status).toBe('archived');
    } else {
      const cards = [...host.querySelectorAll('[title="编辑"]')]; await click(cards.at(-1));
      await fill('[placeholder="里程碑名称"]', 'Renamed item'); await click(button('保存')); await settle(writes().at(-1), null);
      expect(stored(key).some(i => i.name === 'Renamed item')).toBe(true);
      await click(host.querySelector('[title="切换状态"]')); await settle(writes().at(-1), null);
      expect(stored(key).some(i => i.status === 'active')).toBe(true);
      await click(button('✅ 已完成')); expect(host.querySelector('[title="删除"]')).toBeNull();
      await click(button('全部')); await click(host.querySelector('[title="删除"]')); await settle(writes().at(-1), null);
      expect(stored(key)).toHaveLength(1);
    }
    expect(host.textContent).toContain('云同步已完成');
  });

  it('handles StrictMode and unmount without resurrecting an inflight identity or read', async () => {
    await render(<StrictMode><Component accountScoped /></StrictMode>);
    expect(auth.onAuthStateChange).toHaveBeenCalledTimes(2); expect(unsub).toHaveBeenCalledOnce();
    await tick(); expect(users).toHaveLength(1); await verify(A);
    const oldReads = [...reads()];
    expect(oldReads).toHaveLength(2); // Newly mounted business children also replay effects in StrictMode.
    event('TOKEN_REFRESHED', A); await tick(); const oldUser = users.at(-1);
    await act(async () => root.unmount()); root = createRoot(host);
    expect(unsub).toHaveBeenCalledTimes(2);
    await verify(B, oldUser);
    expect(vi.getTimerCount()).toBe(0);
    for (const oldRead of oldReads) await settle(oldRead, [item]);
    expect(requests).toHaveLength(2); expect(stored(key)).toBeNull(); expect(host.textContent).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });
});

it.each(['missing-sdk', 'sdk-throw', 'subscribe-throw', 'subscribe-invalid', 'user-error', 'user-malformed', 'user-null'])('renders accessible identity state/retry for %s with zero business I/O', async kind => {
  if (kind === 'missing-sdk') sdk.get.mockReturnValue(null);
  if (kind === 'sdk-throw') sdk.get.mockImplementationOnce(() => { throw new Error('private SDK payload'); });
  if (kind === 'subscribe-throw') auth.onAuthStateChange.mockImplementationOnce(() => { throw new Error('private subscription payload'); });
  if (kind === 'subscribe-invalid') auth.onAuthStateChange.mockReturnValueOnce({});
  await render(<MilestoneView accountScoped />); await tick();
  if (kind.startsWith('user-')) await act(async () => users[0].resolve(kind === 'user-error' ? { error: new Error('private identity payload') } : { data: { user: kind === 'user-null' ? null : { id: 'owner' } } }));
  expect(requests).toHaveLength(0); expect(localStorage.getItem).not.toHaveBeenCalled();
  expect(host.querySelector('input')).toBeNull(); expect(button('重试身份验证')).toBeTruthy();
  expect(host.textContent).not.toContain('private');
  expect(host.querySelector(kind === 'user-null' ? '[role="status"]' : '[role="alert"]')).toBeTruthy();
  sdk.get.mockReturnValue({ auth }); await click(button('重试身份验证')); await tick(); await verify(A);
  expect(reads()).toHaveLength(1);
});

it('times out getUser at 15s, retries, and ignores the old rejection', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await render(<MilestoneView accountScoped />); await tick(); const old = users[0];
  await advance(14999); expect(button('重试身份验证')).toBeUndefined();
  await advance(1); expect(host.querySelector('[role="alert"]')).toBeTruthy(); expect(requests).toHaveLength(0);
  await click(button('重试身份验证')); await tick(); await verify(B);
  await settle(reads()[0], [{ ...cases[1][4], name: 'B content', note: '' }]);
  await act(async () => old.reject(new Error('private late payload')));
  expect(host.textContent).toContain('B content'); expect(error).not.toHaveBeenCalled();
});

it('will not render verified A after event expected B, even when getUser started later', async () => {
  await render(<ProjectPriorityMatrix accountScoped />); await tick(); const old = users[0];
  event('SIGNED_IN', B); await tick(); await verify(A); await verify(A, old);
  expect(host.querySelector('[role="alert"]')).toBeTruthy(); expect(requests).toHaveLength(0);
});

it('revokes unknown events before revalidating instead of treating the event as identity', async () => {
  await hydrate(MilestoneView, cases[1][4]); const count = reads().length;
  event('TOKEN_REFRESHED'); expect(host.textContent).not.toContain('A private'); expect(reads()).toHaveLength(count);
  await tick(); await verify(null); expect(host.textContent).toContain('请先登录'); expect(reads()).toHaveLength(count);
});

it('propagates explicit true with env OFF and shares one boundary/session with Landscape milestones', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED', 'off');
  await hydrate(ProjectPriorityMatrix, cases[0][4]); await click(button('Landscape'));
  expect(host.textContent).toContain('Static Gantt'); expect(auth.onAuthStateChange).toHaveBeenCalledOnce(); expect(auth.getUser).toHaveBeenCalledOnce();
  expect(reads()).toHaveLength(2); expect(reads()[1].url).toContain('key=milestones');
  await settle(reads()[1], [cases[1][4]]); await add('milestone');
  expect(writes().at(-1).opts.headers.get('X-PA-Expected-Principal')).toBe(A);
  event('SIGNED_IN', B); expect(host.textContent).not.toContain('A private'); expect(host.textContent).not.toContain('Landscape');
  await tick(); await verify(B); await settle(reads().at(-1), [{ ...cases[0][4], title: 'B content' }]);
  expect(host.textContent).toContain('要事矩阵'); expect(host.textContent).not.toContain('Static Gantt');
  vi.unstubAllEnvs();
});

it.each([undefined, false])('keeps rollout OFF legacy behavior when accountScoped=%s', async accountScoped => {
  vi.stubEnv('NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED', 'off');
  await render(<MilestoneView accountScoped={accountScoped} />);
  expect(sdk.get).not.toHaveBeenCalled(); expect(reads()).toHaveLength(1);
  expect(new Headers(reads()[0].opts.headers).has('X-PA-Expected-Principal')).toBe(false);
  expect(localStorage.getItem).toHaveBeenCalledWith('humaner_milestones');
  vi.unstubAllEnvs();
});

it('honors the opt-in environment default while explicit false still opts out', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED', 'on');
  await render(<MilestoneView />); expect(requests).toHaveLength(0); await tick(); await verify(A); expect(reads()).toHaveLength(1);
  await render(<MilestoneView accountScoped={false} />);
  expect(reads()).toHaveLength(2); expect(new Headers(reads()[1].opts.headers).has('X-PA-Expected-Principal')).toBe(false);
  vi.unstubAllEnvs();
});

it('retains matrix pointer drag/split and removes all global drag listeners and notice timers on account change', async () => {
  const listener = vi.spyOn(window, 'addEventListener'); const remove = vi.spyOn(window, 'removeEventListener');
  await hydrate(ProjectPriorityMatrix, cases[0][4]); await add('matrix'); await settle(writes().at(-1), null);
  const matrix = host.querySelector('[aria-label="项目重要性紧急性矩阵"]');
  matrix.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 300 });
  const chip = host.querySelector('[aria-label="移动项目 A private project"]');
  await act(async () => chip.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 })));
  await act(async () => window.dispatchEvent(new MouseEvent('pointermove', { clientX: 140, clientY: 80 })));
  await settle(writes().at(-1), null);
  expect(stored('project-priority-v2').find(i => i.id === 'proj-qinglvjian').importanceManual).toBeGreaterThan(50);
  const split = host.querySelector('[aria-label="调整表格和坐标系宽度"]');
  split.parentElement.getBoundingClientRect = () => ({ left: 0, width: 1000 });
  await act(async () => split.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 600 })));
  expect(split.parentElement.style.gridTemplateColumns).toBe('60fr 10px 40fr');
  const handlers = listener.mock.calls.filter(([type]) => ['pointermove', 'mousemove', 'pointerup', 'mouseup'].includes(type));
  expect(handlers).toHaveLength(8);
  const count = requests.length;
  act(() => { cb('SIGNED_OUT', null); for (const [type, fn] of handlers) if (type === 'pointermove') fn({ clientX: 250, clientY: 10 }); });
  expect(requests).toHaveLength(count); expect(host.textContent).toContain('请先登录');
  for (const [type, fn] of handlers) expect(remove).toHaveBeenCalledWith(type, fn);
  expect(vi.getTimerCount()).toBe(0);
});


it('revokes before business child layout cleanup can dispatch on unmount', async () => {
  const cleanupCurrent = [];
  function Probe() {
    const capability = useAppStateAccount();
    useLayoutEffect(() => () => { cleanupCurrent.push(capability.isCurrent()); }, [capability]);
    return <MilestoneView />;
  }
  await render(<AppStateAccountBoundary><Probe /></AppStateAccountBoundary>);
  await tick(); await verify(A);
  await act(async () => root.unmount()); root = createRoot(host);
  expect(cleanupCurrent).toEqual([false]);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([null, []])('seeds matrix defaults only after a usable empty scoped GET %j', async value => {
  await render(<ProjectPriorityMatrix accountScoped />); await tick(); await verify(A);
  expect(writes()).toHaveLength(0); await settle(reads()[0], value);
  expect(host.querySelectorAll('[aria-label^="归档 "]').length).toBeGreaterThan(0);
  expect(writes()).toHaveLength(1); expect(JSON.parse(writes()[0].opts.body).value.length).toBeGreaterThan(0);
  await settle(writes()[0], null); expect(host.textContent).toContain('云同步已完成');
});

for (const [name, Component, key, , item] of cases) it(name + ' bounds scoped PUT and ignores its late rejection', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await hydrate(Component, item); await add(name); const old = writes().at(-1);
  await advance(14999); expect(host.textContent).toContain('云同步中');
  await advance(1); expect(host.textContent).toContain('云同步未完成');
  expect(old.opts.signal.aborted).toBe(true); const cached = stored(key);
  await act(async () => old.reject(new Error('private late HTTP payload')));
  expect(stored(key)).toEqual(cached); expect(host.textContent).toContain('云同步未完成');
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private');
});

for (const [name, Component, key, legacy, item] of cases) it(`${name} upgrade shows initial union and current edited candidate, copy failure preserves data and account revokes copy`, async () => {
  const local = { ...item, id:'local-only', name:'Local candidate', title:'Local candidate' };
  localStorage.setItem(`pa:app-state:v1:${A}:${key}`, JSON.stringify([local]));
  localStorage.setItem.mockImplementation(() => { throw Error('quota'); });
  await render(<Component accountScoped />); await tick(); await verify(A); await settle(reads().at(-1), [item]);
  const rejection = writes().at(-1);
  await act(async () => rejection.resolve({ ok:false, status:409,
    headers:new Headers({'X-PA-Principal':A}), json:async()=>({error:'upgrade_required',required_protocol:'cas-v2'}) }));
  expect(writes()).toHaveLength(1);
  expect(host.textContent).toContain('云端保存被拒绝'); expect(host.textContent).toContain('Local candidate');
  expect(host.textContent).toContain('新版保存功能');
  expect(host.textContent).not.toContain('cas-v2');
  expect(host.textContent).not.toContain('云同步已完成');
  const clipboard = vi.fn().mockRejectedValue(Error('clipboard denied'));
  Object.defineProperty(navigator, 'clipboard', { configurable:true, value:{writeText:clipboard} });
  await click(button('复制此候选')); expect(host.textContent).toContain('复制失败');
  expect(JSON.parse(clipboard.mock.calls[0][0])).toEqual(expect.arrayContaining([item, local]));
  if (name === 'matrix') { await fill('[placeholder="输入项目名称"]', 'new edit'); await click(button('添加')); }
  else { await click(host.querySelector('[title="切换状态"]')); }
  clipboard.mockResolvedValue(undefined); await click(button('复制此候选'));
  const copied = JSON.parse(clipboard.mock.calls.at(-1)[0]);
  if (name === 'matrix') expect(copied.some(x=>x.title==='new edit')).toBe(true);
  else expect(copied.some(x=>x.status !== item.status)).toBe(true);
  expect(writes()).toHaveLength(1);
  // A still-editing form survives the rejection guidance and remains usable.
  if (name === 'milestone') await click(button('新建'));
  const selector = name === 'matrix' ? '[placeholder="输入项目名称"]' : '[placeholder="里程碑名称"]';
  await fill(selector, 'unfinished'); expect(host.querySelector(selector).value).toBe('unfinished');
  if (name === 'matrix') {
    await click(button('Landscape'));
    expect(host.textContent).toContain('Local candidate');
    await click([...host.querySelectorAll('button')].find(n => n.textContent.includes('返回')));
  }
  const retainedCopy = button('复制此候选');
  const lateCopy = deferred(); clipboard.mockReturnValue(lateCopy.promise);
  await click(retainedCopy);
  const count = clipboard.mock.calls.length, oldDOM = host.querySelector('[data-app-state-private]');
  act(() => {
    cb('SIGNED_IN', { user: { id: B } });
    // Before React commits, the old subtree is hidden/inert and even a retained
    // programmatic click must have no clipboard authority.
    expect(oldDOM.hidden).toBe(true); expect(oldDOM.inert).toBe(true);
    retainedCopy.click();
  });
  await tick(); await verify(B);
  await settle(reads().at(-1), [{ ...item, title:'B content', name:'B content', note:'' }]);
  await act(async () => lateCopy.resolve());
  expect(oldDOM.isConnected).toBe(false);
  expect(host.textContent).toContain('B content');
  expect(host.textContent).not.toContain('已复制此候选');
  expect(clipboard).toHaveBeenCalledTimes(count); expect(host.textContent).not.toContain('Local candidate');
});

for (const [name, Component, key, legacy, item] of cases) it(`${name} keeps unfinished input through a late exact rejection`, async()=>{
  await hydrate(Component,item);
  if(name==='matrix') {await fill('[placeholder="输入项目名称"]','submitted edit');await click(button('添加'));}
  else await click(host.querySelector('[title="切换状态"]'));
  const pending=writes().at(-1);
  if(name==='milestone')await click(button('新建'));
  const selector=name==='matrix'?'[placeholder="输入项目名称"]':'[placeholder="里程碑名称"]';
  await fill(selector,'unfinished during request');const input=host.querySelector(selector);
  await act(async()=>pending.resolve({ok:false,status:409,headers:new Headers({'X-PA-Principal':A}),json:async()=>({error:'upgrade_required',required_protocol:'cas-v2'})}));
  expect(host.querySelector(selector)).toBe(input);expect(input.value).toBe('unfinished during request');
  expect(host.textContent).toContain('云端保存被拒绝');
});
