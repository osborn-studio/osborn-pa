// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import ReviewQueue from '../components/review/ReviewQueue.jsx';
import { createGoalIntentStore } from '../lib/review/goal-intents.js';
let root, host, requests, owner, rows, confirmHandler;
const item = { id: 'review', source_id: 'saved', lane: 'knowledge', source_type: 'saved_url', reason: 'Review source' };
const preview = { pin: { item_id: 'item', revision_id: 'revision', body_hash: 'a'.repeat(64), review_hash: 'b'.repeat(64), capture_epoch: '1' }, source: { title: 'Original source', extraction_state: 'partial' } };
const response = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const receipt = payload => ({ ok: true, intent_uuid: payload.intent_uuid, goal: { id: 'goal' }, link: { user_id: owner, knowledge_id: payload.knowledge_id, target_type: 'goal', target_id: 'goal', decision_snapshot: { intent_uuid: payload.intent_uuid } } });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
const render = async key => { await act(async () => root.render(<ReviewQueue key={key} />)); await flush(); };
const click = async text => { await act(async () => { const button = [...host.querySelectorAll('button')].find(b => b.textContent === text); expect(button).toBeTruthy(); button.click(); }); await flush(); };
const change = async (selector, value) => { await act(async () => { const node = host.querySelector(selector); Object.getOwnPropertyDescriptor(node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(node, value); node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); }); };
const prepare = async () => { await change('select[aria-label="复盘操作"]', 'create_goal'); await click('准备目标'); };
beforeEach(() => {
  vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('indexedDB', new IDBFactory());
  owner = 'account-A'; rows = [item]; requests = [];
  confirmHandler = async payload => response(receipt(payload));
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (url.startsWith('/api/review-queue')) return response({ user_id: owner, items: rows });
    const payload = JSON.parse(options.body); requests.push({ url, payload });
    if (payload.operation === 'preflight') return response(preview);
    return confirmHandler(payload);
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('explicit prepare shows partial provenance, nine horizons and blank exact quote; confirm persists first', async () => {
  await render('A'); expect(requests).toHaveLength(0); await prepare();
  expect(host.textContent).toContain('未验证'); expect(host.querySelector('a').href).toContain('/knowledge/reader?view=collection&item=item');
  expect(host.querySelectorAll('form select option')).toHaveLength(9); expect(host.querySelector('textarea').value).toBe('');
  await change('form input', '  Chosen title  '); await change('form select', 'next_month'); await change('textarea', '  exact\nquote  ');
  confirmHandler = async payload => {
    const records = await createGoalIntentStore().list(owner);
    expect(records[0].payload).toEqual(payload);
    expect(payload.selected_quote).toBe('  exact\nquote  '); expect(payload.goal.text).toBe('  Chosen title  '); expect(payload.goal.column).toBe('next_month');
    return response(receipt(payload));
  };
  await click('确认创建目标');
  // IndexedDB commit + React render have no fixed 30ms completion guarantee.
  await vi.waitFor(async () => { await flush(); expect(host.textContent).toContain('目标已创建'); });
  expect(requests.map(request => request.payload.operation)).toEqual(['preflight', 'confirm']);
  expect(requests.every(request => request.url === '/api/knowledge-goal')).toBe(true);
});
it('storage failure before confirm sends no confirm POST', async () => {
  await render('A'); await prepare(); vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('disk full'); });
  await click('确认创建目标'); expect(requests).toHaveLength(1); expect(host.querySelector('[role=alert]').textContent).toContain('未发送确认请求');
});
it('lost response, removed review and reload recover the exact manual retry without automatic send', async () => {
  await render('A'); await prepare(); confirmHandler = async () => { rows = []; throw new Error('lost'); };
  await click('确认创建目标'); const frozen = requests.at(-1).payload;
  expect(host.querySelector('form')).toBeNull(); await render('reload');
  expect(host.textContent).toContain('待核实'); expect(requests).toHaveLength(2);
  confirmHandler = async payload => response(receipt(payload)); await click('使用同一记录重试');
  expect(requests.at(-1).payload).toEqual(frozen); expect(host.textContent).toContain('目标已创建');
});
it('stale source keeps evidence locked and never rebases or replaces UUID', async () => {
  await render('A'); await prepare(); confirmHandler = async () => new Response(JSON.stringify({ error: 'GOAL_SOURCE_STALE' }), { status: 409 });
  await click('确认创建目标'); const frozen = requests.at(-1).payload;
  expect(host.textContent).toContain('原始确认记录保留'); await click('使用同一记录重试');
  expect(requests.at(-1).payload).toEqual(frozen); expect(requests.filter(r => r.payload.operation === 'preflight')).toHaveLength(1);
});
it('late response after account unmount cannot expose or acknowledge A in B', async () => {
  let release;
  await render('A'); await prepare(); confirmHandler = payload => new Promise(resolve => { const body = receipt(payload); release = () => resolve(response(body)); });
  await click('确认创建目标'); owner = 'account-B'; rows = []; await render('B');
  await act(async () => release()); await flush();
  expect(host.textContent).not.toContain('Original source'); expect(host.textContent).not.toContain('目标确认记录');
  expect((await createGoalIntentStore().list('account-A'))[0].state).toBe('pending');
});
it('receipt storage failure remains uncertain with durable original pending evidence', async () => {
  await render('A'); await prepare(); confirmHandler = async payload => {
    const body = receipt(payload); vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('disk full'); }); return response(body);
  };
  await click('确认创建目标'); expect(host.textContent).toContain('确认结果尚不确定'); expect(host.textContent).not.toContain('目标已创建');
  vi.restoreAllMocks(); expect((await createGoalIntentStore().list(owner))[0].state).toBe('pending');
});
it('other actions retain actionize path', async () => {
  await render('A'); await click('确认'); expect(requests[0].url).toBe('/api/knowledge-actionize'); expect(requests[0].payload.action).toBe('add_to_corpus');
});
it('late preflight cannot restore preview after account switch', async () => {
  let release;
  await render('A');
  fetch.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(response(preview)); }));
  await change('select[aria-label="复盘操作"]', 'create_goal'); await click('准备目标');
  owner = 'account-B'; rows = []; await render('B');
  await act(async () => release()); await flush();
  expect(host.querySelector('form')).toBeNull(); expect(host.textContent).not.toContain('Original source');
});
it('late queue response from unmounted account cannot load its recovery records', async () => {
  let release;
  fetch.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(response({ user_id: 'account-A', items: [item] })); }));
  await render('A'); owner = 'account-B'; rows = []; await render('B');
  await act(async () => release()); await flush();
  expect(host.textContent).not.toContain('Review source'); expect(host.querySelector('select')).toBeNull();
});
it('wrong response identity stays pending and visible', async () => {
  await render('A'); await prepare(); confirmHandler = async payload => response({ ...receipt(payload), intent_uuid: 'wrong' });
  await click('确认创建目标');
  expect(host.textContent).toContain('确认结果尚不确定'); expect((await createGoalIntentStore().list(owner))[0].state).toBe('pending');
});
it('accountless queue response never falls back to stored owner', async () => {
  fetch.mockImplementationOnce(async () => response({ items: [item] })); await render('missing-owner');
  expect(host.querySelector('[role=alert]').textContent).toContain('暂时无法载入'); expect(host.querySelector('select')).toBeNull();
});
it('another tab winning reservation preserves its payload and requires manual retry', async () => {
  await render('A'); await prepare();
  const other = { operation: 'confirm', confirmed: true, review_id: item.id, knowledge_id: item.source_id, intent_uuid: 'other-tab-intent', pin: preview.pin, goal: { text: 'Other tab chosen title', column: 'lifetime', clientColumnIntent: 'lifetime' } };
  await createGoalIntentStore().reserve(owner, other, preview.source);
  await click('确认创建目标');
  expect(requests).toHaveLength(1); expect(host.textContent).toContain('Other tab chosen title'); expect(host.querySelector('form')).toBeNull();
  await click('使用同一记录重试'); expect(requests.at(-1).payload).toEqual(other);
});

