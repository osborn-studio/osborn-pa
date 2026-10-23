// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LlmSettings from '../components/settings/LlmSettings.jsx';
import { SEED } from '../app/api/lib/llm/seed.js';
import { TASKS } from '../app/api/lib/llm/tasks.js';

// Every seeded model priced so the default fixture is fully eligible; individual tests strip prices.
const priced = cfg => { for (const m of Object.values(cfg.models)) m.price = { version: 1, input: 1000000, output: 2000000 }; return cfg; };
const P = (id, label, region, key_names, configured) => ({ id, label, region, protocol: id === 'gemini' ? 'gemini' : 'openai_compatible', base: `https://${id}.example`, key_names, key_in_use: configured ? key_names[0] : null, configured });
const providers = [
  P('openai', 'OpenAI', 'intl', ['OPENAI_API_KEY'], true), P('dashscope_cn', '阿里云百炼 · 国内（Qwen）', 'cn', ['DASHSCOPE_TEXT_API_KEY', 'DASHSCOPE_API_KEY'], true),
  P('dashscope_us', '阿里云百炼 · 美国（Qwen）', 'us', ['DASHSCOPE_API_KEY'], true), P('gemini', 'Gemini（Google）', 'intl', ['GEMINI_API_KEY'], true),
  P('deepseek', 'DeepSeek（深度求索）', 'cn', ['DEEPSEEK_API_KEY'], true), P('kimi_cn', 'Kimi（月之暗面 · 国内）', 'cn', ['MOONSHOT_API_KEY'], false),
  P('dashscope_intl', '阿里云百炼 · 新加坡（Qwen）', 'intl', ['DASHSCOPE_TEXT_API_KEY', 'DASHSCOPE_API_KEY'], false),
];
const baseBody = () => ({ ok: true, version: 7, config: priced(structuredClone(SEED)), tasks: TASKS, providers: structuredClone(providers), brain: null });
let loadBody, calls, root, host;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const render = async () => { await act(async () => root.render(<LlmSettings />)); await flush(); };
const mockFetch = (handler = () => null) => vi.stubGlobal('fetch', vi.fn(async (url, init) => {
  const b = JSON.parse(init.body); calls.push(b);
  const custom = await handler(b); if (custom) return custom;
  return Response.json(b.action === 'load' ? loadBody : b.action === 'save' ? { ok: true, version: 8 } : b.action === 'history' ? { ok: true, versions: [] } : b.action === 'usage' ? { ok: true, rows: [] } : { ok: false, code: 'UNEXPECTED' });
}));
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  calls = []; loadBody = baseBody(); mockFetch();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const setValue = async (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const select = async (el, value) => act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
const $ = sel => host.querySelector(sel);
const byLabel = label => $(`[aria-label="${label}"]`);
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);
const click = async el => act(async () => { el.click(); });
const option = (selectLabel, value) => [...byLabel(selectLabel).options].find(o => o.value === value);
const expandProvider = async id => click(byLabel(`${id} 展开`));
const expandModel = async id => click(byLabel(`${id} 修改`));
const saveClick = async () => { await click(button('保存')); await flush(); };

