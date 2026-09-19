// @vitest-environment jsdom
// Real public panels + real outbox/transactions; only auth and HTTP are synthetic.
import React, { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MilestoneView from '../components/MilestoneView.jsx';
import ProjectPriorityMatrix from '../components/ProjectPriorityMatrix.jsx';
import AppStateAccountBoundary, { useAppStateAccount } from '../components/AppStateAccountBoundary.jsx';
const sdk = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../lib/supabase/client.js', () => ({ getBrowserSupabase: sdk.get }));
// Existing lib.js contains JSX under .js; Vitest has no JSX loader for it.
// Browser harness bundles this real module with esbuild's JSX loader.
vi.mock('../components/lib', () => ({
  DD: { parse: value => new Date(value), diff: (a,b) => (b-a)/86400000 },
  I: new Proxy({}, { get: () => () => null }), S: {}, toLocalDateString: v => v || null,
  ld: async (_key, fallback) => fallback, sv: async () => {},
}));
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const cases = [['matrix', ProjectPriorityMatrix, 'project-priority-v2'], ['milestone', MilestoneView, 'milestones']];
let root, host, auth, callback, user, cloud, requests, offline, capability, unsubscribe, oldDeps;
function Probe() { capability = useAppStateAccount(); return null; }
const settle = async (predicate, label = 'condition') => {
  for (let i = 0; i < 100; i++) { await act(async () => { await new Promise(r => setTimeout(r, 5)); }); if (predicate()) return; }
  throw new Error('Timed out: ' + label);
};
const render = async node => { await act(async () => root.render(node)); };
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text);
const click = async node => { expect(node).toBeTruthy(); await act(async () => node.click()); };
async function fill(selector, value) {
  await act(async () => {
    const node = host.querySelector(selector); expect(node).toBeTruthy();
    Object.getOwnPropertyDescriptor(node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const item = (kind, name = '原有项目') => kind === 'matrix' ? { id:'proj-qinglvjian', title:name, status:'active', importanceManual:50, urgencyManual:35, stakeholders:[] }
  : { id:'first', name, date:'2026-12-31', status:'upcoming', note:'完整备注' };
async function mount(Component, key, values = []) {
  cloud.set(key, { key, value: values, state_revision: crypto.randomUUID(), updated_at:'2026-09-18T00:00:00Z' });
  await render(<AppStateAccountBoundary durable><Probe /><Component durable={false} accountScoped={false} /></AppStateAccountBoundary>);
  await settle(() => capability?.getController(key)?.getSnapshot().ready, 'durable hydration');
}
async function add(kind, name) {
  if (kind === 'matrix') { await fill('[placeholder="输入项目名称"]', name); await click(button('添加')); }
  else { await click(button('新建')); await fill('[placeholder="里程碑名称"]', name); await fill('input[type="date"]', '2027-02-03'); await fill('[placeholder="可选备注"]', '保留所有字段'); await click(button('保存')); }
}
const readRows = async key => { const db = new Dexie(`osborn_pa_app_state_outbox_v1:${A}`); db.version(1).stores({ operations:'++sequence, &operationId, key', metadata:'&key' }); try { return await db.operations.where('key').equals(key).toArray(); } finally { db.close(); } };
beforeEach(() => {
  oldDeps = { ...Dexie.dependencies }; Dexie.dependencies.indexedDB = indexedDB; Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  vi.stubGlobal('indexedDB', indexedDB); vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('BroadcastChannel', undefined);
  user = A; cloud = new Map(); requests = []; offline = false; capability = null; unsubscribe = vi.fn();
  auth = { getUser: vi.fn(async () => ({ data: { user: user ? { id:user } : null } })),
    onAuthStateChange: vi.fn(cb => { callback = cb; return { data: { subscription: { unsubscribe } } }; }) };
  sdk.get.mockReturnValue({ auth });
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (!url.startsWith('/api/app-state')) return { ok:true, json:async () => ({}) };
    const key = new URL(url, 'http://local').searchParams.get('key'); requests.push({ key, ...options });
    const head = { 'X-PA-Principal':user, 'X-PA-State-Protocol':'cas-v2' };
    let data = cloud.get(key) || { key, value:null, state_revision:null, updated_at:null }, status = 200;
    if (offline) throw new TypeError('synthetic network failure');
    if (options.method === 'PUT') {
      if (options.headers['If-Match'] !== `"${data.state_revision}"`) { status = 412; data = { error:'state_conflict', operation_id:options.headers['X-PA-Operation-ID'], replayed:false }; }
      else {
        data = { ...data, value:JSON.parse(options.body).value, state_revision:crypto.randomUUID() }; cloud.set(key, data);
        data = { ...data, operation_id:options.headers['X-PA-Operation-ID'], replayed:false }; head['X-PA-Operation-ID'] = data.operation_id;
      }
    }
    if (data.state_revision) head.ETag = `"${data.state_revision}"`;
    return { ok:status === 200, status, headers:new Headers(head), json:async () => data };
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); await new Promise(r => setTimeout(r, 5));
  await Dexie.delete(`osborn_pa_app_state_outbox_v1:${A}`); await Dexie.delete(`osborn_pa_app_state_outbox_v1:${B}`);
  Object.assign(Dexie.dependencies, oldDeps); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
});
for (const [kind, Component, key] of cases) {
  it(`${kind}: context mode wins over false props; empty load has no PUT or default seeds`, async () => {
    await mount(Component, key); expect(capability.durable).toBe(true); expect(auth.onAuthStateChange).toHaveBeenCalledOnce();
    expect(requests.filter(r => r.method === 'PUT')).toEqual([]); expect(await readRows(key)).toEqual([]);
    expect(host.textContent).toContain('已读取当前云端');
  });
  it(`${kind}: local failure preserves input and retry uses the original immutable request`, async () => {
    await mount(Component, key); const original = capability.outbox.enqueue;
    let captured;
    capability.outbox.enqueue = async input => { captured = structuredClone(input); throw Object.assign(new Error('private storage diagnostic'), { code:'STORAGE_FAILED' }); };
    await add(kind, '保留输入'); await settle(() => host.textContent.includes('本机保存失败'));
    expect(host.querySelector(kind === 'matrix' ? '[placeholder="输入项目名称"]' : '[placeholder="里程碑名称"]').value).toBe('保留输入');
    if (kind === 'milestone') { expect(host.querySelector('input[type="date"]').value).toBe('2027-02-03'); expect(host.querySelector('[placeholder="可选备注"]').value).toBe('保留所有字段'); }
    expect(host.textContent).not.toContain('private storage diagnostic'); expect(await readRows(key)).toEqual([]);
    capability.outbox.enqueue = original; offline = true;
    const retry = kind === 'milestone'
      ? [...host.querySelector('[role="dialog"]').querySelectorAll('button')].find(b => b.textContent === '重试本机保存（原提交）')
      : button('重试本机保存');
    if (kind === 'milestone') {
      expect([...host.querySelector('[role="dialog"]').querySelectorAll('input, select')].every(field => field.disabled)).toBe(true);
    }
    await click(retry);
    await settle(() => capability.getController(key).getSnapshot().lastCommittedOperationId === captured.operationId);
    expect((await readRows(key))[0].operationId).toBe(captured.operationId);
    if (kind === 'milestone') {
      await settle(() => !host.querySelector('[role="dialog"]'), 'local transaction finishes and modal closes');
      expect(host.querySelector('[role="dialog"]')).toBeNull();
    }
    else expect(host.querySelector('[placeholder="输入项目名称"]').value).toBe('');
  });
  it(`${kind}: same-user events preserve form, hidden page revokes synchronously and old clicks cannot submit`, async () => {
    await mount(Component, key, [item(kind)]);
    if (kind === 'milestone') await click(button('新建'));
    const selector = kind === 'matrix' ? '[placeholder="输入项目名称"]' : '[placeholder="里程碑名称"]';
    await fill(selector, '尚未提交'); const input = host.querySelector(selector), old = capability;
    await act(async () => callback('SIGNED_IN', { user:{ id:A } }));
    await settle(() => auth.getUser.mock.calls.length >= 3); expect(host.querySelector(selector)).toBe(input); expect(input.value).toBe('尚未提交');
    const privateDOM = host.querySelector('[data-app-state-private]'), submit = button(kind === 'matrix' ? '添加' : '保存');
    act(() => { window.dispatchEvent(new Event('pagehide')); expect(privateDOM.hidden).toBe(true); expect(old.isCurrent()).toBe(false); submit.click(); });
    expect(host.querySelector('input')).toBeNull(); expect(await readRows(key)).toEqual([]);
    await act(async () => window.dispatchEvent(new Event('pageshow'))); await settle(() => capability !== old && capability?.isCurrent() && capability.getController(key).getSnapshot().ready);
    expect(host.querySelector(selector)?.value ?? '').toBe('尚未提交');
    expect(old.isCurrent()).toBe(false);
    expect(await readRows(key)).toEqual([]);
    expect(requests.filter(request => request.method === 'PUT')).toEqual([]);
  });
}
it('milestone delete last commits [] and reload remains empty', async () => {
  await mount(MilestoneView, 'milestones', [item('milestone')]); await click(host.querySelector('[title="删除"]'));
  await settle(() => cloud.get('milestones').value.length === 0);
  expect((await readRows('milestones')).at(-1).value).toEqual([]);
  await render(null); await mount(MilestoneView, 'milestones', []); expect(host.textContent).toContain('还没有里程碑');
});
it('matrix retains an inline draft over peer projection updates and final drag makes one intent', async () => {
  await mount(ProjectPriorityMatrix, 'project-priority-v2', [item('matrix')]);
  await click(host.querySelector('[aria-label="改名项目 原有项目"]'));
  await fill('textarea', '草稿改名');
  cloud.set('project-priority-v2', { ...cloud.get('project-priority-v2'), value:[item('matrix', '另一端更新')], state_revision:crypto.randomUUID() });
  await act(async () => capability.getController('project-priority-v2').refresh());
  expect(host.querySelector('textarea').value).toBe('草稿改名'); expect(host.textContent).toContain('列表有更新');
  await act(async () => host.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true })));
  const chip = host.querySelector('[aria-label="移动项目 另一端更新"]');
  const matrix = host.querySelector('[aria-label="项目重要性紧急性矩阵"]');
  matrix.getBoundingClientRect = () => ({ left:0, top:0, width:600, height:600 });
  await act(async () => chip.dispatchEvent(new MouseEvent('pointerdown', { bubbles:true, clientX:200, clientY:200 })));
  for (let n = 0; n < 4; n++) await act(async () => window.dispatchEvent(new MouseEvent('pointermove', { clientX:300+n*10, clientY:250 })));
  expect(await readRows('project-priority-v2')).toEqual([]);
  await act(async () => window.dispatchEvent(new MouseEvent('pointerup')));
  await settle(() => capability.getController('project-priority-v2').getSnapshot().operations.length === 1);
  expect(await readRows('project-priority-v2')).toHaveLength(1);
});
it('exact default flag on activates durable even with account flag off; explicit false preserves legacy', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_STATE_DURABLE','on'); vi.stubEnv('NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED','off');
  await render(<MilestoneView />); await settle(() => host.textContent.includes('已读取当前云端'));
  expect(auth.onAuthStateChange).toHaveBeenCalledOnce();
  await render(null); auth.onAuthStateChange.mockClear(); await render(<MilestoneView durable={false} />);
  await settle(() => !button('新建').disabled); expect(auth.onAuthStateChange).not.toHaveBeenCalled(); expect(button('处理历史')).toBeUndefined();
});
it('StrictMode creates fresh lifecycle after cleanup and leaves only one active subscription', async () => {
  await render(<StrictMode><MilestoneView durable /></StrictMode>); await settle(() => host.textContent.includes('已读取当前云端'));
  expect(auth.onAuthStateChange).toHaveBeenCalledTimes(2); expect(unsubscribe).toHaveBeenCalledTimes(1);
});
it('matrix rapid numeric typing stays in the editor and commits the complete value once', async () => {
  await mount(ProjectPriorityMatrix,'project-priority-v2',[item('matrix')]);
  const input=host.querySelector('[aria-label="原有项目 重要性"]');
  await act(async()=>input.focus());
  await fill('[aria-label="原有项目 重要性"]','7');
  await fill('[aria-label="原有项目 重要性"]','75');
  expect(await readRows('project-priority-v2')).toEqual([]);
  expect(input.value).toBe('75');
  await act(async()=>input.blur());
  await settle(()=>capability.getController('project-priority-v2').getSnapshot().operations.length===1);
  expect((await readRows('project-priority-v2'))[0].value[0].importanceManual).toBe(75);
});
for (const [kind, Component, key] of cases) {
  it.each([B, null])(`${kind}: silent getUser identity %s fences private DOM and retained handlers`, async nextUser => {
    await mount(Component, key, [item(kind)]);
    if (kind === 'milestone') await click(button('新建'));
    await fill(kind === 'matrix' ? '[placeholder="输入项目名称"]' : '[placeholder="里程碑名称"]', '不能提交给旧身份');
    const old = capability, controller = old.getController(key), observed = controller.getSnapshot();
    const privateDOM = host.querySelector('[data-app-state-private]');
    const staleClick = button(kind === 'matrix' ? '添加' : '保存');
    const close = vi.spyOn(old.outbox, 'close');
    // No SDK callback. Check the DOM fence in the same async turn, before React
    // is allowed to finish removal; then exercise the retained DOM handler.
    await act(async () => {
      user = nextUser;
      await controller.refresh();
      expect(privateDOM.hidden).toBe(true); expect(privateDOM.inert).toBe(true);
      expect(old.isCurrent()).toBe(false); expect(close).toHaveBeenCalledOnce();
      staleClick.click();
      expect(await controller.submit([item(kind, 'stale')], observed)).toBe(false);
    });
    expect(host.querySelector('[data-app-state-private]')).toBeNull();
    expect(await readRows(key)).toEqual([]);
    expect(host.textContent).not.toContain('不能提交给旧身份');
  });
  it(`${kind}: transient real getUser failure pauses cloud and permits an already verified local save`, async () => {
    await mount(Component, key);
    auth.getUser.mockRejectedValue(new Error('synthetic private outage'));
    await act(async () => capability.getController(key).refresh());
    expect(host.textContent).toContain('身份暂时无法验证'); expect(capability.isCurrent()).toBe(true);
    await add(kind, '离线本机候选');
    await settle(() => capability.getController(key).getSnapshot().operations.length === 1);
    expect((await readRows(key))[0].value.some(item => (item.title || item.name) === '离线本机候选')).toBe(true);
    expect(host.textContent).not.toContain('synthetic private outage');
  });
}
it('a retained matrix pointerup after silent identity revocation cannot enqueue', async () => {
  const key = 'project-priority-v2'; await mount(ProjectPriorityMatrix, key, [item('matrix')]);
  host.querySelector('[aria-label="项目重要性紧急性矩阵"]').getBoundingClientRect = () => ({ left:0, top:0, width:600, height:600 });
  const chip = host.querySelector('[aria-label="移动项目 原有项目"]'), old = capability;
  await act(async () => chip.dispatchEvent(new MouseEvent('pointerdown', { bubbles:true, clientX:200, clientY:200 })));
  await act(async () => window.dispatchEvent(new MouseEvent('pointermove', { clientX:350, clientY:250 })));
  await act(async () => {
    user = B; await old.getController(key).refresh();
    window.dispatchEvent(new MouseEvent('pointerup'));
  });
  expect(await readRows(key)).toEqual([]); expect(old.isCurrent()).toBe(false);
});
it.each(cases)('%s: only exact on enables the default flag; an existing account-only context remains authoritative', async (_kind, Component) => {
  vi.stubEnv('NEXT_PUBLIC_APP_STATE_DURABLE', 'true'); vi.stubEnv('NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED', 'off');
  await render(<Component />); expect(auth.onAuthStateChange).not.toHaveBeenCalled(); expect(button('处理历史')).toBeUndefined();
  await render(null);
  await render(<AppStateAccountBoundary durable={false}><Probe /><Component durable /></AppStateAccountBoundary>);
  await settle(() => capability?.isCurrent()); expect(capability.durable).toBe(false);
  expect(button('处理历史')).toBeUndefined(); expect(auth.onAuthStateChange).toHaveBeenCalledOnce();
});
it('milestone dialog Escape returns focus to its opener and failed-save keyboard retry stays inside', async () => {
  await mount(MilestoneView, 'milestones');
  const opener = button('新建'); await click(opener);
  expect(document.activeElement).toBe(host.querySelector('[placeholder="里程碑名称"]'));
  await act(async () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true })));
  expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(opener);
  capability.outbox.enqueue = async () => { throw Object.assign(new Error('STORAGE_FAILED'), { code:'STORAGE_FAILED' }); };
  await add('milestone', 'keyboard recovery'); await settle(() => !!host.querySelector('[data-local-retry]:not(:disabled)'));
  const retry = host.querySelector('[data-local-retry]'); expect(document.activeElement).toBe(retry);
  await act(async () => retry.dispatchEvent(new KeyboardEvent('keydown', { key:'Tab', bubbles:true })));
  expect(document.activeElement.textContent).toBe('取消');
});
it('matrix default durable on implies account verification with the old flag off', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_STATE_DURABLE', 'on'); vi.stubEnv('NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED', 'off');
  await render(<ProjectPriorityMatrix />); await settle(() => host.textContent.includes('已读取当前云端'));
  expect(auth.onAuthStateChange).toHaveBeenCalledOnce(); expect(button('处理历史')).toBeTruthy();
  expect(requests.filter(r => r.method === 'PUT')).toEqual([]);
});
it('inline matrix rename fences typing while its local transaction is pending', async () => {
  await mount(ProjectPriorityMatrix, 'project-priority-v2', [item('matrix')]);
  const original = capability.outbox.enqueue; let release;
  capability.outbox.enqueue = async input => { await new Promise(resolve => { release = resolve; }); return original(input); };
  await click(host.querySelector('[aria-label="改名项目 原有项目"]'));
  await fill('textarea', '完整新名称');
  await act(async () => host.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true })));
  expect(host.querySelector('textarea').disabled).toBe(true); expect(await readRows('project-priority-v2')).toEqual([]);
  await act(async () => release()); await settle(() => !host.querySelector('textarea'));
  expect((await readRows('project-priority-v2'))[0].value[0].title).toBe('完整新名称');
});

