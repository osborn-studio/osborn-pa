// Browser-side isolation (design 2026-10-09 §3.6 "浏览器层", §3.7, invariant I10) in real Chromium.
// The real TideCalendar, LocalScopeBoot, lib/local/* and the real @supabase/ssr browser client run
// against a synthetic GoTrue (HS256 JWTs, per-run secret) and a synthetic goals API keyed by the
// verified session cookie. No account, production host, key or model call is involved.
//
//   1. A signs in → A's goals render; every cache key / database name carries A's user id.
//   2. A signs out (raw auth.signOut, as any sign-out path) → reload → no A marker anywhere in
//      localStorage / IndexedDB; A's pending offline mutation is still kept in A's namespace.
//   3. B signs in in the same browser, OFFLINE: no frame shows an A marker, IndexedDB shows no A goal.
//   4. B ONLINE with a slow goals API: no frame between the cache fast path and B's response shows A.
//   5. A returns: the mutation A queued before signing out is replayed under A's session only.
//   6. Account-page path: signOutAndClear clears caches before the session ends.
//   7. Legacy upgrade: an unsuffixed `osborn_pa_local_v1` outbox + caches are replayed under A's
//      verified session, failures land in A's quarantine with an export notice, then legacy is deleted.
//      Without a verified session legacy data is untouched.
import { createServer } from 'node:http';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const repoRoot = resolve(import.meta.dirname, '../../..');
const webRoot = resolve(repoRoot, 'apps/web');
const b64 = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
const listen = server => new Promise((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res(server.address().port)); });

// ── synthetic GoTrue ────────────────────────────────────────────────────────────────────────
const secret = randomBytes(32).toString('hex');
const sign = input => createHmac('sha256', secret).update(input).digest('base64url');
const mint = (claims, ttl = 3600) => { const now = Math.floor(Date.now() / 1000); const head = b64({ alg: 'HS256', typ: 'JWT' }), body = b64({ iss: 'synthetic', iat: now, exp: now + ttl, ...claims }); return `${head}.${body}.${sign(`${head}.${body}`)}`; };
const verify = token => {
  const parts = String(token || '').split('.'); if (parts.length !== 3) return null;
  const expected = Buffer.from(sign(`${parts[0]}.${parts[1]}`)), given = Buffer.from(parts[2]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try { const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); return claims.exp < Math.floor(Date.now() / 1000) ? null : claims; } catch { return null; }
};
const user = tag => { const nonce = randomUUID().slice(0, 8); return { id: randomUUID(), tag, email: `${tag}-${nonce}@synthetic.test`, password: `pw-${tag}-${nonce}`, goal: randomUUID(), goalTitle: `${tag}-secret-${nonce} goal` }; };
const A = user('alpha'), B = user('bravo');
const users = new Map([[A.email, A], [B.email, B]]);
const markers = [A.goalTitle.toLowerCase(), A.email.toLowerCase()];
const gotrueUser = u => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', identities: [] });
const refreshTokens = new Map();
const session = u => { const refresh = randomBytes(16).toString('hex'); refreshTokens.set(refresh, u); return { access_token: mint({ role: 'authenticated', sub: u.id, email: u.email, aud: 'authenticated' }, 86400), token_type: 'bearer', expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, refresh_token: refresh, user: gotrueUser(u) }; };
const gotrue = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1'); const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const cors = { 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-headers': req.headers['access-control-request-headers'] || 'authorization, apikey, content-type, x-client-info, x-supabase-api-version', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-allow-credentials': 'true' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    const send = (status, payload) => { res.writeHead(status, { 'content-type': 'application/json', ...cors }); res.end(JSON.stringify(payload)); };
    if (url.pathname === '/auth/v1/user') { const claims = verify((req.headers.authorization || '').replace(/^Bearer\s+/i, '')); const u = claims && [...users.values()].find(x => x.id === claims.sub); return u ? send(200, gotrueUser(u)) : send(401, { code: 401, msg: 'invalid JWT' }); }
    if (url.pathname === '/auth/v1/token') {
      let input = {}; try { input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* empty */ }
      if (url.searchParams.get('grant_type') === 'password') { const u = users.get(input.email); return u && u.password === input.password ? send(200, session(u)) : send(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' }); }
      if (url.searchParams.get('grant_type') === 'refresh_token') { const u = refreshTokens.get(input.refresh_token); return u ? send(200, session(u)) : send(400, { error: 'invalid_grant' }); }
      return send(400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/auth/v1/logout') { res.writeHead(204, cors); return res.end(); }
    send(404, { message: `no route ${req.method} ${url.pathname}` });
  });
});
const supabaseUrl = `http://127.0.0.1:${await listen(gotrue)}`;