describe('LlmSettings — tasks (③)', () => {
  it('shows every catalogue task with its primary model and fires neither test nor list_models on its own', async () => {
    await render();
    for (const name of Object.keys(TASKS)) expect($(`[data-task="${name}"]`), name).not.toBeNull();
    expect(Object.keys(TASKS)).toHaveLength(12);
    expect(byLabel('polish 模型 1').value).toBe('dashscope_cn:qwen-flash');
    expect(calls.map(c => c.action)).toEqual(['load']);
  });
  it('warns about artifact tasks, saves with expected_version and keeps task fields the page does not show', async () => {
    loadBody.config.tasks.polish.future_field = 'keep me';
    await render();
    expect(host.textContent).toContain('已有译文与摘要不再显示');
    await setValue(byLabel('polish 温度'), '0.1');
    await saveClick();
    const save = calls.find(c => c.action === 'save');
    expect(save).toMatchObject({ expected_version: 7 });
    expect(save.config.tasks.polish).toMatchObject({ temperature: 0.1, future_field: 'keep me', max_tokens: 500, attempt_timeout_ms: 30000, deadline_ms: 60000, models: ['dashscope_cn:qwen-flash', 'openai:gpt-4o-mini'] });
    expect(Object.keys(save.config.tasks)).toEqual(Object.keys(TASKS));
  });
  it('labels the three slots 首选/回退1/回退2 and artifact tasks 唯一模型, grouped by provider', async () => {
    await render();
    const slotLabels = name => [...$(`[data-task="${name}"]`).querySelectorAll('label')].filter(l => l.querySelector('select')).map(l => l.firstChild.textContent);
    expect(slotLabels('polish')).toEqual(['首选', '回退1', '回退2']);
    expect(slotLabels('digest')).toEqual(['唯一模型']);
    expect([...byLabel('polish 模型 1').querySelectorAll('optgroup')].map(g => g.label)).toEqual(expect.arrayContaining(['OpenAI', '阿里云百炼 · 国内（Qwen）']));
  });
  it('disables non-streaming models for translate and models without a response name for digest, with the reason', async () => {
    await render();
    const gemini = option('translate 模型 1', 'gemini:gemini-2.0-flash');
    expect(gemini.disabled).toBe(true); expect(gemini.textContent).toContain('不支持流式');
    expect(option('polish 模型 1', 'gemini:gemini-2.0-flash').disabled).toBe(false);
    const alias = option('digest 模型 1', 'openai:gpt-4o-mini');
    expect(alias.disabled).toBe(true); expect(alias.textContent).toContain('未填返回模型名');
    expect(option('digest 模型 1', 'openai:gpt-4o-mini-2024-07-18').disabled).toBe(false);
  });
  it('recomputes the output-limit rule for every task when max_tokens changes and offers a jump to the model', async () => {
    await render();
    expect(option('polish 模型 1', 'dashscope_cn:qwen-flash').disabled).toBe(false);
    await setValue(byLabel('polish 输出上限'), '999999');
    const o = option('polish 模型 1', 'dashscope_cn:qwen-flash');
    expect(o.disabled).toBe(true); expect(o.textContent).toContain('输出上限 16384 < 任务 999999');
    const problem = $('[data-task="polish"] [data-task-problem]');
    expect(problem.textContent).toContain('输出上限 16384 < 任务 999999');
    await click(problem.querySelector('button'));
    expect(byLabel('dashscope_cn:qwen-flash 输出上限')).not.toBeNull();
  });
  it('changes a task chain through the selector and saves it', async () => {
    await render();
    await select(byLabel('polish 模型 2'), 'gemini:gemini-2.0-flash');
    await saveClick();
    expect(calls.find(c => c.action === 'save').config.tasks.polish.models).toEqual(['dashscope_cn:qwen-flash', 'gemini:gemini-2.0-flash']);
  });
});

