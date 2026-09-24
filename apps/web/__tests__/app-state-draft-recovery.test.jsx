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
  DD: { short: value => String(value), parse: value => new Date(value), diff: (a,b) => (b-a)/86400000 },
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: text => ({ width: text.length * 8 }) });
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
async function suspendResume() {
  const old = capability;
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(old.isCurrent()).toBe(false);
  await act(async () => window.dispatchEvent(new Event('pageshow')));
  await settle(() => capability !== old && capability?.isCurrent());
  await settle(() => [...host.querySelectorAll('[role="status"]')].some(node => /云端|本机保存失败/.test(node.textContent)));
  return old;
}
const enter = async node => act(async () => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
const escape = async node => act(async () => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
it('project add retains full original list/base; cancellation leaves unrelated drafts; old callback is fenced', async () => {
  await mount(ProjectPriorityMatrix, 'project-priority-v2', [item('matrix')]);
  await fill('[placeholder="输入项目名称"]', 'new title');
  const original = capability.drafts.get('project/add').observed;
  const old = await suspendResume();
  await settle(() => capability.getController('project-priority-v2').getSnapshot().ready);
  old.drafts.clear('project/add');
  expect(host.querySelector('[placeholder="输入项目名称"]').value).toBe('new title');
  cloud.set('project-priority-v2', { key: 'project-priority-v2', value: [], state_revision: crypto.randomUUID(), updated_at:'2026-09-18T00:00:00Z' });
  await act(async () => capability.getController('project-priority-v2').refresh());
  await click(button('添加'));
  await settle(() => capability.getController('project-priority-v2').getSnapshot().operations.length > 0);
  const operation = (await readRows('project-priority-v2'))[0];
  expect(operation.value.map(row => row.title)).toEqual(['new title', '原有项目']);
  expect(operation.expectedRevision).toBe(original.cloud.state_revision);
});
it.each(['table', 'canvas'])('%s rename resumes removed target and submits original observed list', async surface => {
  await mount(ProjectPriorityMatrix, 'project-priority-v2', [item('matrix')]);
  const buttons = host.querySelectorAll('[aria-label="改名项目 原有项目"]');
  await click(buttons[surface === 'table' ? 0 : 1]);
  const editor = host.querySelector('textarea');
  expect(document.activeElement).toBe(editor);
  expect([editor.selectionStart, editor.selectionEnd]).toEqual([0, editor.value.length]);
  await fill('textarea', 'retained rename');
  const observed = capability.drafts.get(`project/edit/${surface}/proj-qinglvjian/title`).observed;
  await click(button('立即处理'));
  expect(host.querySelector('textarea').value).toBe('retained rename');
  expect(await readRows('project-priority-v2')).toEqual([]);
  cloud.set('project-priority-v2', { key:'project-priority-v2', value:[], state_revision:crypto.randomUUID(), updated_at:'2026-09-18T00:00:00Z' });
  await suspendResume();
  await settle(() => capability.getController('project-priority-v2').getSnapshot().ready);
  expect(host.querySelector('textarea').value).toBe('retained rename');
  await enter(host.querySelector('textarea'));
  await settle(() => capability.getController('project-priority-v2').getSnapshot().operations.length > 0);
  const rows = await readRows('project-priority-v2');
  expect(rows[0].value[0].title).toBe('retained rename');
  expect(rows[0].expectedRevision).toBe(observed.cloud.state_revision);
  expect(rows[0].observedGeneration).toBe(observed.generation);
});
it('all numeric/date fields resume separately and Escape clears only intended draft', async () => {
  await mount(ProjectPriorityMatrix, 'project-priority-v2', [item('matrix')]);
  for (const [label, value] of [['重要性','83'], ['紧急性','71'], ['下次复盘','2027-01-23']]) await fill(`[aria-label="原有项目 ${label}"]`, value);
  await suspendResume(); await settle(() => capability.getController('project-priority-v2').getSnapshot().ready);
  expect(host.querySelector('[aria-label="原有项目 重要性"]').value).toBe('83');
  expect(host.querySelector('[aria-label="原有项目 紧急性"]').value).toBe('71');
  expect(host.querySelector('[aria-label="原有项目 下次复盘"]').value).toBe('2027-01-23');
  await escape(host.querySelector('[aria-label="原有项目 重要性"]'));
  await suspendResume(); await settle(() => capability.getController('project-priority-v2').getSnapshot().ready);
  expect(host.querySelector('[aria-label="原有项目 重要性"]').value).toBe('50');
  expect(host.querySelector('[aria-label="原有项目 紧急性"]').value).toBe('71');
  expect(await readRows('project-priority-v2')).toEqual([]);
});
it.each(['new', 'edit', 'landscape'])('%s milestone restores all fields and original list, explicit cancel clears', async kind => {
  const panel = kind === 'landscape' ? ProjectPriorityMatrix : MilestoneView;
  const key = kind === 'landscape' ? 'project-priority-v2' : 'milestones';
  cloud.set('milestones', { key: 'milestones', value:[item('milestone')], state_revision:crypto.randomUUID(), updated_at:'2026-09-18T00:00:00Z' });
  await mount(panel, key, [item(kind === 'landscape' ? 'matrix' : 'milestone')]);
  if (kind === 'landscape') { await click(button('Landscape')); await settle(() => capability.getController('milestones').getSnapshot().ready); }
  if (kind === 'edit') await click(host.querySelector('[title="编辑"]')); else await click(button('新建'));
  await fill('[aria-label="名称"]', 'unsaved milestone'); await fill('[aria-label="目标日期"]', '2028-02-03'); await fill('[aria-label="备注"]', 'private note');
  await act(async () => { const select = host.querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'active'); select.dispatchEvent(new Event('change', { bubbles:true })); });
  await suspendResume(); await settle(() => host.querySelector('[role="dialog"]'));
  expect(host.querySelector('[aria-label="名称"]').value).toBe('unsaved milestone');
  expect(host.querySelector('[aria-label="目标日期"]').value).toBe('2028-02-03');
  expect(host.querySelector('[aria-label="备注"]').value).toBe('private note'); expect(host.querySelector('select').value).toBe('active');
  if (kind === 'landscape') expect(host.textContent).toContain('青绿间 Landscape');
  expect(await readRows('milestones')).toEqual([]);
  await click(button('取消')); await suspendResume();
  await settle(() => capability.getController(key).getSnapshot().ready);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});
it.each(cases)('%s failed save resumes original ID/value/base and clears only after retry', async (kind, Component, key) => {
  await mount(Component, key);
  let input;
  capability.outbox.enqueue = async data => { input = structuredClone(data); throw Object.assign(new Error('failed'), { code:'STORAGE_FAILED' }); };
  await add(kind, 'original request'); await settle(() => capability.getController(key).getSnapshot().status === 'storage-failed');
  await suspendResume(); await settle(() => capability.getController(key).getSnapshot().ready);
  expect(capability.getController(key).getSnapshot().recovery).toEqual(input);
  offline = true;
  await click(button(kind === 'matrix' ? '重试本机保存' : '重试本机保存（原提交）'));
  await settle(() => capability.getController(key).getSnapshot().lastCommittedOperationId === input.operationId);
  const rows = await readRows(key); expect(rows).toHaveLength(1); expect(rows[0].operationId).toBe(input.operationId); expect(rows[0].value).toEqual(input.value);
});
it('transaction committed before suspended completion is reconciled, without a second operation', async () => {
  await mount(MilestoneView, 'milestones');
  const old = capability, enqueue = old.outbox.enqueue;
  let release, committed;
  const gate = new Promise(resolve => { release = resolve; });
  old.outbox.enqueue = async input => { const row = await enqueue(input); committed = row; await gate; return row; };
  await add('milestone', 'committed once');
  await settle(() => committed);
  await suspendResume(); await settle(() => capability.getController('milestones').getSnapshot().ready);
  expect(capability.getController('milestones').getSnapshot().recovery).toBeNull();
  expect(capability.getController('milestones').getSnapshot().lastCommittedOperationId).toBe(committed.operationId);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => release());
  expect(await old.getController('milestones')).toBeNull();
  expect(await readRows('milestones')).toHaveLength(1);
});
it('StrictMode disposal erases previous boundary drafts; remount starts clean', async () => {
  await render(<StrictMode><AppStateAccountBoundary durable><Probe/><MilestoneView/></AppStateAccountBoundary></StrictMode>);
  await settle(() => capability?.getController('milestones')?.getSnapshot().ready);
  await click(button('新建')); await fill('[aria-label="名称"]', 'discard on disposal');
  const old = capability;
  await render(null); expect(old.isCurrent()).toBe(false);
  await mount(MilestoneView, 'milestones');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(old.drafts.entries()).toEqual([]);
});
it('blur immediately before pagehide and canceled delayed blur never autosave', async () => {
  await mount(ProjectPriorityMatrix, 'project-priority-v2', [item('matrix')]);
  let input = host.querySelector('[aria-label="原有项目 重要性"]');
  await act(async () => input.focus()); await fill('[aria-label="原有项目 重要性"]', '84');
  act(() => { input.blur(); window.dispatchEvent(new Event('pagehide')); });
  await act(async () => window.dispatchEvent(new Event('pageshow')));
  await settle(() => capability.isCurrent() && capability.getController('project-priority-v2').getSnapshot().ready);
  input = host.querySelector('[aria-label="原有项目 重要性"]'); expect(input.value).toBe('84');
  await act(async () => input.focus());
  act(() => { input.blur(); input.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true})); });
  await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
  expect(await readRows('project-priority-v2')).toEqual([]);
});
it('ordinary blur commits a restored numeric draft once with its original base and leaves unrelated text', async () => {
  const key = 'project-priority-v2';
  await mount(ProjectPriorityMatrix, key, [item('matrix')]);
  await fill('[placeholder="输入项目名称"]', 'unrelated title');
  await fill('[aria-label="原有项目 重要性"]', '84');
  const observed = capability.drafts.get('project/edit/table/proj-qinglvjian/importanceManual').observed;
  const old = await suspendResume();
  await settle(() => capability.getController(key).getSnapshot().ready);
  const enqueue = vi.spyOn(capability.outbox, 'enqueue');
  const input = host.querySelector('[aria-label="原有项目 重要性"]');
  await act(async () => input.focus());
  await act(async () => host.querySelector('[placeholder="输入项目名称"]').focus());
  await settle(() => capability.getController(key).getSnapshot().lastCommittedOperationId);
  expect(enqueue).toHaveBeenCalledOnce();
  expect(old.isCurrent()).toBe(false);
  const [row] = await readRows(key);
  expect(row.value[0].importanceManual).toBe(84);
  expect(row.observedGeneration).toBe(observed.generation);
  expect(row.expectedRevision).toBe(observed.cloud.state_revision);
  expect(capability.drafts.get('project/edit/table/proj-qinglvjian/importanceManual')).toBeUndefined();
  expect(host.querySelector('[placeholder="输入项目名称"]').value).toBe('unrelated title');
});
it.each(['new', 'edit'])('%s milestone submission retains complete opening candidate and stale base', async kind => {
  await mount(MilestoneView, 'milestones', [item('milestone')]);
  await click(kind === 'new' ? button('新建') : host.querySelector('[title="编辑"]'));
  await fill('[aria-label="名称"]', 'pinned milestone'); await fill('[aria-label="目标日期"]', '2028-01-01');
  const observed = capability.drafts.get('milestone/edit').observed;
  cloud.set('milestones', { key:'milestones',value:[],state_revision:crypto.randomUUID(),updated_at:'2026-09-18T00:00:00Z' });
  await suspendResume(); await settle(() => capability.getController('milestones').getSnapshot().ready);
  await click(button('保存')); await settle(() => capability.getController('milestones').getSnapshot().operations.length > 0);
  const [row] = await readRows('milestones');
  expect(row.value.map(m => m.name)).toEqual(kind === 'new' ? ['原有项目','pinned milestone'] : ['pinned milestone']);
  expect(row.observedGeneration).toBe(observed.generation); expect(row.expectedRevision).toBe(observed.cloud.state_revision);
});