for (const [kind, Component, key] of cases) it(`${kind}: exact upgrade block selects and copies one durable candidate in status and history`, async () => {
  await mount(Component, key, [item(kind)]);
  const real = fetch;
  vi.stubGlobal('fetch', vi.fn(async (url, options) => options.method === 'PUT'
    ? { status:409, headers:new Headers({'X-PA-Principal':user}), json:async()=>({error:'upgrade_required',required_protocol:'cas-v2'}) }
    : real(url, options)));
  await add(kind, 'blocked candidate');
  await settle(()=>capability.getController(key).getSnapshot().status==='blocked');
  expect(host.textContent).toContain('云端保存被拒绝');
  const radios = host.querySelectorAll('input[type=radio]'); expect(radios.length).toBe(1); await click(radios[0]);
  const clipboard = vi.fn().mockRejectedValue(Error('denied'));
  Object.defineProperty(navigator, 'clipboard', { configurable:true, value:{writeText:clipboard} });
  await click(button('复制此候选')); expect(host.textContent).toContain('复制失败');
  expect(JSON.parse(clipboard.mock.calls[0][0])).toEqual((await readRows(key))[0].value);
  await click(button('处理历史')); expect(host.querySelector('dialog').textContent).toContain('需要兼容版本');
  await click(host.querySelector('dialog input[type=radio]'));
  clipboard.mockResolvedValue(undefined); await click([...host.querySelectorAll('dialog button')].find(b=>b.textContent==='复制此候选'));
  expect(JSON.parse(clipboard.mock.calls.at(-1)[0])).toEqual((await readRows(key))[0].value);
  const old = capability.getController(key); user=B;
  await act(async()=>callback('SIGNED_IN',{user:{id:B}}));
  expect(old.isCurrent()).toBe(false); expect(host.textContent).not.toContain('blocked candidate');
  await settle(()=>capability?.principal === B && capability.getController(key)?.getSnapshot().ready);
});