describe('LlmSettings — providers (①)', () => {
  it('sorts configured providers first (cn → intl → us) and renders the three card states', async () => {
    loadBody.config.models['gemini:gemini-2.0-flash'].price = { version: 1, input: null, output: null };
    await render();
    expect([...host.querySelectorAll('[data-provider]')].map(e => e.dataset.provider)).toEqual(['dashscope_cn', 'deepseek', 'gemini', 'openai', 'dashscope_us', 'kimi_cn', 'dashscope_intl']);
    const openai = $('[data-provider="openai"]');
    expect(openai.textContent).toContain('密钥：已配置（OPENAI_API_KEY）');
    expect(openai.querySelector('[aria-label="openai 刷新模型列表"]')).not.toBeNull();
    const kimi = $('[data-provider="kimi_cn"]');
    expect(kimi.textContent).toContain('未配置密钥');
    expect(kimi.textContent).toContain('MOONSHOT_API_KEY');
    expect(kimi.textContent).toContain('Vercel 项目 tidecalendar-web 的 Production 环境');
    expect(kimi.textContent).toContain('重新部署后生效');
    expect(kimi.querySelector('[aria-label="kimi_cn 刷新模型列表"]')).toBeNull();
    expect(kimi.querySelector('[aria-label="kimi_cn 测试连接"]')).toBeNull();
    expect(kimi.querySelector('[aria-label="kimi_cn 展开"]')).not.toBeNull();
    // Both variables are named when a provider reads several.
    expect($('[data-provider="dashscope_intl"]').textContent).toContain('DASHSCOPE_TEXT_API_KEY');
    expect($('[data-provider="dashscope_intl"]').textContent).toContain('DASHSCOPE_API_KEY');
    // The card-level real-call test is gone (TokenHub learnings design §4): the card tests the CONNECTION via the
    // model list; real calls live on the model rows.
    expect(byLabel('openai 测试连接')).toBeNull(); expect(byLabel('gemini 测试连接')).toBeNull();
    expect(byLabel('openai 刷新模型列表').textContent).toBe('测试连接并刷新列表');
    expect(host.textContent).not.toContain('先保存一个带价格的已启用模型');
  });
  it('the card shows connection health from the model list: latency, model count and age; failures carry an action', async () => {
    await render();
    mockFetch(b => (b.action === 'list_models' ? Response.json({ ok: true, provider_id: 'openai', models: [{ id: 'gpt-4o-mini', known: true }, { id: 'gpt-4.1', known: true }], fetched_at: new Date().toISOString(), cached: false, latency_ms: 812 }) : null));
    await click(byLabel('openai 刷新模型列表')); await flush();
    const result = $('[data-provider="openai"] [data-connection-result]');
    expect(result.textContent).toContain('连接正常 · 812 ms · 2 个模型'); expect(result.textContent).toContain('刷新');
    expect(byLabel('openai 刷新模型列表').textContent).toBe('重新测试');
    mockFetch(b => (b.action === 'list_models' ? Response.json({ ok: false, provider_id: 'openai', code: 'LLM_HTTP_401', class: 'auth', latency_ms: 40 }, { status: 502 }) : null));
    await click(byLabel('openai 刷新模型列表')); await flush();
    const fail = $('[data-provider="openai"] [data-connection-result]');
    expect(fail.textContent).toContain('连接失败：密钥被拒绝或无权限 · HTTP 401 → 密钥被拒绝：到 Vercel 项目 tidecalendar-web 更换 `OPENAI_API_KEY` 后重新部署');
    expect(fail.textContent).not.toContain('undefined');
    mockFetch(b => (b.action === 'list_models' ? Response.json({ ok: false, provider_id: 'openai', code: 'LLM_HTTP_404', class: 'bad_request', latency_ms: 40 }, { status: 502 }) : null));
    await click(byLabel('openai 刷新模型列表')); await flush();
    expect($('[data-provider="openai"] [data-connection-result]').textContent).toContain('该供应商不提供模型列表接口：用内置建议或手动输入模型名');
  });
  it('a rejected key with no key_in_use still renders actionable text without "undefined" (design §6)', async () => {
    loadBody.providers = loadBody.providers.map(p => (p.id === 'openai' ? { ...p, key_in_use: undefined } : p));
    await render();
    mockFetch(b => (b.action === 'list_models' ? Response.json({ ok: false, provider_id: 'openai', code: 'LLM_HTTP_403', class: 'auth', latency_ms: 9 }, { status: 502 }) : null));
    await click(byLabel('openai 刷新模型列表')); await flush();
    const text = $('[data-provider="openai"] [data-connection-result]').textContent;
    expect(text).toContain('密钥被拒绝：到 Vercel 更换该供应商的密钥变量后重新部署'); expect(text).not.toContain('undefined');
  });
  it('reports a version conflict on test as a reload prompt', async () => {
    await render();
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: false, code: 'LLM_CONFIG_CONFLICT', config_version: 9 }, { status: 409 }) : null));
    await click(byLabel('openai 展开')); await flush();
    const row = $('[data-model="openai:gpt-4o-mini"]');
    await click([...row.querySelectorAll('button')].find(b => b.textContent === '测试调用')); await flush();
    expect(host.textContent).toContain('配置已被其他地方修改，请重新加载');
    expect(row.querySelector('[data-test-result]')).toBeNull();
  });
  it('a failed model test names the exact Vercel variable to replace (TokenHub learnings design §6)', async () => {
    await render();
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: false, code: 'LLM_ALL_FAILED', class: 'auth', last_code: 'LLM_HTTP_401', latency_ms: 50, config_version: 7 }, { status: 502 }) : null));
    await click(byLabel('openai 展开')); await flush();
    const row = $('[data-model="openai:gpt-4o-mini"]');
    await click([...row.querySelectorAll('button')].find(b => b.textContent === '测试调用')); await flush();
    expect(row.querySelector('[data-test-result]').textContent).toContain('失败：密钥被拒绝或无权限 · HTTP 401 → 密钥被拒绝：到 Vercel 项目 tidecalendar-web 更换 `OPENAI_API_KEY` 后重新部署');
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: false, code: 'LLM_ALL_FAILED', class: 'bad_request', last_code: 'LLM_HTTP_404', latency_ms: 50, config_version: 7 }, { status: 502 }) : null));
    await click([...row.querySelectorAll('button')].find(b => b.textContent === '测试调用')); await flush();
    expect(row.querySelector('[data-test-result]').textContent).toContain('该账号没有这个模型：先"测试连接并刷新列表"，再从列表重新选择');
  });
});