it('an aborted reservation transaction sends nothing even after add was requested', async () => {
  await render('A'); await prepare();
  const add = IDBObjectStore.prototype.add;
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (value) {
    const request = add.call(this, value); this.transaction.abort(); return request;
  });
  await click('确认创建目标');
  expect(requests).toHaveLength(1); expect(host.querySelector('[role=alert]').textContent).toContain('未发送确认请求');
  expect(await createGoalIntentStore().list(owner)).toEqual([]);
});

it('clamps overlong prefill without splitting non-BMP text and rejects invalid submitted lengths', async () => {
  await render('A');
  fetch.mockImplementationOnce(async (url, options) => { requests.push({ url, payload: JSON.parse(options.body) }); return response({ ...preview, source: { ...preview.source, title: 'a'.repeat(499) + '😀tail' } }); });
  await prepare();
  expect(host.querySelector('form input').value).toBe('a'.repeat(499));
  for (const title of ['x'.repeat(501), '😀'.repeat(251), 'x\0', '\uD800', '   ']) {
    await change('form input', title);
    expect(host.querySelector('button[type=submit]').disabled).toBe(true);
    await act(async () => host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(requests).toHaveLength(1); expect(await createGoalIntentStore().list(owner)).toEqual([]);
  }
  await change('form input', '😀'.repeat(250));
  await click('确认创建目标'); expect(requests.at(-1).payload.goal.text).toBe('😀'.repeat(250));
});
it('changing lanes replaces the child items for the same account', async () => {
  await act(async () => root.render(<ReviewQueue initialLane="knowledge" />)); await flush();
  expect(host.textContent).toContain('Review source');
  rows = [{ ...item, id: 'execution-review', lane: 'execution', reason: 'Execution item' }];
  await act(async () => root.render(<ReviewQueue initialLane="execution" />)); await flush();
  expect(host.textContent).toContain('Execution item'); expect(host.textContent).not.toContain('Review source');
  expect(fetch.mock.calls.at(-1)[0]).toContain('lane=execution');
});
it.each(['http', 'network'])('PATCH %s failure is visible, pending disables both buttons and no-store is used', async mode => {
  rows = [{ ...item, lane: 'execution' }]; await render('A');
  let finish;
  fetch.mockImplementationOnce((url, options) => {
    expect(options.method).toBe('PATCH'); expect(options.cache).toBe('no-store');
    return new Promise((resolve, reject) => { finish = () => mode === 'http' ? resolve(new Response('{}', { status: 503 })) : reject(new Error('offline')); });
  });
  await click('明天提醒'); expect([...host.querySelectorAll('button')].every(button => button.disabled)).toBe(true);
  await act(async () => finish()); await flush();
  expect(host.querySelector('[role=alert]').textContent).toContain('操作失败');
  expect([...host.querySelectorAll('button')].every(button => !button.disabled)).toBe(true);
  expect(host.textContent).toContain('Review source');
});
it.each(['GOAL_SOURCE_STALE', 'GOAL_QUOTE_MISMATCH'])('%s allows explicit archive then separate fresh preflight/confirm retaining evidence', async code => {
  await render('A'); await prepare(); confirmHandler = async () => new Response(JSON.stringify({ error: code }), { status: 409 });
  await click('确认创建目标'); const frozen = requests.at(-1).payload;
  await render('reload'); // persisted failure still permits explicit archive
  expect(requests).toHaveLength(2);
  await click('归档此记录以便重新准备');
  expect(requests).toHaveLength(2); expect(host.querySelector('form')).toBeNull();
  expect(host.querySelector('select[aria-label="复盘操作"]')).toBeNull();
  expect(host.textContent).toContain('其他操作继续停用');
  expect([...host.querySelectorAll('button')].some(b => b.textContent === '使用同一记录重试')).toBe(false);
  const archived = (await createGoalIntentStore().list(owner))[0];
  expect(archived.state).toBe('archived'); expect(archived.payload).toEqual(frozen); expect(archived.failure.code).toBe(code);
  fetch.mockImplementationOnce(async () => { requests.push({ payload: { operation: 'preflight' } }); return response({ ...preview, pin: { ...preview.pin, capture_epoch: '2' } }); });
  await click('准备目标'); expect(requests.map(r => r.payload.operation)).toEqual(['preflight', 'confirm', 'preflight']);
  expect((await createGoalIntentStore().list(owner))[0].payload).toEqual(frozen);
  confirmHandler = async payload => response(receipt(payload)); await click('确认创建目标');
  const current = (await createGoalIntentStore().list(owner))[0];
  expect(current.payload.intent_uuid).not.toBe(frozen.intent_uuid); expect(current.payload.pin.capture_epoch).toBe('2');
  expect(current.history).toEqual([archived]); expect(current.state).toBe('confirmed');
  expect(host.textContent).toContain('查看已归档确认记录'); expect(host.textContent).toContain(frozen.intent_uuid);
});
it.each(['GOAL_SOURCE_REQUIRED', 'GOAL_NOT_FOUND', 'GOAL_MAPPING_CONFLICT', 'GOAL_REVIEW_RESOLVED', 'IDEMPOTENCY_CONFLICT', 'UNKNOWN'])('%s never permits fresh preparation', async code => {
  await render('A'); await prepare(); confirmHandler = async () => new Response(JSON.stringify({ error: code }), { status: 409 });
  await click('确认创建目标'); await render('reload');
  expect(host.textContent).not.toContain('归档此记录以便重新准备');
  expect(host.querySelector('form')).toBeNull(); expect(host.querySelector('select')).toBeNull();
  expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(['使用同一记录重试']);
  expect((await createGoalIntentStore().list(owner))[0].state).toBe('pending');
});
it.each([false, true])('old tab rereads durable state and refuses archived/replaced retry (replaced=%s)', async replace => {
  await render('A'); await prepare(); confirmHandler = async () => new Response(JSON.stringify({ error: 'GOAL_SOURCE_STALE' }), { status: 409 });
  await click('确认创建目标');
  const store = createGoalIntentStore(), record = (await store.list(owner))[0];
  await store.archive(owner, record);
  if (replace) await store.reserve(owner, { ...record.payload, intent_uuid: 'fresh-other-tab' }, record.source, record.payload.intent_uuid);
  const count = requests.length;
  await click('使用同一记录重试'); expect(requests).toHaveLength(count);
  expect(host.textContent).toContain('未发送旧确认');
});

it('a later uncertain retry revokes the earlier stale archive affordance', async () => {
  await render('A'); await prepare(); confirmHandler = async () => new Response(JSON.stringify({ error: 'GOAL_SOURCE_STALE' }), { status: 409 });
  await click('确认创建目标'); expect(host.textContent).toContain('归档此记录以便重新准备');
  confirmHandler = async () => { throw new Error('offline'); };
  await click('使用同一记录重试'); expect(host.textContent).not.toContain('归档此记录以便重新准备');
  await render('reload'); expect(host.textContent).not.toContain('归档此记录以便重新准备');
  expect((await createGoalIntentStore().list(owner))[0].failure.code).toBe('offline');
});
it('archived goal history keeps legacy actions blocked while untouched rows remain actionable', async () => {
  await render('A'); await prepare(); confirmHandler = async () => new Response(JSON.stringify({ error: 'GOAL_SOURCE_STALE' }), { status: 409 });
  await click('确认创建目标'); await click('归档此记录以便重新准备');
  rows = [item, { ...item, id: 'untouched-review', source_id: 'untouched-source', reason: 'Untouched row' }];
  await render('reload'); expect(host.querySelectorAll('select[aria-label="复盘操作"]')).toHaveLength(1);
  await click('确认'); expect(requests.at(-1).url).toBe('/api/knowledge-actionize');
  expect(requests.at(-1).payload.review_id).toBe('untouched-review');
  expect((await createGoalIntentStore().list(owner))[0].state).toBe('archived');
});
it('unreadable durable history cannot expose legacy actions for a potentially archived row', async () => {
  vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('storage unavailable'); });
  await render('A');
  expect(host.querySelector('select')).toBeNull(); expect(host.querySelector('button')).toBeNull();
  expect(host.textContent).toContain('无法读取本机确认记录'); expect(requests).toEqual([]);
});
