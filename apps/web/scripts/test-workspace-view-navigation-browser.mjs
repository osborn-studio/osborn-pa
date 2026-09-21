#!/usr/bin/env node
// Run from any directory with Node 22 and TMPDIR=/private/tmp.
// Repository pattern: esbuild + loopback HTTP + real Chromium, no account/secrets.
// Real WorkspacePage/TideCalendar/panels; synthetic App Router page-prop delivery.
// This does not exercise Next's RSC transport, middleware, or production build.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const built = await build({
  stdin: { contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import WorkspacePage from './apps/web/app/workspace/page.js';
    const root = createRoot(document.getElementById('root'));
    window.fixtureDocument = crypto.randomUUID();
    // Model App Router delivering new page props to the SAME unkeyed component.
    async function renderRoute() {
      const params = {};
      for (const [key, value] of new URLSearchParams(location.search)) {
        if (key in params) params[key] = [].concat(params[key], value);
        else params[key] = value;
      }
      root.render(await WorkspacePage({searchParams: Promise.resolve(params)}));
    }
    document.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (!link) return;
      event.preventDefault(); history.pushState(null, '', link.href); renderRoute();
    });
    addEventListener('popstate', renderRoute);
    window.fixtureRenderRoute = renderRoute;
    renderRoute();
  `, resolveDir: root, loader: 'jsx' },
  bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic',
  loader: { '.js': 'jsx' },
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.NEXT_PUBLIC_APP_STATE_DURABLE': '"off"',
    'process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED': '"off"',
  },
  // Never initialize a real auth client, even if unrelated panels import one.
  plugins: [{ name: 'synthetic-auth', setup(builder) {
    builder.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture-link' }));
    builder.onLoad({filter: /.*/, namespace: 'fixture-link'}, () => ({resolveDir: root, contents: `import React from 'react'; export default function Link(props) {return React.createElement('a', props);}`}));
    builder.onResolve({ filter: /supabase\/client(?:\.js)?$/ }, () => ({ path: 'auth', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
      export function getBrowserSupabase() { return {auth: {
        getUser: async () => ({data:{user:null},error:null}),
        onAuthStateChange: () => ({data:{subscription:{unsubscribe(){}}}})
      }}; }
    ` }));
  } }],
});
const javascript = built.outputFiles.find(file => file.path.endsWith('.js')).text;
const css = built.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';
const errors = [], unexpected = [];
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture.local');
  const send = (type, body) => { res.setHeader('Content-Type', type); res.end(body); };
  if (url.pathname === '/fixture.js') return send('text/javascript', javascript);
  if (url.pathname === '/fixture.css') return send('text/css', css);
  if (['/favicon.ico', '/avatars/osborn.png'].includes(url.pathname)) { res.writeHead(204); res.end(); return; }
  if (['/api/life/goals', '/api/notion-schedule', '/api/life/tasks'].includes(url.pathname)) return send('application/json', '[]');
  if (url.pathname === '/api/app-state') return send('application/json', JSON.stringify({ key: url.searchParams.get('key'), value: [] }));
  if (url.pathname !== '/workspace') { unexpected.push(req.url); res.writeHead(404); res.end(); return; }
  send('text/html', `<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="stylesheet" href="/fixture.css"><style>body{font-family:system-ui}#sidebar{display:flex;gap:20px;padding:12px}</style>
    <nav id="sidebar" aria-label="Fixture sidebar">
      ${['priority', 'matrix', 'diary', 'gantt', 'invalid', ''].map(view => `<a href="/workspace${view ? '?view=' + view : ''}">${view || 'workspace'}</a>`).join('')}
    </nav><div id="root"></div><script src="/fixture.js"></script></html>`);
});
let browser;
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  browser = await chromium.launch({ headless: true });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const headings = { priority: '轻重缓急', matrix: '要事矩阵', diary: 'OSBORN · 历史归档' };
    async function expectView(view) {
      if (view === 'workspace') await page.locator('.life-os-workspace-stack').waitFor({ state: 'visible' });
      else await page.getByRole('heading', { name: headings[view], exact: true }).waitFor({ state: 'visible' });
      for (const [other, heading] of Object.entries(headings)) if (other !== view) {
        assert.equal(await page.getByRole('heading', { name: heading, exact: true }).count(), 0);
      }
    }
    const nav = view => page.getByRole('navigation', { name: 'Fixture sidebar' }).getByRole('link', { name: view, exact: true }).click();
    // Direct loads pass through the actual async page's searchParams handling.
    for (const view of ['priority', 'matrix', 'diary']) {
      await page.goto(base + '/workspace?view=' + view); await expectView(view);
    }
    await page.goto(base + '/workspace?view=priority'); await expectView('priority');
    const documentId = await page.evaluate(() => window.fixtureDocument);
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    const search = page.getByPlaceholder('搜索所有目标（含已归档）…');
    await search.fill('retained navigation draft');
    await page.evaluate(() => { window.fixtureSearch = document.querySelector('input[placeholder="搜索所有目标（含已归档）…"]'); });
    async function expectRetained() {
      assert.equal(await search.inputValue(), 'retained navigation draft');
      assert.equal(await page.evaluate(() => window.fixtureDocument), documentId, 'no document reload');
      assert.equal(await page.evaluate(() => window.fixtureSearch === document.querySelector('input[placeholder="搜索所有目标（含已归档）…"]')), true, 'same TideCalendar mount');
    }
    for (const view of ['matrix', 'diary']) { await nav(view); await expectView(view); await expectRetained(); }
    await page.goBack(); await expectView('matrix'); await expectRetained();
    await page.goBack(); await expectView('priority'); await expectRetained();
    await page.goForward(); await expectView('matrix'); await expectRetained();
    await page.goForward(); await expectView('diary'); await expectRetained();
    await nav('gantt'); await expectView('priority');
    await page.getByRole('navigation', { name: '模块导航' }).getByRole('link', { name: '要事矩阵', exact: true }).click();
    await expectView('matrix'); assert.equal(new URL(page.url()).search, '?view=matrix');
    await page.evaluate(() => window.fixtureRenderRoute()); await expectView('matrix');
    await nav('gantt'); await expectView('priority'); // Return to the exact sidebar URL from before the title click.
    await nav('priority'); await expectView('priority');
    for (const view of ['invalid', 'workspace']) { await nav(view); await expectView('workspace'); await expectRetained(); }
    for (const [query, expected] of [['', 'workspace'], ['?view=', 'workspace'], ['?view=unknown', 'workspace'], ['?view=gantt', 'priority'], ['?view=matrix&view=diary', 'matrix']]) {
      await page.goto(base + '/workspace' + query); await expectView(expected);
    }
    await context.close();
    console.log(`PASS Chromium ${width}: direct loads, priority/matrix/diary retained navigation, back/forward, local title nav, missing/invalid/gantt/repeated values`);
  }
  assert.deepEqual(unexpected, [], 'only declared synthetic endpoints used');
  assert.deepEqual(errors, [], 'no browser errors');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