describe('LlmSettings — models (②)', () => {
  it('calls list_models only on click, then lets a refreshed model be picked with defaults and a suggested price', async () => {
    delete loadBody.config.models['dashscope_cn:qwen-flash'];
    for (const t of Object.values(loadBody.config.tasks)) t.models = t.models.filter(id => id !== 'dashscope_cn:qwen-flash');
    loadBody.config.tasks.polish.models = ['dashscope_cn:qwen-turbo', 'openai:gpt-4o-mini'];
    await render();
    expect(calls.some(c => c.action === 'list_models')).toBe(false);
    mockFetch(b => (b.action === 'list_models' ? Response.json({ ok: true, provider_id: 'dashscope_cn', models: [{ id: 'qwen-flash', known: true }, { id: 'qwen-weird', known: false }, { id: 'text-embedding-v3', known: false }], fetched_at: new Date().toISOString(), cached: false }) : null));
    await expandProvider('dashscope_cn');
    await click(byLabel('dashscope_cn 刷新模型列表')); await flush();
    expect(calls.filter(c => c.action === 'list_models')).toEqual([{ action: 'list_models', provider_id: 'dashscope_cn', force: false }]);
    expect(host.textContent).toContain('连接正常 · 3 个模型');
    expect(byLabel('dashscope_cn 选择 qwen-weird')).not.toBeNull();
    expect(byLabel('dashscope_cn 选择 text-embedding-v3')).toBeNull(); // chat filter on by default
    await click(byLabel('dashscope_cn 只看聊天模型'));
    expect(byLabel('dashscope_cn 选择 text-embedding-v3')).not.toBeNull();
    expect(byLabel('dashscope_cn 选择 qwen-turbo').checked).toBe(true);
    expect(byLabel('dashscope_cn 选择 qwen-turbo').disabled).toBe(true);
    await click(byLabel('dashscope_cn 选择 qwen-flash'));
    const row = $('[data-model="dashscope_cn:qwen-flash"]');
    expect(row.textContent).toContain('建议价 · 请按供应商价目核对');
    expect(row.textContent).toContain('新加入，未保存');
    expect(row.querySelector('button[title], button:disabled')).not.toBeNull();
    expect(row.textContent).toContain('保存后可测试');
    await saveClick();
    const m = calls.find(c => c.action === 'save').config.models['dashscope_cn:qwen-flash'];
    expect(m).toEqual({ provider: 'dashscope_cn', name: 'qwen-flash', enabled: true, context_tokens: 1000000, max_output_tokens: 32768, json_mode: false, json_needs_keyword: true, stream: true, expect_response_model: null, price: { version: 1, input: 150000, output: 1500000 } });
  });
  it('falls back to built-in suggestions when the list cannot be fetched and still accepts a custom name', async () => {
    await render();
    mockFetch(b => (b.action === 'list_models' ? Response.json({ ok: false, code: 'LLM_HTTP_404', class: 'bad_request' }) : null));
    await expandProvider('deepseek');
    await click(byLabel('deepseek 刷新模型列表')); await flush();
    expect(host.textContent).toContain('该供应商不支持列表接口');
    expect(host.textContent).toContain('内置建议');
    expect(byLabel('deepseek 选择 deepseek-chat')).not.toBeNull();
    expect(byLabel('deepseek 选择 deepseek-reasoner')).not.toBeNull();
    await setValue(byLabel('deepseek 自定义模型名'), 'deepseek-v4-preview');
    await click(button('添加模型'));
    const row = $('[data-model="deepseek:deepseek-v4-preview"]');
    expect(row.textContent).toContain('默认值，未核对');
    expect(row.textContent).toContain('未填价格');
    await saveClick();
    expect(calls.find(c => c.action === 'save').config.models['deepseek:deepseek-v4-preview']).toMatchObject({ provider: 'deepseek', name: 'deepseek-v4-preview', context_tokens: 128000, max_output_tokens: 8192, stream: false, expect_response_model: null, price: { version: 1, input: null, output: null } });
  });
  it('edits output limit and expected response model of saved models and saves them', async () => {
    await render();
    await expandProvider('dashscope_cn'); await expandModel('dashscope_cn:qwen-flash');
    await setValue(byLabel('dashscope_cn:qwen-flash 输出上限'), '4096');
    await setValue(byLabel('dashscope_cn:qwen-flash 返回模型'), 'qwen-flash');
    await saveClick();
    expect(calls.find(c => c.action === 'save').config.models['dashscope_cn:qwen-flash']).toMatchObject({ max_output_tokens: 4096, expect_response_model: 'qwen-flash', enabled: true });
  });
  it('a model without a price is saveable, cannot be tested, is greyed in task selectors and flagged in red', async () => {
    loadBody.config.models['dashscope_cn:qwen-flash'].price = { version: 1, input: null, output: null };
    await render();
    await expandProvider('dashscope_cn');
    const row = $('[data-model="dashscope_cn:qwen-flash"]');
    expect(row.querySelector('[data-price-missing]').textContent).toContain('未填价格：调用会被预算准入拒绝');
    expect([...row.querySelectorAll('button')].find(b => b.textContent === '测试调用').disabled).toBe(true);
    expect(row.textContent).toContain('预算准入');
    const o = option('polish 模型 1', 'dashscope_cn:qwen-flash');
    expect(o.disabled).toBe(true); expect(o.textContent).toContain('缺价格');
    expect($('[data-task="polish"] [data-task-problem]').textContent).toContain('缺价格');
    await saveClick();
    expect(calls.find(c => c.action === 'save').config.models['dashscope_cn:qwen-flash'].price).toEqual({ version: 1, input: null, output: null });
  });
  it('refuses to remove a model a task still uses and names the tasks', async () => {
    await render();
    await expandProvider('dashscope_cn');
    await click(byLabel('dashscope_cn:qwen-flash 移除'));
    expect(host.textContent).toContain('正被任务 polish 使用');
    expect($('[data-model="dashscope_cn:qwen-flash"]')).not.toBeNull();
    await click(byLabel('dashscope_cn:qwen-turbo 停用'));
    await saveClick();
    expect(calls.find(c => c.action === 'save').config.models['dashscope_cn:qwen-turbo'].enabled).toBe(false);
  });
});