it('project title waits for the initial observed cloud before accepting a new draft', async () => {
  const key = 'project-priority-v2';
  cloud.set(key, { key, value:[item('matrix')], state_revision:crypto.randomUUID(), updated_at:'2026-09-18T00:00:00Z' });
  const fetcher = globalThis.fetch;
  let release, blocked = false;
  const gate = new Promise(resolve => { release = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    if (url.startsWith('/api/app-state') && options.method !== 'PUT' && !blocked) {
      blocked = true; await gate;
    }
    return fetcher(url, options);
  }));
  await render(<AppStateAccountBoundary durable><Probe/><ProjectPriorityMatrix/></AppStateAccountBoundary>);
  await settle(() => blocked && host.querySelector('[placeholder="输入项目名称"]'));
  const input = host.querySelector('[placeholder="输入项目名称"]');
  // Always release the test's network gate, including the RED assertion failure.
  const disabledDuringRead = input.disabled;
  release();
  await settle(() => capability.getController(key).getSnapshot().ready);
  expect(disabledDuringRead).toBe(true);
  expect(input.disabled).toBe(false);
  await fill('[placeholder="输入项目名称"]', 'usable first draft');
  expect(capability.drafts.get('project/add').observed.ready).toBe(true);
  await click(button('添加'));
  await settle(() => capability.getController(key).getSnapshot().lastCommittedOperationId);
  const [row] = await readRows(key);
  expect(row.value.map(x => x.title)).toEqual(['usable first draft','原有项目']);
});
