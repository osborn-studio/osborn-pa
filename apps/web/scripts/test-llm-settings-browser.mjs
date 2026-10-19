// Browser walkthrough of the provider-first /settings/llm page (design 2026-10-18 §9): real component bundle,
// real admin handler and validation, in-memory config store, fake upstream (listModels/testModel). No
// network beyond 127.0.0.1, no credentials. Screenshots go to LLM_SETTINGS_SCREENSHOTS when set.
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
const optionDisabled = loc => loc.evaluate(o => o.disabled);   // Playwright's isDisabled() does not consider <option>
const temp = await mkdtemp(join(tmpdir(), 'pa-llm-settings-browser-'));
const evidence = process.env.LLM_SETTINGS_SCREENSHOTS;
if (evidence) await mkdir(evidence, { recursive: true });
await build({ stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';import App from ${JSON.stringify(resolve('apps/web/components/settings/LlmSettings.jsx'))};createRoot(document.getElementById('root')).render(<App/>);`, resolveDir: resolve('apps/web'), loader: 'jsx' }, bundle: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, outfile: join(temp, 'app.js') });

let store = { version: 1, config: structuredClone(SEED), history: [] };
const rpc = async (name, args = {}) => {
  if (name === 'llm_config_current') return { data: { version: store.version, config: structuredClone(store.config) }, error: null };
  if (name === 'llm_config_save') {
    if (args.p_expected !== store.version) return { data: { ok: false, code: 'LLM_CONFIG_CONFLICT' }, error: null };
    store = { ...store, version: store.version + 1, config: validateConfig(args.p_config) };
    return { data: { ok: true, version: store.version }, error: null };
  }
  if (name === 'llm_config_history') return { data: [{ version: store.version, created_at: new Date().toISOString(), created_by: OWNER, note: '', config: store.config }], error: null };
  if (name === 'llm_usage_summary') return { data: { rows: [] }, error: null };
  if (name === 'llm_test_reserve') return { data: { ok: true, remaining: 10 }, error: null };
  if (name === 'brain_machine_model') return { data: { ok: false }, error: null };
  return { data: null, error: { code: 'unexpected' } };
};
const testCalls = [];
const testModel = async (modelId, _usage, _signal, _user, snapshot) => {
  testCalls.push({ modelId, version: snapshot?.version });
  const m = snapshot.config.models[modelId];
  // The fake upstream echoes a dated snapshot name for the DeepSeek alias, like real providers do.
  return { text: 'ok', provider: m.provider, model: m.name, response_model: m.name === 'deepseek-chat' ? 'deepseek-chat-20260915' : m.name, usage: { input: 12, output: 7 } };
};
const listModels = async providerId => ({ ok: true, provider_id: providerId, fetched_at: Date.now(), cached: false,
  models: providerId === 'deepseek' ? [{ id: 'deepseek-chat', known: true }, { id: 'deepseek-reasoner', known: true }, { id: 'deepseek-embedding', known: false }] : [] });
const handler = createLlmAdminHandler({ env: () => ({ OWNER_USER_ID: OWNER, DEEPSEEK_API_KEY: 'k', OPENAI_API_KEY: 'k', DASHSCOPE_API_KEY: 'k' }), authenticate: async () => ({ userId: OWNER, source: 'session' }), supabase: () => ({ rpc }), testModel, listModels });

const server = createServer(async (req, res) => {
  if (req.url === '/app.js') { res.setHeader('Content-Type', 'application/javascript'); res.end(await readFile(join(temp, 'app.js'))); return; }
  if (req.url === '/api/llm-config') {
    const parts = []; for await (const p of req) parts.push(p); const body = Buffer.concat(parts);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const response = await handler(new Request(`${origin}${req.url}`, { method: 'POST', headers: { ...req.headers, origin }, body }));
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text()); return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;background:#0b1220;color:#e0e6ed"><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
});
let browser;
try {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  browser = await chromium.launch({ headless: true });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const width of [320, 1440]) {
    store = { version: 1, config: structuredClone(SEED), history: [] }; testCalls.length = 0;
    const context = await browser.newContext({ viewport: { width, height: 1100 } });
    const page = await context.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', r => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
    const shot = async name => { if (evidence) await page.screenshot({ path: join(evidence, `${width}-${name}.png`), fullPage: true }); };
    await page.goto(base);
    await page.getByText('DeepSeek（深度求索）').waitFor();
    assert.ok(await page.getByText(/MOONSHOT_API_KEY/).first().isVisible(), 'unconfigured Kimi card names the env variable');
    await shot('1-cards');
    // ① refresh the model list, ② pick deepseek-chat (unpriced → test disabled, selector disabled with reason)
    await page.getByRole('button', { name: 'deepseek 刷新模型列表', exact: true }).click();
    await page.getByText(/连接正常.*3 个模型/).waitFor();   // card-level connection health (TokenHub learnings C)
    await page.getByRole('button', { name: 'deepseek 展开', exact: true }).click();
    assert.equal(await page.getByLabel('deepseek 选择 deepseek-embedding', { exact: true }).count(), 0, 'non-chat ids are hidden by default');
    await page.getByLabel('deepseek 选择 deepseek-chat', { exact: true }).check();
    const rowSel = '[data-model="deepseek:deepseek-chat"]';
    await page.locator(rowSel).waitFor();
    await page.locator(`${rowSel} [data-price-missing]`).waitFor();
    assert.equal(await page.locator(`${rowSel} button:text-is("测试调用")`).isDisabled(), true, 'unsaved/unpriced model cannot be tested');
    const polishOption = page.locator('select[aria-label="polish 模型 1"] option[value="deepseek:deepseek-chat"]');
    assert.equal(await optionDisabled(polishOption), true); assert.match(await polishOption.textContent(), /缺价格/);
    await shot('2-added-unpriced');
    // fill prices, save
    // A freshly added model opens its editor by itself; only expand when it is collapsed.
    const editToggle = page.getByRole('button', { name: 'deepseek:deepseek-chat 修改', exact: true });
    if ((await editToggle.getAttribute('aria-expanded')) !== 'true') await editToggle.click();
    await page.getByLabel('deepseek:deepseek-chat input 价格', { exact: true }).fill('2');
    await page.getByLabel('deepseek:deepseek-chat output 价格', { exact: true }).fill('8');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByText('已保存为版本 2').waitFor();
    assert.deepEqual(store.config.models['deepseek:deepseek-chat'].price, { version: 1, input: 2000000, output: 8000000 });
    // test → echoed snapshot name → adopt → save → digest becomes eligible
    await page.locator(`${rowSel} button:text-is("测试调用")`).click();
    await page.locator(`${rowSel} [data-test-result]`).getByText(/ms/).waitFor();
    assert.deepEqual(testCalls.at(-1), { modelId: 'deepseek:deepseek-chat', version: 2 }, 'test runs against the saved version');
    // deepseek-chat carries a verified response name in known-models, so digest is eligible straight away;
    // the fake upstream echoes a dated snapshot name, so the success path must still offer adoption.
    const digestOption = page.locator('select[aria-label="digest 模型 1"] option[value="deepseek:deepseek-chat"]');
    assert.doesNotMatch(await digestOption.textContent(), /未填返回模型名/);
    assert.equal(await page.getByLabel('deepseek:deepseek-chat 返回模型', { exact: true }).inputValue(), 'deepseek-chat');
    await page.locator(`${rowSel} button:has-text("采用返回名")`).click();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByText('已保存为版本 3').waitFor();
    assert.equal(store.config.models['deepseek:deepseek-chat'].expect_response_model, 'deepseek-chat-20260915');
    await shot('3-priced-tested');
    // ③ assign to polish and digest, save, reload
    assert.equal(await optionDisabled(page.locator('select[aria-label="digest 模型 1"] option[value="deepseek:deepseek-chat"]')), false);
    await page.getByLabel('polish 模型 1', { exact: true }).selectOption('deepseek:deepseek-chat');
    await page.getByLabel('digest 模型 1', { exact: true }).selectOption('deepseek:deepseek-chat');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByText('已保存为版本 4').waitFor();
    assert.equal(store.config.tasks.polish.models[0], 'deepseek:deepseek-chat'); assert.deepEqual(store.config.tasks.digest.models, ['deepseek:deepseek-chat']);
    await page.reload(); await page.getByText('当前版本 4').waitFor();
    assert.equal(await page.getByLabel('digest 模型 1', { exact: true }).inputValue(), 'deepseek:deepseek-chat');
    // translate: a non-stream model is disabled with the reason
    const tr = page.locator('select[aria-label="translate 模型 1"] option[value="gemini:gemini-2.0-flash"]');
    if (await tr.count()) { assert.equal(await optionDisabled(tr), true); assert.match(await tr.textContent(), /不支持流式|缺价格/); }
    await shot('4-assigned');
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(scrollWidth <= width + 1, `no horizontal scroll at ${width}px (scrollWidth ${scrollWidth})`);
    assert.deepEqual(errors, [], 'no page errors');
    await context.close();
    console.log(`PASS width ${width}: refresh → pick → price → save → test → adopt → assign polish+digest → save → reload; scrollWidth ${scrollWidth}`);
  }
  console.log('PASS: llm settings browser walkthrough');
} finally {
  await browser?.close(); server.close(); await rm(temp, { recursive: true, force: true });
}
