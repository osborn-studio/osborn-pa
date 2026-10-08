// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LlmSettings from '../components/settings/LlmSettings.jsx';
import { SEED } from '../app/api/lib/llm/seed.js';
import { TASKS } from '../app/api/lib/llm/tasks.js';

const loadBody = { ok: true, version: 7, config: structuredClone(SEED), tasks: TASKS, providers: [{ id: 'openai', base: 'https://api.openai.com/v1', key_names: ['OPENAI_API_KEY'], configured: true }, { id: 'dashscope_cn', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', key_names: ['DASHSCOPE_TEXT_API_KEY'], configured: true }, { id: 'deepseek', base: 'https://api.deepseek.com', key_names: ['DEEPSEEK_API_KEY'], configured: false }] };
let calls, root, host;
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => { const b = JSON.parse(init.body); calls.push(b); return Response.json(b.action === 'load' ? loadBody : b.action === 'save' ? { ok: true, version: 8 } : { ok: true, versions: [], rows: [] }); }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const setValue = async (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
describe('LlmSettings', () => {
  it('shows each task with its primary model and never fires a test call on its own', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    expect(host.textContent).toContain('polish');
    expect(host.querySelector('select[aria-label="polish 模型 1"]').value).toBe('dashscope_cn:qwen-flash');
    expect(calls.some(c => c.action === 'test')).toBe(false);
  });
  it('warns about artifact tasks and saves with expected_version', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    expect(host.textContent).toContain('已有译文与摘要不再显示');
    await setValue(host.querySelector('input[aria-label="polish 温度"]'), '0.1');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '保存').click()); await flush();
    const save = calls.find(c => c.action === 'save');
    expect(save).toMatchObject({ expected_version: 7 });
    expect(save.config.tasks.polish.temperature).toBe(0.1);
  });
  it('adds a model and edits its output limit and expected response model', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '模型').click());
    await setValue(host.querySelector('input[aria-label="新模型名"]'), 'qwen-plus');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '添加模型').click());
    await setValue(host.querySelector('input[aria-label="dashscope_cn:qwen-plus 输出上限"]'), '4096');
    await setValue(host.querySelector('input[aria-label="dashscope_cn:qwen-flash 返回模型"]'), 'qwen-flash');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '保存').click()); await flush();
    const cfg = calls.find(c => c.action === 'save').config;
    expect(cfg.models['dashscope_cn:qwen-plus']).toMatchObject({ provider: 'dashscope_cn', name: 'qwen-plus', max_output_tokens: 4096, enabled: true });
    expect(cfg.models['dashscope_cn:qwen-flash'].expect_response_model).toBe('qwen-flash');
  });
  it('shows a retryable error when loading fails at the transport level', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    await act(async () => root.render(<LlmSettings />)); await flush();
    expect(host.textContent).toContain('网络错误');
    vi.stubGlobal('fetch', vi.fn(async (url, init) => Response.json(loadBody)));
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '重试').click()); await flush();
    expect(host.textContent).toContain('polish');
  });
  it('locks editing while a save is in flight so later edits cannot be discarded', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    let release; const pending = new Promise(r => { release = r; });
    vi.stubGlobal('fetch', vi.fn(async (url, init) => { const b = JSON.parse(init.body); if (b.action === 'save') { await pending; return Response.json({ ok: true, version: 8 }); } return Response.json(loadBody); }));
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '保存').click());
    expect(host.querySelector('fieldset').disabled).toBe(true);
    release(); await flush();
    expect(host.querySelector('fieldset').disabled).toBe(false);
  });
  it('reports a failed save that returns non-JSON instead of hanging', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>504</html>', { status: 504 })));
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '保存').click()); await flush();
    expect(host.textContent).toContain('网络错误');
    expect(host.querySelector('fieldset').disabled).toBe(false);
  });
  it.each([['用量', 'usage'], ['历史', 'history']])('shows an error with retry when %s cannot be loaded, never an empty result', async (label, action) => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    vi.stubGlobal('fetch', vi.fn(async (url, init) => { const b = JSON.parse(init.body); return b.action === action ? Response.json({ ok: false, code: 'LLM_ADMIN_UNAVAILABLE' }, { status: 503 }) : Response.json(loadBody); }));
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === label).click()); await flush();
    expect(host.textContent).toContain('加载失败');
    expect(host.querySelector('table')).toBeNull();
    expect([...host.querySelectorAll('button')].some(b => b.textContent === '重试')).toBe(true);
  });
  it('takes prices in yuan per million tokens and stores integer micro-yuan', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '模型').click());
    await setValue(host.querySelector('input[aria-label="dashscope_cn:qwen-flash input 价格"]'), '0.2');
    await setValue(host.querySelector('input[aria-label="dashscope_cn:qwen-flash output 价格"]'), '2');
    expect(host.textContent).toContain('元/百万');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '保存').click()); await flush();
    expect(calls.find(c => c.action === 'save').config.models['dashscope_cn:qwen-flash'].price).toEqual({ version: 2, input: 200000, output: 2000000 });
  });
  it('suggests known model names for the selected provider, including DeepSeek', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '模型').click());
    const select = host.querySelector('select[aria-label="新模型供应商"]');
    await act(async () => { select.value = 'deepseek'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    const list = host.querySelector(`datalist#${host.querySelector('input[aria-label="新模型名"]').getAttribute('list')}`);
    expect([...list.querySelectorAll('option')].map(o => o.value)).toEqual(expect.arrayContaining(['deepseek-chat', 'deepseek-reasoner']));
  });
  it.each(['-1', '0.1234567', 'abc'])('blocks saving while a price field holds invalid text (%s)', async text => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '模型').click());
    const input = host.querySelector('input[aria-label="dashscope_cn:qwen-flash input 价格"]');
    await setValue(input, text);
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '保存').click()); await flush();
    expect(calls.some(c => c.action === 'save')).toBe(false);
    expect(host.textContent).toContain('价格格式无效');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
  it('accepts a leading-dot price like .2', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '模型').click());
    await setValue(host.querySelector('input[aria-label="dashscope_cn:qwen-flash input 价格"]'), '.2');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '保存').click()); await flush();
    expect(calls.find(c => c.action === 'save').config.models['dashscope_cn:qwen-flash'].price.input).toBe(200000);
  });
  it('shows the class and HTTP status of a failed test call', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '模型').click());
    vi.stubGlobal('fetch', vi.fn(async (url, init) => (JSON.parse(init.body).action === 'test' ? Response.json({ ok: false, code: 'LLM_ALL_FAILED', class: 'auth', last_code: 'LLM_HTTP_401' }, { status: 502 }) : Response.json(loadBody))));
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '测试调用').click()); await flush();
    expect(host.textContent).toContain('密钥被拒绝');
    expect(host.textContent).toContain('HTTP 401');
  });
  it('labels the three model slots as primary, fallback 1 and fallback 2', async () => {
    await act(async () => root.render(<LlmSettings />)); await flush();
    const cell = host.querySelector('select[aria-label="polish 模型 1"]').closest('td');
    expect([...cell.querySelectorAll('label')].map(l => l.firstChild.textContent)).toEqual(['首选', '回退1', '回退2']);
    const artifactCell = host.querySelector('select[aria-label="digest 模型 1"]').closest('td');
    expect([...artifactCell.querySelectorAll('label')].map(l => l.firstChild.textContent)).toEqual(['唯一模型']);
  });
});


describe('Brain analysis model (item 10)', () => {
  it('shows the cloud Brain model read-only, with how it is switched', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...loadBody, brain: { model: 'deepseek-v4-pro', reported: true, reported_at: '2026-10-08T12:00:00Z' } })));
    await act(async () => root.render(<LlmSettings />)); await flush();
    const note = host.querySelector('[data-brain-model]');
    expect(note.textContent).toContain('deepseek-v4-pro');
    expect(note.textContent).toMatch(/Brain 主机/);
    expect(note.querySelector('select, input')).toBeNull();
  });
  it('says when Brain has not reported a model yet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...loadBody, brain: { model: 'deepseek-flash', reported: false, reported_at: null } })));
    await act(async () => root.render(<LlmSettings />)); await flush();
    expect(host.querySelector('[data-brain-model]').textContent).toMatch(/尚未上报/);
  });
});
