// Browser walkthrough of the unified settings sub-pages (settings hub design 2026-10-18 §8): the real
// account page component (/settings/account, "账号与安全") and the real LlmSettings component
// (/settings/llm) bundled with esbuild and served with the real LLM admin handler + in-memory fakes.
// At 390px and 1280px: shared header present, back link → /settings, #profile / #security and
// #providers / #tasks anchors actually scroll to their targets, no horizontal scroll, no page errors.
// No network beyond 127.0.0.1, no credentials. Run from the repo root (like the LLM walkthrough):
//   node apps/web/scripts/test-settings-pages-browser.mjs
// Screenshots go to SETTINGS_PAGES_SCREENSHOTS when set.
import { createServer } from 'node:http';
import { mkdtemp, readFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { createLlmAdminHandler } from '../app/api/lib/llm/admin.js';
import { SEED } from '../app/api/lib/llm/seed.js';
import { validateConfig } from '../app/api/lib/llm/validate.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const web = resolve('apps/web');
const temp = await mkdtemp(join(tmpdir(), 'pa-settings-pages-browser-'));
const evidence = process.env.SETTINGS_PAGES_SCREENSHOTS;
if (evidence) await mkdir(evidence, { recursive: true });

// The account page is a Next client page: next-intl's hooks come from use-intl, and the browser
// Supabase client is replaced by an in-memory fake (profile read, identities, no writes reach anything).
const shims = {
  name: 'pa-settings-shims',
  setup(b) {
    b.onResolve({ filter: /^next-intl$/ }, () => ({ path: 'next-intl', namespace: 'pa-shim' }));
    b.onResolve({ filter: /lib\/supabase\/client$/ }, () => ({ path: 'supabase-client', namespace: 'pa-shim' }));
    b.onLoad({ filter: /^next-intl$/, namespace: 'pa-shim' }, () => ({ resolveDir: web, contents: "export { useTranslations, useLocale, IntlProvider as NextIntlClientProvider } from 'use-intl';" }));
    b.onLoad({ filter: /^supabase-client$/, namespace: 'pa-shim' }, () => ({ resolveDir: web, contents: `
      const user = { id: ${JSON.stringify(OWNER)}, email: 'owner@example.com', identities: [{ id: 'i1', provider: 'email', identity_data: { email: 'owner@example.com' } }] };
      const profile = { display_name: 'Osborn', locale: 'zh-CN', timezone: 'UTC', plan: 'pro' };
      const client = {
        auth: { getUser: async () => ({ data: { user }, error: null }), updateUser: async () => ({ error: null }), linkIdentity: async () => ({ error: null }), unlinkIdentity: async () => ({ error: null }), signOut: async () => ({ error: null }) },
        from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profile, error: null }) }) }) }),
        rpc: async (name, args) => ({ data: [{ ...profile, display_name: args?.p_display_name ?? profile.display_name, locale: args?.p_locale ?? profile.locale, timezone: args?.p_timezone ?? profile.timezone }], error: null }),
      };
      export function getBrowserSupabase() { return client; }` }));
  },
};
const bundle = (name, contents) => build({
  stdin: { contents, resolveDir: web, loader: 'jsx' }, bundle: true, jsx: 'automatic', loader: { '.js': 'jsx' }, plugins: [shims],
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS': '""' }, outfile: join(temp, `${name}.js`),
});
const css = JSON.stringify(resolve(web, 'app/globals.css'));
await bundle('account', `import React from 'react';import {createRoot} from 'react-dom/client';import {NextIntlClientProvider} from 'next-intl';import ${css};
  import messages from ${JSON.stringify(resolve(web, 'messages/zh-CN.json'))};import Page from ${JSON.stringify(resolve(web, 'app/settings/account/page.js'))};
  createRoot(document.getElementById('root')).render(<NextIntlClientProvider locale="zh-CN" messages={messages}><Page/></NextIntlClientProvider>);`);
await bundle('llm', `import React from 'react';import {createRoot} from 'react-dom/client';import ${css};import App from ${JSON.stringify(resolve(web, 'components/settings/LlmSettings.jsx'))};
  createRoot(document.getElementById('root')).render(<App/>);`);

let store = { version: 1, config: structuredClone(SEED) };
const rpc = async (name, args = {}) => {
  if (name === 'llm_config_current') return { data: { version: store.version, config: structuredClone(store.config) }, error: null };
  if (name === 'llm_config_save') {
    if (args.p_expected !== store.version) return { data: { ok: false, code: 'LLM_CONFIG_CONFLICT' }, error: null };
    store = { version: store.version + 1, config: validateConfig(args.p_config) };
    return { data: { ok: true, version: store.version }, error: null };
  }
  if (name === 'llm_config_history') return { data: [{ version: store.version, created_at: new Date().toISOString(), created_by: OWNER, note: '', config: store.config }], error: null };
  if (name === 'llm_usage_summary') return { data: { rows: [] }, error: null };
  if (name === 'llm_test_reserve') return { data: { ok: true, remaining: 10 }, error: null };
  if (name === 'brain_machine_model') return { data: { ok: false }, error: null };
  return { data: null, error: { code: 'unexpected' } };
};
const handler = createLlmAdminHandler({
  env: () => ({ OWNER_USER_ID: OWNER, DEEPSEEK_API_KEY: 'k', OPENAI_API_KEY: 'k', DASHSCOPE_API_KEY: 'k' }),
  authenticate: async () => ({ userId: OWNER, source: 'session' }), supabase: () => ({ rpc }),
  testModel: async (id, _u, _s, _user, snapshot) => { const m = snapshot.config.models[id]; return { text: 'ok', provider: m.provider, model: m.name, response_model: m.name, usage: { input: 1, output: 1 } }; },
  listModels: async providerId => ({ ok: true, provider_id: providerId, fetched_at: Date.now(), cached: false, models: [] }),
});

// The hub's two account rows are plain links to /settings/account#profile and #security; the harness
// carries the same two links above the page so the walkthrough clicks real anchors.
const html = (name, before = '') => `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/${name}.css"></head><body>${before}<div id="root"></div><script type="module" src="/${name}.js"></script></body></html>`;
const server = createServer(async (req, res) => {
  const [path] = req.url.split('?');
  if (/^\/(account|llm)\.(js|css)$/.test(path)) { res.setHeader('Content-Type', path.endsWith('.js') ? 'application/javascript' : 'text/css'); res.end(await readFile(join(temp, path.slice(1)))); return; }
  if (path === '/api/llm-config') {
    const parts = []; for await (const p of req) parts.push(p);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const response = await handler(new Request(`${origin}${req.url}`, { method: 'POST', headers: { ...req.headers, origin }, body: Buffer.concat(parts) }));
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text()); return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (path === '/account') { res.end(html('account', '<p data-hub-links style="margin:0;padding:8px 16px;font:12px sans-serif"><a id="go-profile" href="#profile">→ #profile</a> · <a id="go-security" href="#security">→ #security</a></p>')); return; }
  if (path === '/llm') { res.end(html('llm')); return; }
  res.statusCode = 404; res.end('not found');
});

// A clicked anchor "landed" when its target sits at the top of the viewport (scroll-margin-top: 16px)
// or the document cannot scroll any further and the target is inside the viewport.
const landed = (page, selector) => page.evaluate(selector => {
  const el = document.querySelector(selector); if (!el) return { missing: true };
  const { top } = el.getBoundingClientRect();
  const atBottom = Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1;
  return { top: Math.round(top), atBottom, inView: top >= -1 && top < window.innerHeight, hash: location.hash, scrollY: Math.round(window.scrollY) };
}, selector);
const assertLanded = (where, hash, state) => {
  assert.ok(!state.missing, `${where}: ${hash} target exists`);
  assert.equal(state.hash, hash, `${where}: location.hash after click`);
  assert.ok((state.top >= -2 && state.top <= 60) || (state.atBottom && state.inView), `${where}: ${hash} scrolled into position (top ${state.top}px, atBottom ${state.atBottom}, inView ${state.inView})`);
};
const assertHeader = async (page, where, title, group) => {
  const header = page.locator('header.pa-settings-head');
  await header.waitFor();
  assert.equal(await header.locator('h1').textContent(), title, `${where}: h1`);
  assert.match(await header.textContent(), new RegExp(`设置 › ${group}`), `${where}: breadcrumb`);
  const back = header.locator('a[aria-label="返回设置"]');
  assert.equal(await back.getAttribute('href'), '/settings', `${where}: back link → /settings`);
  assert.ok(await back.isVisible(), `${where}: back control visible`);
  const box = await back.boundingBox();
  assert.ok(box.width >= 34 && box.height >= 34, `${where}: back control is a tappable 36px square (got ${box.width}x${box.height})`);
};

let browser;
try {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  browser = await chromium.launch({ headless: true });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const width of [390, 1280]) {
    store = { version: 1, config: structuredClone(SEED) };
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', r => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
    const shot = async name => { if (evidence) await page.screenshot({ path: join(evidence, `${width}-${name}.png`), fullPage: true }); };

    // ── /settings/account ("账号与安全") ─────────────────────────────────────────
    await page.goto(`${base}/account`);
    await assertHeader(page, 'account', '账号与安全', '账号与安全');
    await page.getByText('owner@example.com').first().waitFor();
    assert.equal(await page.locator('a[href="/settings/channels"]').count(), 0, 'account: no channels link any more');
    assert.equal(await page.getByRole('button', { name: '退出登录' }).count(), 0, 'account: sign-out moved to the hub');
    assert.equal(await page.locator('#profile form').count(), 1, 'account: #profile holds the profile form');
    assert.equal(await page.locator('#security form').count(), 2, 'account: #security holds the email and password forms');
    await shot('account-1-top');
    await page.locator('#go-security').click();
    assertLanded('account', '#security', await landed(page, '#security'));
    await shot('account-2-security');
    await page.locator('#go-profile').click();
    assertLanded('account', '#profile', await landed(page, '#profile'));
    await shot('account-3-profile');
    let scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(scrollWidth <= width + 1, `account: no horizontal scroll at ${width}px (scrollWidth ${scrollWidth})`);

    // ── /settings/llm ─────────────────────────────────────────────────────────────
    await page.goto(`${base}/llm`);
    await page.getByText('DeepSeek（深度求索）').waitFor();
    await assertHeader(page, 'llm', '大语言模型', '知识与模型');
    const right = page.locator('header.pa-settings-head .pa-settings-head-right');
    assert.match(await right.textContent(), /当前版本 1/, 'llm: version text kept in the header right slot');
    assert.ok(await right.getByRole('button', { name: '重新加载' }).isVisible(), 'llm: reload button kept in the header right slot');
    const segments = page.locator('nav.pa-settings-segments a');
    assert.deepEqual(await segments.evaluateAll(as => as.map(a => [a.getAttribute('href'), a.textContent])), [['#providers', '供应商与模型'], ['#tasks', '任务']], 'llm: two-item segmented nav');
    const segBox = await page.locator('nav.pa-settings-segments').boundingBox();
    assert.ok(Math.abs(segBox.height - 40) <= 2, `llm: segmented nav is 40px tall (got ${segBox.height})`);
    await shot('llm-1-top');
    await segments.nth(1).click();
    assertLanded('llm', '#tasks', await landed(page, '#tasks'));
    await shot('llm-2-tasks');
    await segments.nth(0).click();
    assertLanded('llm', '#providers', await landed(page, '#providers'));
    await shot('llm-3-providers');
    // The reload in the header still drives the component (same handler as before the redesign).
    await right.getByRole('button', { name: '重新加载' }).click();
    await page.getByText('当前版本 1').waitFor();
    scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(scrollWidth <= width + 1, `llm: no horizontal scroll at ${width}px (scrollWidth ${scrollWidth})`);
    assert.deepEqual(errors, [], 'no page errors');
    await context.close();
    console.log(`PASS width ${width}: account header/back/#profile/#security, llm header/back/segments/#providers/#tasks, no horizontal scroll`);
  }
  console.log('PASS: settings pages browser walkthrough');
} finally {
  await browser?.close(); server.close(); await rm(temp, { recursive: true, force: true });
}