// ── fixture bundle (real components + real local layer) ─────────────────────────────────────
const messages = JSON.parse(readFileSync(resolve(webRoot, 'messages/zh-CN.json'), 'utf8'));
const built = await build({
  stdin: { contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {NextIntlClientProvider} from 'next-intl';
    import TideCalendar from './apps/web/components/TideCalendar.jsx';
    import LocalScopeBoot from './apps/web/components/LocalScopeBoot.jsx';
    import {getBrowserSupabase} from './apps/web/lib/supabase/client.js';
    import {getDb, getDbForUser, openLegacyDb, DB_NAME} from './apps/web/lib/local/db.js';
    import {getScopeUserId} from './apps/web/lib/local/scope.js';
    import {signOutAndClear, ensureScope} from './apps/web/lib/local/session-scope.js';
    import outbox from './apps/web/lib/local/outbox.js';
    const messages = ${JSON.stringify({ localData: messages.localData })};
    let root = null;
    window.fixture = {
      async signIn(email, password) { const {error} = await getBrowserSupabase().auth.signInWithPassword({email, password}); if (error) throw new Error(error.message); },
      async signOut() { await getBrowserSupabase().auth.signOut(); },
      async signOutViaAccountPage() { await signOutAndClear({auth: getBrowserSupabase().auth}); },
      async user() { const {data} = await getBrowserSupabase().auth.getUser(); return data?.user?.id || null; },
      scope: () => getScopeUserId(),
      mount({boot = false} = {}) { if (root) root.unmount(); const el = document.getElementById('root'); el.innerHTML = ''; root = createRoot(el);
        root.render(React.createElement(NextIntlClientProvider, {locale: 'zh-CN', messages}, React.createElement(TideCalendar, {surface: 'shell'}), boot ? React.createElement(LocalScopeBoot) : null)); },
      unmount() { if (root) { root.unmount(); root = null; } document.getElementById('root').innerHTML = ''; },
      async enqueue(id) { await ensureScope(); return outbox.enqueue({entity: 'goals', op: 'patch', ref_id: id, request: {url: '/api/life/goals?id=' + id, method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: {done: true}}}); },
      async replay() { return outbox.replay({fetcher: fetch}); },
      async outboxOf(uid) { const db = getDbForUser(uid); return db ? db.table('outbox').toArray() : null; },
      async quarantineOf(uid) { const db = getDbForUser(uid); return db ? db.table('quarantine').toArray() : null; },
      async metaOf(uid) { const db = getDbForUser(uid); return db ? db.table('meta').toArray() : null; },
      async seedLegacy({outbox: rows, goals, cache}) {
        const legacy = openLegacyDb(); await legacy.open();
        for (const row of rows) await legacy.table('outbox').add({entity: 'goals', op: 'patch', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:' + row.ref_id + ':', created_at: 't', updated_at: 't', ...row});
        for (const g of goals) await legacy.table('goals').add(g);
        legacy.close();
        if (cache) localStorage.setItem('humaner_notion_goals_cache', JSON.stringify({data: cache, ts: Date.now()}));
      },
      legacyExists: async () => (await indexedDB.databases()).some(d => d.name === DB_NAME),
      async legacyOutboxCount() { if (!(await indexedDB.databases()).some(d => d.name === DB_NAME)) return 0; const l = openLegacyDb(); await l.open(); try { return await l.table('outbox').count(); } finally { l.close(); } },
      async storage() {
        const local = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); local[k] = localStorage.getItem(k); }
        const sessionKeys = []; for (let i = 0; i < sessionStorage.length; i++) sessionKeys.push(sessionStorage.key(i));
        const dbs = (await indexedDB.databases()).map(d => d.name);
        let goals = []; try { const db = getDb(); goals = db ? await db.table('goals').toArray() : []; } catch {}
        return {local, sessionKeys, dbs, goals, dbName: DB_NAME, scope: getScopeUserId()};
      },
    };
  `, resolveDir: repoRoot, loader: 'jsx' },
  bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', loader: { '.js': 'jsx' },
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_SUPABASE_URL': JSON.stringify(supabaseUrl), 'process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY': JSON.stringify(mint({ role: 'anon' }, 86400)),
    'process.env.NEXT_PUBLIC_INBOX_TOKEN': '"synthetic-public-inbox"', 'process.env.NEXT_PUBLIC_APP_STATE_DURABLE': '"off"', 'process.env.NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED': '"off"', 'process.env.NEXT_PUBLIC_PA_BRIDGE_ENABLED': '"off"' },
  plugins: [{ name: 'fixture-link', setup(builder) {
    builder.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture-link' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture-link' }, () => ({ resolveDir: repoRoot, contents: `import React from 'react'; export default function Link(props) { return React.createElement('a', props); }` }));
  } }],
});
const javascript = built.outputFiles.find(f => f.path.endsWith('.js')).text, css = built.outputFiles.find(f => f.path.endsWith('.css'))?.text || '';

// ── synthetic app server (goals keyed by the verified cookie session) ────────────────────────
const goalsFor = { [A.id]: [{ id: A.goal, text: A.goalTitle, column: 'today', done: false, status: 'todo', archived: false, createdAt: '2026-10-01' }], [B.id]: [{ id: B.goal, text: B.goalTitle, column: 'today', done: false, status: 'todo', archived: false, createdAt: '2026-10-01' }] };
const sessionUser = req => {
  const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  const chunks = Object.keys(cookies).filter(k => /^sb-.*-auth-token(\.\d+)?$/.test(k)).sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).map(k => cookies[k]).join('');
  if (!chunks) return null;
  try { const raw = chunks.startsWith('base64-') ? Buffer.from(chunks.slice(7), 'base64url').toString('utf8') : chunks; return verify(JSON.parse(raw).access_token)?.sub || null; } catch { return null; }
};
const patches = []; // { user, id }
const app = createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture.local');
  const send = (type, body, status = 200) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
  if (url.pathname === '/fixture.js') return send('text/javascript', javascript);
  if (url.pathname === '/fixture.css') return send('text/css', css);
  if (url.pathname === '/api/life/goals') {
    const u = sessionUser(req);
    if (!u) return send('application/json', '{"error":"unauthorized"}', 401);
    if (req.method === 'PATCH') { const id = url.searchParams.get('id'); patches.push({ user: u, id }); return id?.startsWith('fail') ? send('application/json', '{"error":"synthetic failure"}', 500) : send('application/json', '{"ok":true}'); }
    return send('application/json', JSON.stringify(goalsFor[u] || []));
  }
  if (url.pathname.startsWith('/api/')) return send('application/json', '[]');
  if (url.pathname === '/favicon.ico' || url.pathname.startsWith('/avatars/')) { res.writeHead(204); return res.end(); }
  send('text/html', `<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script></html>`);
});
const origin = `http://127.0.0.1:${await listen(app)}`;

const containsMarker = text => { const hay = String(text ?? '').toLowerCase(); return markers.find(m => hay.includes(m)) || null; };
const report = [];
const ok = (name, detail = '') => { report.push(name); console.log(`ok   ${name}${detail ? '  ' + detail : ''}`); };

let browser;
try {
  browser = await chromium.launch({ headless: true });

  // ── Scenario 1-5: A → sign out → B (offline, then slow online) → A returns ───────────────
  {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    const reload = async () => { await page.reload(); await page.waitForFunction(() => window.fixture); };
    const watchFrames = ms => page.evaluate(async ([markers, ms]) => {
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

    await page.goto(`${origin}/workspace`);
    await page.evaluate(([e, p]) => window.fixture.signIn(e, p), [A.email, A.password]);
    await reload();
    await page.evaluate(() => window.fixture.mount());
    await page.getByText(A.goalTitle).first().waitFor({ timeout: 15000 });
    await page.waitForFunction(async title => JSON.stringify(await window.fixture.storage()).includes(title), A.goalTitle, { timeout: 10000 });
    const storageA = await page.evaluate(() => window.fixture.storage());
    const dataKeys = Object.keys(storageA.local).filter(k => k.includes('goals_cache') || k.startsWith('osborn_pa'));
    assert.ok(dataKeys.length > 0 && dataKeys.every(k => k.includes(A.id)), `cache keys carry A's id: ${dataKeys.join(', ')}`);
    assert.ok(storageA.dbs.some(n => n === `osborn_pa_local_v1:${A.id}`) && storageA.dbs.every(n => !n.startsWith('osborn_pa') || n.includes(A.id)), `databases: ${storageA.dbs.join(', ')}`);
    assert.equal(storageA.scope, A.id);
    ok('1 storage namespaced by verified user', `${dataKeys.join(', ')}; ${storageA.dbs.join(', ')}`);

    // A queues an offline change (durable acknowledgement) that cannot be sent: the API is unreachable.
    await context.setOffline(true);
    const seq = await page.evaluate(id => window.fixture.enqueue(id), A.goal);
    assert.ok(seq > 0, 'offline enqueue is acknowledged');
    await page.evaluate(() => window.fixture.replay());
    await context.setOffline(false);
    assert.equal(patches.length, 0, 'nothing was sent while offline');

    // Raw sign-out (the path any component or another tab could take), then reload.
    await page.evaluate(() => window.fixture.unmount());
    await page.evaluate(() => window.fixture.signOut());
    await reload();
    const afterLogout = await page.evaluate(() => window.fixture.storage());
    const leftover = containsMarker(JSON.stringify(afterLogout));
    assert.equal(leftover, null, `A marker still readable after sign-out: ${leftover}`);
    assert.equal(afterLogout.scope, null);
    const keptOutbox = await page.evaluate(uid => window.fixture.outboxOf(uid), A.id);
    assert.equal(keptOutbox.filter(r => r.status === 'pending' && r.user_id === A.id).length, 1, 'A\'s pending mutation is kept in A\'s namespace');
    ok('2 sign-out clears caches, keeps A\'s pending mutation');

    // B offline: the first load after the switch never answers.
    await page.evaluate(([e, p]) => window.fixture.signIn(e, p), [B.email, B.password]);
    await reload();
    await context.setOffline(true);
    const seenOffline = await watchFrames(2000);
    const storageOffline = await page.evaluate(() => window.fixture.storage());
    assert.deepEqual(seenOffline, [], `B offline saw A marker ${seenOffline[0]}`);
    assert.equal(containsMarker(JSON.stringify(storageOffline.goals)), null, 'IndexedDB goals visible to B hold no A marker');
    assert.equal(storageOffline.scope, B.id, 'offline, the locally stored session names B');
    assert.equal(patches.length, 0, 'A\'s pending mutation is not sent under B');
    await context.setOffline(false);
    ok('3 B offline after A: no A frame, no A goal in IndexedDB');

    // B online with a slow goals API: no frame may show A between the cache fast path and B's response.
    await page.evaluate(() => window.fixture.unmount());
    await page.route('**/api/life/goals', async route => { if (route.request().method() === 'GET') await new Promise(r => setTimeout(r, 1200)); await route.continue(); });
    const seenOnline = await watchFrames(2500);
    await page.unroute('**/api/life/goals');
    const body = (await page.evaluate(() => document.body.innerText)).toLowerCase();
    assert.deepEqual(seenOnline, [], `A marker rendered for B: ${seenOnline[0]}`);
    assert.ok(body.includes(B.goalTitle.toLowerCase()), 'B\'s goals rendered');
    await page.evaluate(() => window.fixture.replay());
    assert.equal(patches.length, 0, 'A\'s pending mutation is never replayed under B\'s session');
    const storageB = await page.evaluate(() => window.fixture.storage());
    assert.ok(Object.keys(storageB.local).filter(k => k.includes('goals_cache')).every(k => k.includes(B.id)), 'B\'s cache under B\'s key');
    ok('4 B online (slow API): only B\'s goals in every frame; A\'s queue untouched');

    // A returns: the queued mutation is replayed under A's own session.
    await page.evaluate(() => window.fixture.unmount());
    await page.evaluate(() => window.fixture.signOut());
    await page.evaluate(([e, p]) => window.fixture.signIn(e, p), [A.email, A.password]);
    await reload();
    await page.evaluate(() => window.fixture.mount());
    await page.getByText(A.goalTitle).first().waitFor({ timeout: 15000 });
    await page.evaluate(() => window.fixture.replay());
    assert.deepEqual(patches, [{ user: A.id, id: A.goal }], 'replayed once, under A');
    const outboxA = await page.evaluate(uid => window.fixture.outboxOf(uid), A.id);
    assert.equal(outboxA.filter(r => r.status === 'pending').length, 0);
    ok('5 A returns: pending mutation replayed under A only');

    // Account-page path: caches are gone before the session ends.
    await page.evaluate(() => window.fixture.unmount());
    const during = await page.evaluate(async () => { await window.fixture.signOutViaAccountPage(); return window.fixture.storage(); });
    assert.equal(containsMarker(JSON.stringify(during)), null, 'account-page sign-out leaves no A marker');
    assert.equal(during.scope, null);
    assert.equal(await page.evaluate(() => window.fixture.user()), null, 'session ended');
    ok('6 account-page sign-out clears caches and ends the session');
    if (errors.length) console.log(`page errors: ${errors.slice(0, 3).join(' | ')}`);
    assert.deepEqual(errors, []);
    await context.close();
  }

  // ── Scenario 7: legacy upgrade in the owner's browser ────────────────────────────────────
  {
    patches.length = 0;
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, acceptDownloads: true });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'warning') console.log(`[browser] ${m.text()}`); }); // 401/500 resource errors are the fixture's own
    await page.goto(`${origin}/workspace`);
    await page.evaluate(([okId, failId, goal, cache]) => window.fixture.seedLegacy({
      outbox: [{ ref_id: okId, request: { url: '/api/life/goals?id=' + okId, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done: true }) } },
        { ref_id: failId, request: { url: '/api/life/goals?id=' + failId, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ done: true }) } }],
      goals: [goal], cache: [goal],
    }), [A.goal, `fail-${A.goal}`, goalsFor[A.id][0], goalsFor[A.id]]);
    // Without a session: legacy data untouched even with the boot component mounted.
    await page.evaluate(() => window.fixture.mount({ boot: true }));
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => window.fixture.legacyOutboxCount()), 2, 'legacy outbox untouched without a session');
    assert.ok(await page.evaluate(() => localStorage.getItem('humaner_notion_goals_cache')), 'legacy cache untouched without a session');
    assert.equal((await page.evaluate(() => document.body.innerText)).toLowerCase().includes(A.goalTitle.toLowerCase()), false, 'the unsuffixed cache is never rendered');
    await page.evaluate(() => window.fixture.unmount());

    // A signs in (verified): replay → quarantine → delete.
    await page.evaluate(([e, p]) => window.fixture.signIn(e, p), [A.email, A.password]);
    await page.reload(); await page.waitForFunction(() => window.fixture);
    await page.evaluate(() => window.fixture.mount({ boot: true }));
    // Poll from Node: waitForFunction treats a returned Promise as a truthy value. The legacy database is
    // kept as an emptied shell (old tabs cannot be fenced); its outbox must be drained and the journal done.
    for (const deadline = Date.now() + 20000; !(await page.evaluate(async uid => (await window.fixture.legacyOutboxCount()) === 0 && (await window.fixture.metaOf(uid)).some(m => m.stage === 'done'), A.id));) { assert.ok(Date.now() < deadline, 'legacy outbox drained and migration done'); await page.waitForTimeout(250); }
    assert.deepEqual(patches.filter(p => p.id === A.goal), [{ user: A.id, id: A.goal }], 'legacy entry replayed under A\'s verified session');
    assert.ok(patches.filter(p => p.id.startsWith('fail')).length >= 3, 'failing legacy entry exhausted its attempts');
    const quarantine = await page.evaluate(uid => window.fixture.quarantineOf(uid), A.id);
    assert.equal(quarantine.length, 1);
    assert.equal(quarantine[0].ref_id, `fail-${A.goal}`);
    assert.equal(quarantine[0].user_id, A.id);
    assert.equal(await page.evaluate(() => localStorage.getItem('humaner_notion_goals_cache')), null, 'unsuffixed cache deleted after migration');
    const notice = page.getByTestId('legacy-quarantine-notice');
    await notice.waitFor({ timeout: 10000 });
    assert.ok((await notice.innerText()).includes('1'), 'notice names the quarantined count');
    const [download] = await Promise.all([page.waitForEvent('download'), notice.getByRole('button', { name: messages.localData.exportQuarantine }).click()]);
    const exported = JSON.parse(readFileSync(await download.path(), 'utf8'));
    assert.equal(exported.count, 1);
    assert.equal(exported.rows[0].request.url, `/api/life/goals?id=fail-${A.goal}`);
    await notice.getByRole('button', { name: messages.localData.dismiss }).click();
    await notice.waitFor({ state: 'detached' });
    assert.equal((await page.evaluate(uid => window.fixture.quarantineOf(uid), A.id)).length, 1, 'dismissing the notice never deletes the quarantine');
    await page.getByText(A.goalTitle).first().waitFor({ timeout: 15000 });
    assert.deepEqual(errors, []);
    ok('7 legacy upgrade: replay under A, quarantine + export, then delete unsuffixed data');
    await context.close();
  }
  console.log(`browser isolation: ${report.length} scenarios passed`);
} finally {
  if (browser) await browser.close();
  await new Promise(r => app.close(r));
  await new Promise(r => gotrue.close(r));
}
