#!/usr/bin/env node
// Actual ReviewQueue + native IndexedDB; synthetic loopback auth/API only.
// Separate PG harness proves SQL atomicity. No production accounts or providers.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const review = '11111111-1111-4111-8111-111111111111', saved = '22222222-2222-4222-8222-222222222222';
const itemId = '33333333-3333-4333-8333-333333333333', goalId = '44444444-4444-4444-8444-444444444444';
const source = { title: 'Synthetic original source', extraction_state: 'partial' };
const pin = { item_id: itemId, revision_id: '55555555-5555-4555-8555-555555555555', body_hash: 'a'.repeat(64), review_hash: 'b'.repeat(64), capture_epoch: '1' };
const row = { id: review, source_id: saved, lane: 'knowledge', source_type: 'saved_url', reason: 'Synthetic review', priority: 1 };
let state;
const reset = () => { state = { mode: 'ok', open: true, goals: 0, activities: 0, requests: [], receipts: new Map(), release: null }; };
reset();
const built = await build({
  stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import ReviewQueue from './apps/web/components/review/ReviewQueue.jsx';
    const root=createRoot(document.getElementById('root')); let generation=0;
    window.fixtureAccountChanged=()=>root.render(<ReviewQueue key={++generation}/>);
    window.fixtureAccountChanged();`, resolveDir: process.cwd(), loader: 'jsx' },
  bundle: true, write: false, outfile: 'fixture.js', jsx: 'automatic', loader: { '.js': 'jsx' },
  define: { 'process.env.NODE_ENV': '"production"' },
});
const script = built.outputFiles.find(file => file.path.endsWith('.js')).text;
const css = built.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';
const errors = [], unexpected = [], checks = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture.local');
  const send = (body, status = 200, type = 'application/json') => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
  const user = /account=B/.test(req.headers.cookie || '') ? B : A;
  try {
    if (url.pathname === '/fixture.js') return send(script, 200, 'text/javascript');
    if (url.pathname === '/fixture.css') return send(css, 200, 'text/css');
    if (url.pathname === '/favicon.ico') return send('', 204, 'text/plain');
    if (url.pathname === '/api/review-queue') {
      const body = { user_id: user, items: user === A && state.open ? [row] : [] };
      if (state.mode === 'delay-queue' && user === A) { state.release = () => send(body); return; }
      return send(body);
    }
    if (url.pathname === '/api/knowledge-goal') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const payload = JSON.parse(raw); state.requests.push({ raw, payload, user });
      if (payload.operation === 'preflight') {
        if (state.mode === 'delay-preflight') { state.release = () => send({ pin, source }); return; }
        return send({ pin: state.currentPin || pin, source: { ...source, title: state.sourceTitle || source.title }, review_status: 'open' });
      }
      if (payload.goal.text.length > 500 || !payload.goal.text.trim()) return send({ error: 'INVALID_GOAL_COMMAND' }, 400);
      if (state.mode === 'quote') return send({ error: 'GOAL_QUOTE_MISMATCH' }, 409);
      if (state.mode === 'required') return send({ error: 'GOAL_SOURCE_REQUIRED' }, 409);
      if (state.mode === 'stale') return send({ error: 'GOAL_SOURCE_STALE' }, 409);
      if (state.mode === 'removed') return send({ error: 'GOAL_NOT_FOUND' }, 404);
      // Synthetic review-unique fence; real SQL fence is covered by parent PG gate.
      if (!state.receipts.has(payload.intent_uuid)) {
        if (!state.open) return send({ error: 'GOAL_REVIEW_RESOLVED' }, 409);
        state.open = false; state.goals++; state.activities++;
        state.receipts.set(payload.intent_uuid, { raw, body: { ok: true, intent_uuid: payload.intent_uuid,
          goal: { id: goalId, text: payload.goal.text, column: payload.goal.column },
          link: { user_id: user, knowledge_id: saved, target_type: 'goal', target_id: goalId,
            decision_snapshot: { intent_uuid: payload.intent_uuid } } } });
      }
      const receipt = state.receipts.get(payload.intent_uuid);
      if (receipt.raw !== raw) return send({ error: 'IDEMPOTENCY_CONFLICT' }, 409);
      if (state.mode === 'lost') { req.socket.destroy(); return; }
      if (state.mode === 'delay-confirm') { state.release = () => send(receipt.body); return; }
      return send(receipt.body);
    }
    if (url.pathname !== '/') { unexpected.push(req.url); return send({}, 404); }
    return send('<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>body{margin:0;background:#0a121a;color:#e7ecef;font:14px system-ui}#root{max-width:960px;margin:auto;padding:16px;box-sizing:border-box}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>', 200, 'text/html; charset=utf-8');
  } catch (error) { errors.push(error.message); if (!res.headersSent) send({}, 500); }
});
let browser;
const out = resolve(process.env.REVIEW_GOAL_UI_EVIDENCE || 'artifacts/knowledge-reader/review-goal');
await mkdir(out, { recursive: true });
const waitUntil = async predicate => { const deadline = Date.now() + 5000; while (!predicate()) { if (Date.now() > deadline) throw new Error('fixture condition timed out'); await new Promise(resolve => setTimeout(resolve, 20)); } };
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  browser = await chromium.launch({ headless: true });
  const base = `http://127.0.0.1:${server.address().port}`;
  const fresh = async (width = 390) => {
    reset(); const context = await browser.newContext({ viewport: { width, height: 1000 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(base); return { context, page };
  };
  const prepare = async page => {
    await page.getByLabel('复盘操作').selectOption('create_goal');
    await page.getByRole('button', { name: '准备目标', exact: true }).click();
    await page.getByLabel('目标标题').waitFor();
  };
  const confirm = page => page.getByRole('button', { name: '确认创建目标', exact: true }).click();
  const recovered = page => page.getByRole('button', { name: '使用同一记录重试', exact: true });
  const confirmed = page => page.getByText('目标已创建，确认回执已保存在本机。', { exact: true }).waitFor();
  const records = (page, userId = A) => page.evaluate(async ({ userId }) => {
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open('pa-review-goal-intents-v1', 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    try { return await new Promise((resolve, reject) => { const request = db.transaction('intents').objectStore('intents').getAll(); request.onsuccess = () => resolve(request.result.filter(row => row.key[1] === userId)); request.onerror = () => reject(request.error); }); }
    finally { db.close(); }
  }, { userId });
  for (const width of [390, 1440]) {
    const { context, page } = await fresh(width);
    await prepare(page); assert.equal(state.goals, 0);
    assert.match(await page.locator('form').innerText(), /partial \/ unverified/);
    assert.equal(await page.getByLabel('目标时间范围').locator('option').count(), 9);
    assert.equal(await page.getByLabel('选中的原文引用（可选）').inputValue(), '');
    assert.match(await page.getByRole('link', { name: '打开规范原文' }).getAttribute('href'), new RegExp(`item=${itemId}`));
    await page.getByLabel('目标标题').fill('Explicit chosen goal');
    await page.getByLabel('目标时间范围').selectOption('this_year');
    await page.getByLabel('选中的原文引用（可选）').fill('  exact chosen quote\n');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await page.getByRole('button', { name: '确认创建目标' }).evaluate(node => node.getBoundingClientRect().height >= 44));
    await page.screenshot({ path: resolve(out, `preview-${width}.png`), fullPage: true });
    await confirm(page); await confirmed(page);
    const payload = state.requests.at(-1).payload;
    assert.equal(payload.goal.text, 'Explicit chosen goal'); assert.equal(payload.goal.column, 'this_year'); assert.equal(payload.selected_quote, '  exact chosen quote\n');
    assert.equal(state.goals, 1); assert.equal(state.activities, 1);
    assert.equal((await records(page))[0].state, 'confirmed');
    await page.reload(); await confirmed(page); assert.equal(state.requests.length, 2);
    await context.close(); checks.push(`prepare/edit/exact quote/confirm/durable receipt, ${width}px`);
  }
  {
    const { context, page } = await fresh(); await prepare(page);
    await page.evaluate(() => { indexedDB.open = () => { throw new DOMException('Synthetic storage failure', 'QuotaExceededError'); }; });
    await confirm(page); await page.getByRole('alert').filter({ hasText: '未发送确认请求' }).waitFor();
    assert.equal(state.requests.length, 1); assert.equal(state.goals, 0); await context.close(); checks.push('storage failure: no confirm POST');
  }
  {
    const { context, page } = await fresh(); await prepare(page); state.mode = 'lost'; await confirm(page);
    await page.getByRole('alert').filter({ hasText: '确认结果尚不确定' }).waitFor();
    const frozen = state.requests.at(-1).raw; assert.equal(state.open, false); assert.equal(state.goals, 1);
    assert.equal((await records(page))[0].state, 'pending'); state.mode = 'ok';
    // Chromium/interception may replay the transport when the socket is destroyed.
    // Reload must add NO command requests regardless of that transport count.
    const beforeReload = state.requests.length;
    await page.reload(); await recovered(page).waitFor();
    assert.equal(await page.getByLabel('复盘操作').count(), 0); assert.equal(state.requests.length, beforeReload);
    await page.screenshot({ path: resolve(out, 'lost-response-recovery-390.png'), fullPage: true });
    await recovered(page).click(); await confirmed(page);
    const confirms = state.requests.filter(request => request.payload.operation === 'confirm');
    assert.ok(confirms.length >= 2);
    assert.ok(confirms.every(request => request.raw === frozen));
    assert.equal(new Set(confirms.map(request => request.payload.intent_uuid)).size, 1);
    assert.equal(state.goals, 1); assert.equal(state.activities, 1);
    await context.close(); checks.push('lost commit removes review -> full reload -> independent recovery -> exact manual retry -> one goal/activity');
  }
  {
    const { context, page } = await fresh(); await prepare(page);
    const second = await context.newPage(); await second.goto(base); await prepare(second);
    await Promise.all([confirm(page), confirm(second)]);
    await waitUntil(() => state.goals === 1);
    // Both tabs share the atomic reservation even if they independently preview.
    await waitUntil(() => state.requests.some(request => request.payload.operation === 'confirm'));
    await Promise.any([confirmed(page), confirmed(second)]);
    const local = await records(page); assert.equal(local.length, 1);
    await second.reload(); await confirmed(second);
    assert.equal(state.goals, 1); assert.equal(state.activities, 1);
    assert.equal(new Set(state.requests.filter(request => request.payload.operation === 'confirm').map(request => request.payload.intent_uuid)).size, 1);
    await context.close(); checks.push('two tab previews reserve one frozen intent; no duplicate goal/activity');
  }
  for (const mode of ['stale', 'quote', 'removed', 'required']) {
    const { context, page } = await fresh(); await prepare(page); state.mode = mode; await confirm(page);
    await page.getByRole('alert').filter({ hasText: '原始确认记录保留' }).waitFor();
    const frozen = state.requests.at(-1).raw;
    await recovered(page).click(); await page.getByRole('alert').filter({ hasText: '原始确认记录保留' }).waitFor();
    await waitUntil(() => state.requests.length === 3);
    assert.equal(state.requests.at(-1).raw, frozen); assert.equal(state.goals, 0);
    assert.equal((await records(page))[0].state, 'pending');
    const archive = page.getByRole('button', { name: '归档此记录以便重新准备', exact: true });
    if (mode === 'stale' || mode === 'quote') {
      await archive.click(); await page.getByText('记录已归档，原始证据永久保留在本机。若要新建目标，请另行点击准备并重新确认。', { exact: true }).waitFor();
      const archived = (await records(page))[0];
      assert.equal(archived.state, 'archived'); assert.equal(JSON.stringify(archived.payload), frozen);
      assert.equal(state.requests.length, 3); assert.equal(await recovered(page).count(), 0);
      assert.equal(await page.getByLabel('复盘操作').count(), 0);
      assert.equal(await page.locator('form').count(), 0);
      state.mode = 'ok'; state.currentPin = { ...pin, capture_epoch: '2' };
      await page.getByRole('button', { name: '准备目标', exact: true }).click();
      await page.getByLabel('目标标题').waitFor();
      assert.equal(state.requests.length, 4); assert.equal(state.requests.at(-1).payload.operation, 'preflight');
      assert.equal((await records(page))[0].payload.intent_uuid, archived.payload.intent_uuid);
      await confirm(page); await confirmed(page);
      const current = (await records(page))[0];
      assert.notEqual(current.payload.intent_uuid, archived.payload.intent_uuid);
      assert.equal(current.payload.pin.capture_epoch, '2'); assert.deepEqual(current.history, [archived]);
      await page.getByText('查看已归档确认记录', { exact: true }).click();
      assert.ok(await page.getByRole('region', { name: '目标确认恢复' }).getByText(archived.payload.intent_uuid, { exact: false }).count());
      assert.equal(state.goals, 1); assert.equal(state.activities, 1);
    } else assert.equal(await archive.count(), 0);
    await context.close(); checks.push(`${mode}: retained evidence; only stale/quote allow explicit archive, fresh preflight and confirmation`);
  }
  {
    const { context, page } = await fresh();
    state.sourceTitle = 'a'.repeat(499) + '😀tail'; await prepare(page);
    assert.equal(await page.getByLabel('目标标题').inputValue(), 'a'.repeat(499));
    await page.getByLabel('目标标题').evaluate(node => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, '😀'.repeat(251));
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await page.getByRole('button', { name: '确认创建目标', exact: true }).isDisabled(), true);
    await page.locator('form').evaluate(node => node.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    assert.equal(state.requests.length, 1); assert.equal((await records(page)).length, 0);
    await page.getByLabel('目标标题').fill('  ' + '😀'.repeat(248) + '  ');
    await confirm(page); await confirmed(page);
    assert.equal(state.requests.at(-1).payload.goal.text, '  ' + '😀'.repeat(248) + '  ');
    assert.equal(state.goals, 1); assert.equal(state.activities, 1);
    await context.close(); checks.push('overlong non-BMP prefill; UTF-16 submit limit; exact whitespace retained');
  }
  for (const mode of ['delay-queue', 'delay-preflight', 'delay-confirm']) {
    const { context, page } = await fresh();
    if (mode === 'delay-queue') { state.mode = mode; await page.reload(); }
    else if (mode === 'delay-preflight') {
      state.mode = mode; await page.getByLabel('复盘操作').selectOption('create_goal'); await page.getByRole('button', { name: '准备目标', exact: true }).click();
    } else { await prepare(page); state.mode = mode; await confirm(page); }
    await waitUntil(() => state.release);
    await context.addCookies([{ name: 'account', value: 'B', url: base }]);
    await page.evaluate(() => window.fixtureAccountChanged());
    await page.getByText('当前没有待判断事项').first().waitFor();
    state.release(); state.mode = 'ok';
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.getByText(source.title, { exact: false }).count(), 0);
    assert.equal(await page.getByRole('heading', { name: '目标确认记录' }).count(), 0);
    // Also verify isolation through a full reload with B's empty queue.
    await page.reload(); await page.getByText('当前没有待判断事项').first().waitFor();
    assert.equal(await page.getByText(source.title, { exact: false }).count(), 0);
    assert.equal(await page.getByRole('heading', { name: '目标确认记录' }).count(), 0);
    if (mode === 'delay-confirm') assert.equal((await records(page, A))[0].state, 'pending');
    await context.close(); checks.push(`${mode}: account unmount and late response cannot expose A to B`);
  }
  assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
  await writeFile(resolve(out, 'verification.json'), JSON.stringify({ passed: true, component: 'actual ReviewQueue', backend: 'synthetic HTTP; run separate real PostgreSQL gate', checks, errors }, null, 2));
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