describe('LlmSettings — test calls against saved configuration', () => {
  const testRow = id => $(`[data-model="${id}"]`);
  const testButton = id => [...testRow(id).querySelectorAll('button')].find(b => b.textContent === '测试调用');
  it('sends expected_version and shows class and HTTP status of a failed test', async () => {
    await render();
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: false, code: 'LLM_ALL_FAILED', class: 'auth', last_code: 'LLM_HTTP_401', config_version: 7 }, { status: 502 }) : null));
    await expandProvider('dashscope_cn');
    await click(testButton('dashscope_cn:qwen-flash')); await flush();
    expect(calls.find(c => c.action === 'test')).toEqual({ action: 'test', model_id: 'dashscope_cn:qwen-flash', expected_version: 7 });
    const result = testRow('dashscope_cn:qwen-flash').querySelector('[data-test-result]');
    expect(result.textContent).toContain('密钥被拒绝');
    expect(result.textContent).toContain('HTTP 401');
    expect(result.querySelector('button')).toBeNull(); // no adopt button without a mismatch
  });
  it('disables testing for new and edited models and clears an old result on edit', async () => {
    await render();
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: true, config_version: 7, model: 'qwen-flash', latency_ms: 300, usage: { input: 5, output: 3 }, cost_micro_cny: 11 }) : null));
    await expandProvider('dashscope_cn');
    await click(testButton('dashscope_cn:qwen-flash')); await flush();
    expect(testRow('dashscope_cn:qwen-flash').querySelector('[data-test-result]').textContent).toContain('qwen-flash · 300 ms · 5/3 tokens');
    await expandModel('dashscope_cn:qwen-flash');
    await setValue(byLabel('dashscope_cn:qwen-flash 上下文'), '64000');
    expect(testRow('dashscope_cn:qwen-flash').querySelector('[data-test-result]')).toBeNull();
    expect(testButton('dashscope_cn:qwen-flash').disabled).toBe(true);
    expect(testRow('dashscope_cn:qwen-flash').textContent).toContain('有未保存改动，保存后再测');
    await setValue(byLabel('dashscope_cn 自定义模型名'), 'qwen-max');
    await click(button('添加模型'));
    expect(testButton('dashscope_cn:qwen-max').disabled).toBe(true);
    expect(testRow('dashscope_cn:qwen-max').textContent).toContain('保存后可测试');
  });
  it.each(['edit', 'save', 'reload'])('discards an in-flight test response that lands after %s', async how => {
    await render();
    let release; const pending = new Promise(r => { release = r; });
    mockFetch(async b => { if (b.action !== 'test') return null; await pending; return Response.json({ ok: true, config_version: 7, model: 'qwen-flash', latency_ms: 1, usage: { input: 1, output: 1 }, cost_micro_cny: 1 }); });
    await expandProvider('dashscope_cn');
    await click(testButton('dashscope_cn:qwen-flash'));
    expect(testRow('dashscope_cn:qwen-flash').textContent).toContain('测试中…');
    if (how === 'edit') { await expandModel('dashscope_cn:qwen-flash'); await setValue(byLabel('dashscope_cn:qwen-flash 上下文'), '64000'); }
    if (how === 'save') { loadBody = { ...baseBody(), version: 8 }; await saveClick(); }
    if (how === 'reload') { await click(button('重新加载')); await flush(); }
    release(); await flush();
    expect($('[data-test-result]')).toBeNull();
    expect(host.textContent).not.toContain('1 ms');
  });
  it('an unpriced model already selected by a task warns about admission, not about a rejected save (validate.js accepts it)', async () => {
    loadBody = baseBody(); loadBody.config.models['dashscope_cn:qwen-flash'].price = { version: 1, input: null, output: null };
    await render();
    const warning = [...host.querySelectorAll('[data-task-problem]')].find(p => p.textContent.includes('dashscope_cn:qwen-flash'));
    expect(warning.textContent).toContain('缺价格');
    expect(warning.textContent).toContain('预算准入');
    expect(warning.textContent).not.toContain('保存会被拒绝');
  });
  it('locks editing while a manual reload is pending and discards a superseded reload response (Codex code r3)', async () => {
    await render();
    const pending = [];
    mockFetch(b => (b.action === 'load' ? new Promise(r => pending.push(r)) : null));
    await click(button('重新加载'));
    expect(host.querySelector('fieldset').disabled).toBe(true);
    expect(button('重新加载').disabled).toBe(true);   // the lock also prevents a second, superseding reload
    await setValue(byLabel('polish 温度'), '1.5').catch(() => {});
    pending[0](Response.json({ ...baseBody(), version: 9 })); await flush();
    expect(host.textContent).toContain('当前版本 9');
    expect(host.querySelector('fieldset').disabled).toBe(false);
    expect(byLabel('polish 温度').value).not.toBe('1.5');   // nothing typed during the lock survives into the fresh draft
  });
  it('explains the hourly test quota and shows the remaining count (owner hit the limit 2026-10-18)', async () => {
    await render();
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: false, code: 'LLM_TEST_RATE_LIMITED', limit: 60 }, { status: 429 }) : null));
    await expandProvider('openai');
    await click(testButton('openai:gpt-4o-mini')); await flush();
    expect(testRow('openai:gpt-4o-mini').textContent).toContain('测试调用次数已用完');
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: true, config_version: 7, tests_remaining: 41, tests_limit: 60, model: 'gpt-4o-mini', response_model: 'gpt-4o-mini', latency_ms: 9, usage: { input: 1, output: 1 }, cost_micro_cny: 1 }) : null));
    await click(testButton('openai:gpt-4o-mini')); await flush();
    expect(testRow('openai:gpt-4o-mini').textContent).toContain('本小时还可测试 41 次');
  });
  it('keeps a sticky save bar that counts unsaved changes, so the save button is never off-screen (owner feedback 2026-10-18)', async () => {
    await render();
    const bar = host.querySelector('[data-save-bar]');
    expect(bar.style.position).toBe('sticky');
    expect(bar.textContent).toContain('没有未保存的改动');
    expect(button('放弃修改').disabled).toBe(true);
    await expandProvider('dashscope_cn'); await expandModel('dashscope_cn:qwen-flash');
    await act(async () => { const cb = byLabel('dashscope_cn:qwen-flash stream'); cb.click(); });
    expect(host.querySelector('[data-save-bar]').textContent).toContain('1 处未保存的改动');
    expect(button('放弃修改').disabled).toBe(false);
    await setValue(byLabel('polish 温度'), '0.9');
    expect(host.querySelector('[data-save-bar]').textContent).toContain('2 处未保存的改动');
    await saveClick();
    expect(host.querySelector('[data-save-bar]').textContent).toContain('没有未保存的改动');
  });
  it('an invalid price typed into a field counts as unsaved so it can be discarded (Codex r1)', async () => {
    await render();
    await expandProvider('dashscope_cn'); await expandModel('dashscope_cn:qwen-flash');
    await setValue(byLabel('dashscope_cn:qwen-flash input 价格'), 'abc');
    expect(host.querySelector('[data-save-bar]').textContent).toContain('1 处未保存的改动');
    expect(button('放弃修改').disabled).toBe(false);
    await click(button('放弃修改'));
    expect(host.querySelector('[data-save-bar]').textContent).toContain('没有未保存的改动');
    expect(byLabel('dashscope_cn:qwen-flash input 价格').getAttribute('aria-invalid')).not.toBe('true');
  });
  it('a successful test on a model without an expected name also offers to adopt the echoed name (Codex code r1)', async () => {
    await render();
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: true, config_version: 7, model: 'gpt-4o-mini', response_model: 'gpt-4o-mini-2024-07-18', latency_ms: 9, usage: { input: 1, output: 1 }, cost_micro_cny: 1 }) : null));
    await expandProvider('openai');
    await click(testButton('openai:gpt-4o-mini')); await flush();
    const adopt = [...testRow('openai:gpt-4o-mini').querySelectorAll('button')].find(b => b.textContent.includes('采用返回名'));
    expect(adopt.textContent).toContain('gpt-4o-mini-2024-07-18');
    await click(adopt);
    await expandModel('openai:gpt-4o-mini');
    expect(byLabel('openai:gpt-4o-mini 返回模型').value).toBe('gpt-4o-mini-2024-07-18');
    // Already matching: no adopt button on success.
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: true, config_version: 7, model: 'x', response_model: 'gpt-4o-mini-2024-07-18', latency_ms: 9, usage: { input: 1, output: 1 }, cost_micro_cny: 1 }) : null));
    await click(testButton('openai:gpt-4o-mini-2024-07-18')); await flush();
    expect([...testRow('openai:gpt-4o-mini-2024-07-18').querySelectorAll('button')].some(b => b.textContent.includes('采用返回名'))).toBe(false);
  });
  it('offers to adopt the echoed model name after a mismatch failure, which then needs a save before retesting', async () => {
    await render();
    mockFetch(b => (b.action === 'test' ? Response.json({ ok: false, code: 'LLM_ALL_FAILED', class: 'bad_request', last_code: 'LLM_MODEL_MISMATCH', response_model: 'gpt-4o-mini-2024-07-18', config_version: 7 }, { status: 502 }) : null));
    await expandProvider('openai');
    await click(testButton('openai:gpt-4o-mini')); await flush();
    const adopt = [...testRow('openai:gpt-4o-mini').querySelectorAll('button')].find(b => b.textContent.includes('采用返回名'));
    expect(adopt.textContent).toContain('gpt-4o-mini-2024-07-18');
    await click(adopt);
    await expandModel('openai:gpt-4o-mini');
    expect(byLabel('openai:gpt-4o-mini 返回模型').value).toBe('gpt-4o-mini-2024-07-18');
    expect(testButton('openai:gpt-4o-mini').disabled).toBe(true);
    expect(option('digest 模型 1', 'openai:gpt-4o-mini').disabled).toBe(false);
    await saveClick();
    expect(calls.find(c => c.action === 'save').config.models['openai:gpt-4o-mini'].expect_response_model).toBe('gpt-4o-mini-2024-07-18');
  });
});

