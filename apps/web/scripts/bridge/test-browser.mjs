// Real Chromium + actual Next reader/IndexedDB. Auth/API are synthetic local fixtures,
// not a production account or a full HTTP→PostgREST→PostgreSQL integration test.
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const require = createRequire(import.meta.url);
const app = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const root = resolve(app, '../..');
const s3 = process.env.PA_TEST_S3 === '1';
const temp = await mkdtemp(resolve(tmpdir(), 'pa-reader-browser-'));
const output = resolve(process.argv[2] || temp);
await mkdir(output, { recursive: true });
await cp(app, resolve(temp, 'web'), { recursive: true, filter: p => !['node_modules', '.next', '.git'].includes(basename(p)) && !basename(p).startsWith('.env') });
await symlink(resolve(root, 'node_modules'), resolve(temp, 'web/node_modules'));
// The isolated copy cannot load the developer's .env.local or production credentials.
const uid = '11111111-1111-4111-8111-111111111111';
const user = { id: uid, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.test', app_metadata: {}, user_metadata: {} };
// The browser client verifies the session with GET /auth/v1/user (design §3.7: local storage is
// scoped to the verified user), cross-origin from the app: answer with CORS and the synthetic user.
const auth = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'authorization, apikey, content-type, x-client-info, x-supabase-api-version');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.url !== '/auth/v1/user') { res.writeHead(404); return res.end('{}'); }
  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(user));
});
await new Promise(r => auth.listen(0, '127.0.0.1', r));
const authURL = `http://127.0.0.1:${auth.address().port}`;
const reservation = createServer();
await new Promise(r => reservation.listen(0, '127.0.0.1', r));
const port = reservation.address().port;
await new Promise(r => reservation.close(r));
const base = `http://127.0.0.1:${port}`;
const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
Object.assign(env, { NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_PA_BRIDGE_ENABLED: 'on', NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED: s3 ? 'on' : '', NEXT_PUBLIC_SUPABASE_URL: authURL, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'synthetic-anon', NEXT_PUBLIC_INBOX_TOKEN: '' });
const server = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: resolve(temp, 'web'), env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; server.stdout.on('data', b => log += b); server.stderr.on('data', b => log += b);
let browser;
const checks = [], requests = [], errors = [], apiHeaders = [];
try {
  for (let i = 0; ; i++) {
    if (server.exitCode !== null) throw new Error(`Next exited ${server.exitCode}`);
    try { await fetch(`${base}/favicon.ico`); break; } catch { if (i > 120) throw new Error('Next startup timed out'); await new Promise(r => setTimeout(r, 500)); }
  }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const jwt = `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: uid, exp: Math.floor(Date.now()/1000)+3600 })).toString('base64url')}.synthetic`;
  const session = { access_token: jwt, refresh_token: 'synthetic', expires_at: Math.floor(Date.now()/1000)+3600, expires_in: 3600, token_type: 'bearer', user };
  await context.addCookies([{ name: 'sb-127-auth-token', value: 'base64-'+Buffer.from(JSON.stringify(session)).toString('base64url'), url: base }]);
  const article = { id: '22222222-2222-4222-8222-222222222222', title: 'Synthetic S1 engineering sample', summary: 'Local browser verification only', tags: [], created_at: new Date().toISOString(), bridge_revision: 0, read_at: null, starred_at: null };
  let failNext = true, conflict = false, brainStatus = 'current';
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === authURL) return route.continue(); // the synthetic auth server (session verification)
    if (url.origin !== base) return route.fulfill({ status: 200, body: '' }); // no external browser traffic
    if (!url.pathname.startsWith('/api/')) return route.continue();
    apiHeaders.push({ path: url.pathname, authorization: req.headers().authorization || null });
    let body = {};
    if (url.pathname === '/api/knowledge-list') body = { articles: [article], total: 1, pages: 1, filters: { tags: [], folders: [] } };
    else if (url.pathname === '/api/knowledge/workspaces') body = { workspaces: [] };
    else if (url.pathname === '/api/knowledge-content') body = { content: 'Synthetic engineering body.' };
    else if (url.pathname === '/api/knowledge-brain' && req.method()==='GET') {
      body = {status:brainStatus,owner_scope:{user_id:uid,workspace_id:null},export_grants:[],result:{revision_id:'33333333-3333-4333-8333-333333333333',previous_revision_id:null,generated_at:new Date().toISOString(),text:'Synthetic Brain UI conformance body',references:[]}};
    }
    else if (url.pathname === '/api/knowledge-read' || (url.pathname === '/api/knowledge-brain' && req.postDataJSON()?.action==='value')) {
      const action = req.postDataJSON(); requests.push(action);
      if (failNext) { failNext = false; return route.abort('failed'); }
      if (conflict) return route.fulfill({ status: 409, json: { error: 'revision_conflict', recovery: 'refresh_then_new_event' } });
      body = { event: { event_id: action.event_id, state_revision: action.expected_revision + 1 }, delivery: 'outbox_pending' };
    }
    return route.fulfill({ json: body });
  });
  const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${base}/knowledge`);
  const title = page.getByRole('heading', { name: article.title, exact: true });
  await title.waitFor(); checks.push('session-only reader opens without NEXT_PUBLIC_INBOX_TOKEN');
  const row = title.locator('..');
  // Local storage is per verified user since P0-f: the queue lives in `osborn_pa_local_v1:<uid>`.
  const rows = () => page.evaluate((name) => new Promise((resolve, reject) => {
    const open = indexedDB.open(name); open.onerror = () => reject(open.error);
    open.onsuccess = () => { const db = open.result; const req = db.transaction('outbox').objectStore('outbox').getAll(); req.onsuccess = () => { db.close(); resolve(req.result); }; req.onerror = () => reject(req.error); };
  }), `osborn_pa_local_v1:${uid}`);
  async function until(predicate) { for (let i=0;i<200;i++) { if (await predicate()) return; await new Promise(r=>setTimeout(r,50)); } throw new Error('Browser assertion timed out'); }
  await row.getByRole('button').first().click();
  await until(async () => (await rows()).some(r => r.status === 'pending' && r.attempts === 1));
  const failed = requests[0]; assert.equal(failed.status, 'read'); assert.equal(failed.expected_revision, 0);
  // Browser online lifecycle event retries the persisted intent after transport failure.
  await context.setOffline(true); await context.setOffline(false);
  await until(async () => (await rows()).some(r => r.status === 'synced'));
  assert.deepEqual(requests[1], failed); checks.push('network retry preserves complete event body and ID');
  await row.getByRole('button').first().click();
  await until(async () => (await rows()).filter(r => r.status === 'synced').length === 2);
  await row.getByRole('button').first().click();
  await until(async () => (await rows()).filter(r => r.status === 'synced').length === 3);
  assert.deepEqual(requests.slice(2).map(r => r.status), ['unread', 'read']);
  assert.deepEqual(requests.slice(2).map(r => r.expected_revision), [1, 2]);
  assert.equal(new Set(requests.map(r => r.event_id)).size, 3); checks.push('read → unread → read produces new IDs and advancing CAS revisions');
  await page.reload(); await title.waitFor();
  await row.getByTitle('收藏', { exact: true }).click();
  await until(async () => (await rows()).filter(r => r.status === 'synced').length === 4);
  assert.equal(requests.at(-1).expected_revision, 3); checks.push('persisted revision survives reload with stale list revision');
  conflict = true;
  await row.getByTitle('取消收藏', { exact: true }).click();
  await until(async () => (await rows()).some(r => r.status === 'dead'));
  await page.getByText('操作未同步：', { exact: false }).waitFor();
  assert.ok((await title.boundingBox()).x < 100, 'conflict alert must not displace the reader columns');
  const dead = (await rows()).find(r => r.status === 'dead'); assert.equal(dead.last_error, 'revision_conflict: refresh_then_new_event');
  checks.push('terminal conflict becomes dead and displays recovery guidance');
  // The fixed conflict alert spans the header: dismiss it before using the header buttons.
  await page.getByRole('alert').getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '全部载入', exact: true }).click();
  await page.getByText('✓ 已载入 1 篇', { exact: true }).waitFor(); checks.push('session-only bulk content cache works');
  assert.deepEqual(errors, []);
  assert.ok(apiHeaders.every(r => r.authorization === null), 'session-only API requests must omit bearer');
  if (s3) {
    // New item avoids the deliberately blocked S1 dependency chain.
    article.id='99999999-9999-4999-8999-999999999999';conflict=false;
    await page.reload();await title.waitFor();await title.click();
    await page.getByText('Synthetic Brain UI conformance body',{exact:true}).waitFor();
    await page.getByText('记录阅读价值',{exact:true}).click();
    await page.getByLabel('价值判断',{exact:true}).selectOption('changed_view');
    await page.getByLabel('反馈理由',{exact:true}).fill('Synthetic browser conformance judgment');
    await page.getByRole('button',{name:'保存价值反馈',exact:true}).click();
    await until(async()=> (await rows()).some(r=>r.ref_id===article.id && r.status==='synced'));
    assert.equal(requests.at(-1).action,'value');assert.equal(requests.at(-1).value,'changed_view');assert.equal(requests.at(-1).phase,'after_reading');
    assert.equal(requests.at(-1).expected_revision,0);
    brainStatus='policy_blocked';
    await page.reload();await page.getByText('没有当前有效的展示许可',{exact:true}).waitFor();
    assert.equal(await page.getByText('Synthetic Brain UI conformance body',{exact:true}).count(),0);
    checks.push('S3 actual Reader displays mocked Brain result, queues value feedback, and hides body after permission denial');
  }
  const anonymous = await browser.newContext({ serviceWorkers: 'block' });
  await anonymous.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' }));
  const loginPage = await anonymous.newPage();
  await loginPage.goto(`${base}/knowledge`);
  assert.equal(new URL(loginPage.url()).pathname, '/login');
  await anonymous.close();
  checks.push('missing session redirects to login; all reader API requests omit bearer');
  await page.screenshot({ path: resolve(output, 'reader-browser.png'), fullPage: true });
  await writeFile(resolve(output, 'reader-browser.json'), JSON.stringify({ method: 'real Chromium / actual Next app / mocked local auth+API / real IndexedDB', checks, requests, apiHeaders, pageErrors: errors }, null, 2)+'\n');
  console.log(JSON.stringify({ passed: checks.length, checks, evidence: output }, null, 2));
} finally {
  await browser?.close(); server.kill('SIGTERM'); await new Promise(r => server.exitCode !== null ? r() : server.once('exit', r));
  await new Promise(r => auth.close(r)); await writeFile(resolve(output, 'reader-next.log'), log);
}
