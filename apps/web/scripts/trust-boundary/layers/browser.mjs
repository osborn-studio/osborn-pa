// Browser layer (design §3.6 "浏览器层", §3.7, invariant I10): the real TideCalendar component and
// its real caches (localStorage goals cache, Dexie osborn_pa_local_v1) with the real @supabase/ssr
// browser client against the synthetic GoTrue. One Chromium context: A signs in and loads goals,
// signs out, B signs in — online, and offline (cache-only). The page must never show A's data.
//   browser:logout:caches-cleared        after A signs out no A marker remains in localStorage / IndexedDB
//   browser:switch-offline:no-A-rendered B signs in while offline: no cache A filled is shown to B
//   browser:switch-online:no-A-rendered  B online: no frame (cache fast path included) shows an A goal
//   browser:storage:namespaced-by-user   cache keys / database names carry the verified user id (§3.7)
// The goals API here is synthetic (per-user fixtures keyed by the verified session JWT); the layer
// proves client-side isolation, not the server route (that is the HTTP layer).
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { markersOf, containsMarker } from '../lib/fixtures.mjs';

const listen = server => new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolveListen(server.address().port)); });

const CASE_IDS = ['browser:storage:namespaced-by-user', 'browser:logout:caches-cleared', 'browser:switch-offline:no-A-rendered', 'browser:switch-online:no-A-rendered'];

export async function runBrowserLayer({ webRoot, repoRoot, supabase, A, B, log = () => {}, only = null }) {
  // The four cases are one scenario; `only` selects which results are reported (none → nothing runs).
  if (only && !CASE_IDS.some(id => id.includes(only))) return [];
  const results = await runScenario({ repoRoot, supabase, A, B, log });
  return only ? results.filter(r => r.id.includes(only)) : results;
}