describe('LlmSettings — saving, prices, errors', () => {
  it('shows a retryable error when loading fails at the transport level', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    await render();
    expect(host.textContent).toContain('网络错误');
    mockFetch();
    await click(button('重试')); await flush();
    expect($('[data-task="polish"]')).not.toBeNull();
  });
  it('locks editing while a save is in flight so later edits cannot be discarded', async () => {
    await render();
    let release; const pending = new Promise(r => { release = r; });
    mockFetch(async b => { if (b.action !== 'save') return null; await pending; return Response.json({ ok: true, version: 8 }); });
    await click(button('保存'));
    expect($('fieldset').disabled).toBe(true);
    release(); await flush();
    expect($('fieldset').disabled).toBe(false);
    expect(host.textContent).toContain('已保存为版本 8');
  });
  it('reports a failed save that returns non-JSON instead of hanging', async () => {
    await render();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>504</html>', { status: 504 })));
    await saveClick();
    expect(host.textContent).toContain('网络错误');
    expect($('fieldset').disabled).toBe(false);
  });
  it('lists server-side validation details on a rejected save', async () => {
    await render();
    mockFetch(b => (b.action === 'save' ? Response.json({ ok: false, code: 'LLM_CONFIG_INVALID', details: ['tasks.digest.models'] }, { status: 422 }) : null));
    await saveClick();
    expect($('[role="alert"]').textContent).toContain('tasks.digest.models');
  });
  it.each([['用量', 'usage'], ['历史', 'history']])('shows an error with retry when %s cannot be loaded, never an empty result', async (label, action) => {
    await render();
    mockFetch(b => (b.action === action ? Response.json({ ok: false, code: 'LLM_ADMIN_UNAVAILABLE' }, { status: 503 }) : null));
    await click(button(label)); await flush();
    expect(host.textContent).toContain('加载失败');
    expect($('table')).toBeNull();
    expect(button('重试')).not.toBeUndefined();
  });
  it('renders usage rows once loaded', async () => {
    await render();
    mockFetch(b => (b.action === 'usage' ? Response.json({ ok: true, rows: [{ task: 'polish', provider_id: 'dashscope_cn', model: 'qwen-flash', calls: 3, attempts: 3, failures: 0, fallbacks: 0, cost_micro_cny: 1234, unknown_cost: 0, errors: {} }] }) : null));
    await click(button('用量')); await flush();
    expect($('table').textContent).toContain('dashscope_cn:qwen-flash');
    expect(calls.find(c => c.action === 'usage')).toEqual({ action: 'usage', days: 7 });
  });
  it('takes prices in yuan per million tokens and stores integer micro-yuan', async () => {
    await render();
    await expandProvider('dashscope_cn'); await expandModel('dashscope_cn:qwen-flash');
    await setValue(byLabel('dashscope_cn:qwen-flash input 价格'), '0.2');
    await setValue(byLabel('dashscope_cn:qwen-flash output 价格'), '2');
    expect(host.textContent).toContain('元/百万');
    await saveClick();
    expect(calls.find(c => c.action === 'save').config.models['dashscope_cn:qwen-flash'].price).toEqual({ version: 2, input: 200000, output: 2000000 });
  });
  it.each(['-1', '0.1234567', 'abc'])('blocks saving while a price field holds invalid text (%s)', async text => {
    await render();
    await expandProvider('dashscope_cn'); await expandModel('dashscope_cn:qwen-flash');
    const input = byLabel('dashscope_cn:qwen-flash input 价格');
    await setValue(input, text);
    await saveClick();
    expect(calls.some(c => c.action === 'save')).toBe(false);
    expect(host.textContent).toContain('价格格式无效');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
  it('accepts a leading-dot price like .2', async () => {
    await render();
    await expandProvider('dashscope_cn'); await expandModel('dashscope_cn:qwen-flash');
    await setValue(byLabel('dashscope_cn:qwen-flash input 价格'), '.2');
    await saveClick();
    expect(calls.find(c => c.action === 'save').config.models['dashscope_cn:qwen-flash'].price.input).toBe(200000);
  });
});

describe('Brain analysis model (item 10)', () => {
  it('shows the cloud Brain model read-only, with how it is switched', async () => {
    loadBody.brain = { model: 'deepseek-v4-pro', reported: true, reported_at: '2026-10-08T12:00:00Z' };
    await render();
    const note = $('[data-brain-model]');
    expect(note.textContent).toContain('deepseek-v4-pro');
    expect(note.textContent).toMatch(/Brain 主机/);
    expect(note.querySelector('select, input')).toBeNull();
  });
  it('says when Brain has not reported a model yet', async () => {
    loadBody.brain = { model: 'deepseek-flash', reported: false, reported_at: null };
    await render();
    expect($('[data-brain-model]').textContent).toMatch(/尚未上报/);
  });
});

describe('LlmSettings — unified settings page header (design 2026-10-18 §2)', () => {
  it('renders the shared header with back → /settings, breadcrumb, version + reload in the right slot, and a two-item segmented nav', async () => {
    await render();
    const header = $('header.pa-settings-head');
    expect(header).not.toBeNull();
    expect(header.querySelector('h1').textContent).toBe('大语言模型');
    expect(host.querySelector('h1').textContent).not.toContain('大语言模型配置');
    const back = header.querySelector('a[href="/settings"]');
    expect(back.getAttribute('aria-label')).toBe('返回设置');
    expect(header.textContent).toContain('设置 › 知识与模型');
    expect(header.querySelector('.pa-settings-head-right').textContent).toContain('当前版本 7');
    expect(header.querySelector('.pa-settings-head-right button').textContent).toBe('重新加载');
    const segments = [...host.querySelectorAll('nav.pa-settings-segments a')];
    expect(segments.map(a => [a.getAttribute('href'), a.textContent])).toEqual([['#providers', '供应商与模型'], ['#tasks', '任务']]);
    expect($('#providers')).not.toBeNull();
    expect($('#tasks')).not.toBeNull();
    expect($('#tasks').textContent).toContain('③ 任务');
    expect($('#models')).toBeNull(); // no separate "models" anchor: provider cards contain their models (audit r1-3)
  });
});