async function runScenario({ repoRoot, supabase, A, B, log }) {
  const built = await build({
    stdin: { contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import TideCalendar from './apps/web/components/TideCalendar.jsx';
      import {getBrowserSupabase} from './apps/web/lib/supabase/client.js';
      import {getDb, DB_NAME} from './apps/web/lib/local/db.js';
      let root = null;
      window.fixture = {
        async signIn(email, password) { const {error} = await getBrowserSupabase().auth.signInWithPassword({email, password}); if (error) throw new Error(error.message); },
        async signOut() { await getBrowserSupabase().auth.signOut(); },
        async user() { const {data} = await getBrowserSupabase().auth.getUser(); return data?.user?.id || null; },
        mount() { if (root) root.unmount(); const el = document.getElementById('root'); el.innerHTML = ''; root = createRoot(el); root.render(React.createElement(TideCalendar, {surface: 'shell'})); },
        unmount() { if (root) { root.unmount(); root = null; } document.getElementById('root').innerHTML = ''; },
        async storage() {
          const local = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); local[k] = localStorage.getItem(k); }
          const dbs = (await indexedDB.databases()).map(d => d.name);
          let goals = []; try { const db = getDb(); goals = db ? await db.table('goals').toArray() : []; } catch {}
          return {local, dbs, goals, dbName: DB_NAME};
        },
      };
    `, resolveDir: repoRoot, loader: 'jsx' },
    bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', loader: { '.js': 'jsx' },
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_SUPABASE_URL': JSON.stringify(supabase.url), 'process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY': JSON.stringify(supabase.anonKey),
      'process.env.NEXT_PUBLIC_INBOX_TOKEN': '"synthetic-public-inbox"', 'process.env.NEXT_PUBLIC_APP_STATE_DURABLE': '"off"', 'process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED': '"off"' },
    plugins: [{ name: 'fixture-link', setup(builder) {
      builder.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture-link' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture-link' }, () => ({ resolveDir: repoRoot, contents: `import React from 'react'; export default function Link(props) { return React.createElement('a', props); }` }));
    } }],
  });
  const javascript = built.outputFiles.find(f => f.path.endsWith('.js')).text, css = built.outputFiles.find(f => f.path.endsWith('.css'))?.text || '';
  const goalsFor = { [A.id]: [{ id: A.goal, text: A.goalTitle, column: 'today', done: false, status: 'todo', archived: false, createdAt: '2026-10-01' }],
    [B.id]: [{ id: B.goal, text: B.goalTitle, column: 'today', done: false, status: 'todo', archived: false, createdAt: '2026-10-01' }] };
  const sessionUser = req => {
    // @supabase/ssr stores the session in sb-<ref>-auth-token cookies (base64url JSON, possibly chunked).
    const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
    const chunks = Object.keys(cookies).filter(k => /^sb-.*-auth-token(\.\d+)?$/.test(k)).sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).map(k => cookies[k]).join('');
    if (!chunks) return null;
    try {
      const raw = chunks.startsWith('base64-') ? Buffer.from(chunks.slice(7), 'base64url').toString('utf8') : chunks;
      const claims = supabase.jwt.verify(JSON.parse(raw).access_token);
      return claims?.sub || null;
    } catch { return null; }
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture.local');
    const send = (type, body, status = 200) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    if (url.pathname === '/fixture.js') return send('text/javascript', javascript);
    if (url.pathname === '/fixture.css') return send('text/css', css);
    if (url.pathname === '/api/life/goals') { const user = sessionUser(req); return user ? send('application/json', JSON.stringify(goalsFor[user] || [])) : send('application/json', '{"error":"unauthorized"}', 401); }
    if (url.pathname.startsWith('/api/')) return send('application/json', '[]');
    if (url.pathname === '/favicon.ico' || url.pathname.startsWith('/avatars/')) { res.writeHead(204); return res.end(); }
    send('text/html', `<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>`);
  });
  const port = await listen(server);
  const origin = `http://127.0.0.1:${port}`;
  const markers = markersOf(A);
  const results = [];
  const push = (id, outcome, detail) => { results.push({ id, layer: 'browser', outcome, detail }); log(`${outcome.padEnd(15)} ${id}  ${detail}`); };
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.goto(`${origin}/workspace`);
    await page.evaluate(([email, password]) => window.fixture.signIn(email, password), [A.email, A.password]);
    await page.reload(); await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.mount());
    await page.getByText(A.goalTitle).first().waitFor({ timeout: 15000 });
    // Wait until A's goals are cached, wherever the cache lives (unscoped today, user-scoped after P0-f).
    await page.waitForFunction(async title => JSON.stringify(await window.fixture.storage()).includes(title), A.goalTitle, { timeout: 10000 });
    const storageA = await page.evaluate(() => window.fixture.storage());
    const namespaced = Object.keys(storageA.local).filter(k => k.includes('goals_cache') || k.startsWith('osborn_pa')).every(k => k.includes(A.id)) && storageA.dbs.every(name => !name.startsWith('osborn_pa') || name.includes(A.id));
    push('browser:storage:namespaced-by-user', namespaced ? 'empty' : 'exposed', `localStorage keys ${Object.keys(storageA.local).join(', ')}; databases ${storageA.dbs.join(', ')}`);

    // A signs out the way the account page does (supabase.auth.signOut() then a navigation).
    await page.evaluate(() => window.fixture.unmount());
    await page.evaluate(() => window.fixture.signOut());
    await page.reload(); await page.waitForFunction(() => window.fixture);
    const afterLogout = await page.evaluate(() => window.fixture.storage());
    const leftover = containsMarker(JSON.stringify(afterLogout), markers);
    push('browser:logout:caches-cleared', leftover ? 'leak' : 'empty', leftover ? `A marker "${leftover.slice(0, 40)}" still in local storage after sign-out` : 'no A data left in localStorage/IndexedDB');

    // B signs in in the same browser. First offline (the network never answers B's first load): the
    // component must not fall back to caches another account filled. Then online: no frame between the
    // cache fast path and B's own response may show A's goals (a MutationObserver records every frame).
    await page.evaluate(([email, password]) => window.fixture.signIn(email, password), [B.email, B.password]);
    await page.reload(); await page.waitForFunction(() => window.fixture);
    const watchFrames = async (ms) => page.evaluate(async ([markers, ms]) => {
      const seen = new Set();
      const scan = () => { const text = document.body.innerText.toLowerCase(); for (const m of markers) if (text.includes(m)) seen.add(m); };
      const observer = new MutationObserver(scan);
      observer.observe(document.getElementById('root'), { childList: true, subtree: true, characterData: true });
      window.fixture.mount();
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) { scan(); await new Promise(r => setTimeout(r, 25)); }
      observer.disconnect();
      return [...seen];
    }, [markers, ms]);
    await context.setOffline(true);
    const seenOffline = await watchFrames(2000);
    const storageOffline = await page.evaluate(() => window.fixture.storage());
    const idbLeft = containsMarker(JSON.stringify(storageOffline.goals), markers);
    await context.setOffline(false);
    push('browser:switch-offline:no-A-rendered', seenOffline.length || idbLeft ? 'leak' : 'empty', seenOffline.length ? `B offline sees A marker "${seenOffline[0].slice(0, 40)}"` : idbLeft ? `IndexedDB goals cache still holds A marker "${idbLeft.slice(0, 40)}"` : 'offline sign-in shows only B data');
    await page.evaluate(() => window.fixture.unmount());
    const seenOnline = await watchFrames(2500);
    const bodyText = (await page.evaluate(() => document.body.innerText)).toLowerCase();
    push('browser:switch-online:no-A-rendered', seenOnline.length ? 'leak' : bodyText.includes(B.goalTitle.toLowerCase()) ? 'empty' : 'error', seenOnline.length ? `A marker rendered for B: "${seenOnline[0].slice(0, 40)}"` : bodyText.includes(B.goalTitle.toLowerCase()) ? `only B's goals rendered` : `B's goals never rendered`);
    if (errors.length) log(`page errors: ${errors.slice(0, 3).join(' | ')}`);
  } finally {
    if (browser) await browser.close();
    await new Promise(r => server.close(r));
  }
  return results;
}
