# PA 可配置大语言模型（第一阶段）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 owner 在 `/settings/llm` 为 PA 的 12 类文字任务切换模型（润色默认 `qwen-flash`），所有线上文字 LLM 调用经同一客户端。

**Architecture:** 代码固定的供应商目录（密钥绑定地址）+ 数据库里只追加的配置版本（模型、任务）+ 统一客户端（请求级快照、错误分类回退、总截止时间、用量批量记录）。翻译与摘要沿用 recipe 契约，契约由快照与协议适配后的实际请求生成。

**Tech Stack:** Next.js 16（App Router，`after()`）、Supabase PostgreSQL（`SECURITY DEFINER` RPC）、Vitest、本地一次性 PostgreSQL（127.0.0.1:55439）。

**设计依据：** `docs/superpowers/specs/2026-09-29-pa-llm-config-design.md`（已批准，osborn-pa #86）。

**审计与验证：** 每个工作包完成后跑全量验证，再用 Codex CLI 审计直到无 P1/P2：

```bash
codex review --base origin/main -c 'model="gpt-6-astra"' -c 'sandbox_mode="read-only"' -c 'model_reasoning_effort="medium"' --enable web_search_cached < /dev/null
```

**与设计的两处实现取舍（不改变行为契约）：**
1. `llm.js` 保留 `callLLM` / `chatCompletion` 两个适配函数，但**必须带 `task`**，内部走新客户端；这样调用点返回值语义不变，改动最小。缺 `task` 直接抛错，不存在旁路。
2. 用量保留期清理并入已有每日 cron `/api/life-horizon/retention`（新增 RPC `llm_usage_retention`），不新增 cron 条目。
3. 用量“一次批量写入”的范围是**一个逻辑操作**：路由内的多次调用（翻译各批、`understand` 的分类 + 语义匹配）显式共用一个记录器，写一次；
   互不相关的单次调用各写一次。Next.js 不公开请求级上下文，自动跨模块合并需要改造所有路由入口，第一阶段不做。

---

## 工作包与文件

三个工作包，各自一个 PR，按顺序合并（L2 依赖 L1，L3 依赖 L1）。每个包都能独立测试，合并后线上行为：L1 无变化（新代码未被调用）；L2 切换全部调用点，润色改走 `qwen-flash`；L3 提供后台页面。

**L1 — 核心与数据库**（分支 `codex/llm-config-core`）

| 文件 | 职责 |
|---|---|
| `apps/web/app/api/lib/llm/errors.js` | `LLMError`、错误类别、HTTP 状态到类别 |
| `apps/web/app/api/lib/llm/providers.js` | 供应商目录（地址 + 密钥变量），请求构造与响应解析（OpenAI 兼容 / Gemini） |
| `apps/web/app/api/lib/llm/tasks.js` | 任务目录（输出模式、拒答判定、是否产物、上限）——代码常量 |
| `apps/web/app/api/lib/llm/seed.js` | 首个配置版本（复现现状，润色改 `qwen-flash`） |
| `apps/web/app/api/lib/llm/validate.js` | 整份配置校验，返回深冻结配置 |
| `apps/web/app/api/lib/llm/config.js` | 读取、30 秒缓存、last-known-good 15 分钟、故障策略 |
| `apps/web/app/api/lib/llm/adapt.js` | 纯函数：适配后的系统提示词与请求参数（契约与请求共用） |
| `apps/web/app/api/lib/llm/usage.js` | 请求级用量记录器，`after()` 一次批量写入 |
| `apps/web/app/api/lib/llm/client.js` | `resolveTask`、`complete`、`testModel` |
| `supabase/migrations/20260929120000_llm_config.sql` / `supabase/rollbacks/…` | `llm_private` schema、表、RPC、首个版本 |
| `apps/web/scripts/test-llm-config-db.mjs` | 本地 PostgreSQL 测试 |
| `apps/web/__tests__/setup/llm-config.js` + `apps/web/vitest.config.js` | 测试环境使用内置配置 |
| `apps/web/__tests__/llm-*.test.js` | 单元测试 |

**L2 — 调用点迁移**（分支 `codex/llm-config-callsites`）：`lib/llm.js`、`journal`、`classify.js`、`understand`、`prompt-kit understand-rules.js`、`knowledge-briefing`、`grain-extract.js`、`portal-translate`、`reschedule`、`voice-command`、`knowledge-translate` + `translation-artifacts.js`、`knowledge-digest-article` + `digest-artifacts.js`，以及对应测试。

**L3 — 后台接口与页面**（分支 `codex/llm-config-admin`）：`lib/llm/admin.js`、`app/api/llm-config/route.js`、`app/settings/llm/page.jsx`、`components/settings/LlmSettings.jsx`、`app/api/life-horizon/retention/route.js`、测试与浏览器脚本。

---

## 工作包 L1：核心与数据库

准备（一次）：

```bash
mount | grep -q AIMATE_WORK || echo "SSD NOT MOUNTED — stop"
cd /Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA-m5
git fetch origin && git switch -c codex/llm-config-core origin/main
cd apps/web && npm ci
```

### Task L1.1：错误类别

**Files:** Create `apps/web/app/api/lib/llm/errors.js`；Test `apps/web/__tests__/llm-errors.test.js`

- [ ] **Step 1: 写失败测试**

```js
import { describe, it, expect } from 'vitest';
import { LLMError, httpClass, FALLBACK_CLASSES, ERROR_CLASSES } from '../app/api/lib/llm/errors.js';

describe('llm errors', () => {
  it('maps HTTP status to a sanitized class', () => {
    expect(httpClass(429)).toBe('rate_limited');
    expect(httpClass(503)).toBe('server_error');
    expect(httpClass(401)).toBe('auth');
    expect(httpClass(403)).toBe('auth');
    expect(httpClass(400)).toBe('bad_request');
  });
  it('never falls back on abort, refusal or config errors', () => {
    for (const c of ['aborted', 'refused', 'config']) expect(FALLBACK_CLASSES.has(c)).toBe(false);
    for (const c of ['rate_limited', 'server_error', 'timeout', 'network', 'invalid_output', 'truncated', 'auth', 'bad_request']) expect(FALLBACK_CLASSES.has(c)).toBe(true);
  });
  it('carries code, class and status only', () => {
    const e = new LLMError('LLM_ALL_FAILED', 'server_error', 502);
    expect([e.message, e.code, e.cls, e.status]).toEqual(['LLM_ALL_FAILED', 'LLM_ALL_FAILED', 'server_error', 502]);
    expect(ERROR_CLASSES).toContain(e.cls);
  });
});
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run __tests__/llm-errors.test.js` → FAIL（模块不存在）
- [ ] **Step 3: 实现**

```js
// Sanitized LLM failure classes (design §6). Upstream response text is never carried.
export const ERROR_CLASSES = Object.freeze(['aborted', 'rate_limited', 'server_error', 'timeout', 'network',
  'invalid_output', 'truncated', 'refused', 'auth', 'bad_request', 'config']);
export const FALLBACK_CLASSES = new Set(['rate_limited', 'server_error', 'timeout', 'network',
  'invalid_output', 'truncated', 'auth', 'bad_request']);
export class LLMError extends Error {
  constructor(code, cls = 'config', status = 503, extra = {}) {
    super(code);
    this.code = code; this.cls = cls; this.status = status;
    Object.assign(this, extra);
  }
}
export function httpClass(status) {
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  if (status === 401 || status === 403) return 'auth';
  return 'bad_request';
}
```

- [ ] **Step 4: 运行确认通过**：同上 → PASS
- [ ] **Step 5: Commit**：`git add apps/web/app/api/lib/llm/errors.js apps/web/__tests__/llm-errors.test.js && git commit -m "feat(llm): sanitized error classes"`

### Task L1.2：供应商目录与协议适配

**Files:** Create `apps/web/app/api/lib/llm/providers.js`；Test `apps/web/__tests__/llm-providers.test.js`

- [ ] **Step 1: 写失败测试**

```js
import { describe, it, expect } from 'vitest';
import { PROVIDERS, providerKey, buildRequest, parseResponse } from '../app/api/lib/llm/providers.js';

const env = { OPENAI_API_KEY: 'sk-o', DASHSCOPE_API_KEY: 'ds-a', JINA_API_KEY: 'j' };
describe('provider catalog', () => {
  it('binds each key variable to one fixed https endpoint', () => {
    expect(Object.keys(PROVIDERS).sort()).toEqual(['dashscope_cn', 'dashscope_us', 'deepseek', 'gemini', 'openai']);
    for (const p of Object.values(PROVIDERS)) {
      expect(p.base).toMatch(/^https:\/\/[a-z0-9.-]+(\/[a-z0-9./-]*)?$/);
      for (const k of p.keys) expect(k).toMatch(/_API_KEY$/);
    }
    expect(Object.isFrozen(PROVIDERS.openai)).toBe(true);
  });
  it('takes the first configured variable and never an unlisted one', () => {
    expect(providerKey('dashscope_cn', env)).toEqual({ name: 'DASHSCOPE_API_KEY', value: 'ds-a' });
    expect(providerKey('dashscope_cn', { ...env, DASHSCOPE_TEXT_API_KEY: 'ds-t' }).name).toBe('DASHSCOPE_TEXT_API_KEY');
    expect(providerKey('deepseek', env)).toBeNull();
    expect(providerKey('nope', env)).toBeNull();
  });
  it('builds an OpenAI-compatible request to the catalog URL without following redirects', () => {
    const { url, init } = buildRequest('openai', 'gpt-4o-mini', [{ role: 'user', content: 'hi' }], { max_tokens: 5, temperature: 0 }, { name: 'OPENAI_API_KEY', value: 'sk-o' });
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.redirect).toBe('error');
    expect(init.headers.Authorization).toBe('Bearer sk-o');
    expect(JSON.parse(init.body)).toEqual({ model: 'gpt-4o-mini', max_tokens: 5, temperature: 0, messages: [{ role: 'user', content: 'hi' }] });
  });
  it('sends the Gemini key in a header, never the URL', () => {
    const { url, init } = buildRequest('gemini', 'gemini-2.0-flash', [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], { max_tokens: 9, temperature: 0 }, { name: 'GEMINI_API_KEY', value: 'g' });
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent');
    expect(url).not.toContain('key=');
    expect(init.headers['x-goog-api-key']).toBe('g');
    expect(JSON.parse(init.body)).toEqual({ system_instruction: { parts: [{ text: 's' }] }, contents: [{ role: 'user', parts: [{ text: 'u' }] }], generationConfig: { maxOutputTokens: 9, temperature: 0 } });
  });
  it('parses OpenAI and Gemini envelopes into one shape; unknown usage is null', () => {
    expect(parseResponse('openai_compatible', { model: 'm1', choices: [{ finish_reason: 'stop', message: { content: ' x ' } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }))
      .toEqual({ text: ' x ', finish: 'stop', responseModel: 'm1', inputTokens: 3, outputTokens: 4, refusal: false });
    expect(parseResponse('openai_compatible', { model: 'm1', choices: [{ finish_reason: 'length', message: { content: 'x' } }] }))
      .toMatchObject({ finish: 'length', inputTokens: null, outputTokens: null });
    expect(parseResponse('gemini', { modelVersion: 'g1', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'y' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 } }))
      .toEqual({ text: 'y', finish: 'stop', responseModel: 'g1', inputTokens: 1, outputTokens: 2, refusal: false });
    expect(() => parseResponse('openai_compatible', { choices: [] })).toThrow('LLM_INVALID_ENVELOPE');
  });
});
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run __tests__/llm-providers.test.js` → FAIL
- [ ] **Step 3: 实现**

```js
import { LLMError } from './errors.js';
// Deployment-controlled catalog (design §5). A key is only ever sent to the endpoint it is
// bound to here; the editable configuration can name a provider id, never a URL or variable.
const entry = (protocol, base, keys) => Object.freeze({ protocol, base, keys: Object.freeze(keys) });
export const PROVIDERS = Object.freeze({
  dashscope_cn: entry('openai_compatible', 'https://dashscope.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_TEXT_API_KEY', 'DASHSCOPE_API_KEY']),
  dashscope_us: entry('openai_compatible', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1', ['DASHSCOPE_API_KEY']),
  openai: entry('openai_compatible', 'https://api.openai.com/v1', ['OPENAI_API_KEY']),
  deepseek: entry('openai_compatible', 'https://api.deepseek.com', ['DEEPSEEK_API_KEY']),
  gemini: entry('gemini', 'https://generativelanguage.googleapis.com/v1beta', ['GEMINI_API_KEY']),
});
export function providerKey(id, env = process.env) {
  const p = Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : null;
  if (!p) return null;
  for (const name of p.keys) if (typeof env[name] === 'string' && env[name]) return { name, value: env[name] };
  return null;
}
export function buildRequest(providerId, model, messages, params, key) {
  const p = PROVIDERS[providerId];
  if (!p || !key || !p.keys.includes(key.name)) throw new LLMError('LLM_PROVIDER_KEY_MISMATCH', 'config', 503);
  if (p.protocol === 'gemini') {
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const body = {
      ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
      contents: messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { ...(params.max_tokens != null ? { maxOutputTokens: params.max_tokens } : {}), ...(params.temperature != null ? { temperature: params.temperature } : {}) },
    };
    return { url: `${p.base}/models/${encodeURIComponent(model)}:generateContent`,
      init: { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key.value }, body: JSON.stringify(body) } };
  }
  return { url: `${p.base}/chat/completions`,
    init: { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key.value}` },
      body: JSON.stringify({ model, ...params, messages }) } };
}
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);
export function parseResponse(protocol, json) {
  if (protocol === 'gemini') {
    const c = json?.candidates;
    if (!Array.isArray(c) || c.length !== 1) throw new LLMError('LLM_INVALID_ENVELOPE', 'invalid_output', 502);
    const text = c[0]?.content?.parts?.map(p => p?.text ?? '').join('') ?? '';
    return { text, finish: c[0]?.finishReason === 'STOP' ? 'stop' : String(c[0]?.finishReason || 'unknown').toLowerCase(),
      responseModel: typeof json.modelVersion === 'string' ? json.modelVersion : null,
      inputTokens: count(json.usageMetadata?.promptTokenCount), outputTokens: count(json.usageMetadata?.candidatesTokenCount), refusal: false };
  }
  const c = json?.choices;
  if (!Array.isArray(c) || c.length !== 1 || typeof c[0]?.message !== 'object') throw new LLMError('LLM_INVALID_ENVELOPE', 'invalid_output', 502);
  const m = c[0].message;
  return { text: typeof m.content === 'string' ? m.content : '', finish: c[0].finish_reason ?? 'unknown',
    responseModel: typeof json.model === 'string' ? json.model : null,
    inputTokens: count(json.usage?.prompt_tokens), outputTokens: count(json.usage?.completion_tokens), refusal: !!m.refusal };
}
```

- [ ] **Step 4: 运行确认通过** → PASS
- [ ] **Step 5: Commit**：`git add apps/web/app/api/lib/llm/providers.js apps/web/__tests__/llm-providers.test.js && git commit -m "feat(llm): code-owned provider catalog bound to fixed endpoints"`

### Task L1.3：任务目录、首个配置与校验

**Files:** Create `apps/web/app/api/lib/llm/tasks.js`、`seed.js`、`validate.js`；Test `apps/web/__tests__/llm-validate.test.js`

- [ ] **Step 1: 写失败测试**

```js
import { describe, it, expect } from 'vitest';
import { TASKS } from '../app/api/lib/llm/tasks.js';
import { SEED } from '../app/api/lib/llm/seed.js';
import { validateConfig } from '../app/api/lib/llm/validate.js';

const clone = () => structuredClone(SEED);
const invalid = mutate => { const c = clone(); mutate(c); try { validateConfig(c); } catch (e) { return e.details; } throw new Error('expected invalid'); };

describe('llm config validation', () => {
  it('accepts the seed and deep-freezes the result', () => {
    const v = validateConfig(clone());
    expect(Object.isFrozen(v.tasks.polish.models)).toBe(true);
    expect(Object.keys(v.tasks).sort()).toEqual(Object.keys(TASKS).sort());
  });
  it('seed reproduces current routing; only polish changes', () => {
    expect(SEED.tasks.polish.models).toEqual(['dashscope_cn:qwen-flash', 'openai:gpt-4o-mini']);
    expect(SEED.tasks.classify.models).toEqual(['openai:gpt-4o-mini', 'dashscope_cn:qwen-turbo', 'gemini:gemini-2.0-flash']);
    expect(SEED.tasks.grain.models).toEqual(['openai:gpt-4o-mini', 'dashscope_us:qwen-turbo']);
    expect(SEED.tasks.digest.models).toEqual(['openai:gpt-4o-mini-2024-07-18']);
    expect(SEED.models['openai:gpt-4o-mini-2024-07-18'].expect_response_model).toBe('gpt-4o-mini-2024-07-18');
    for (const t of ['portal_translate', 'reschedule', 'voice_command', 'translate']) expect(SEED.tasks[t].models).toEqual(['openai:gpt-4o-mini']);
    for (const m of Object.values(SEED.models)) expect(m.price).toEqual({ version: 1, input: null, output: null });
  });
  it('rejects providers outside the catalog and any URL or variable field', () => {
    expect(invalid(c => { c.models['x:y'] = { ...c.models['openai:gpt-4o-mini'], provider: 'x', name: 'y' }; })).toContain('models.x:y.provider');
    expect(invalid(c => { c.models['openai:gpt-4o-mini'].base = 'https://evil.example'; })).toContain('models.openai:gpt-4o-mini.base');
    expect(invalid(c => { c.models['openai:gpt-4o-mini'].key = 'JINA_API_KEY'; })).toContain('models.openai:gpt-4o-mini.key');
  });
  it('rejects duplicates, disabled or unknown models, capability mismatches and artifact fallbacks', () => {
    expect(invalid(c => { c.tasks.polish.models = ['openai:gpt-4o-mini', 'openai:gpt-4o-mini']; })).toContain('tasks.polish.models');
    expect(invalid(c => { c.models['dashscope_cn:qwen-flash'].enabled = false; })).toContain('tasks.polish.models');
    expect(invalid(c => { c.tasks.polish.models = ['nope:model']; })).toContain('tasks.polish.models');
    expect(invalid(c => { c.models['openai:gpt-4o-mini'].stream = false; })).toContain('tasks.translate.models');
    expect(invalid(c => { c.tasks.digest.models = ['openai:gpt-4o-mini-2024-07-18', 'openai:gpt-4o-mini']; })).toContain('tasks.digest.models');
    expect(invalid(c => { c.tasks.digest.deadline_ms = 50001; })).toContain('tasks.digest.deadline_ms');
    expect(invalid(c => { c.models['openai:gpt-4o-mini-2024-07-18'].expect_response_model = null; })).toContain('tasks.digest.models');
    expect(invalid(c => { c.models['gemini:gemini-2.0-flash'].json_mode = true; })).toContain('models.gemini:gemini-2.0-flash.json_mode');
    expect(invalid(c => { c.models['gemini:gemini-2.0-flash'].stream = true; })).toContain('models.gemini:gemini-2.0-flash.stream');
    expect(invalid(c => { c.tasks.polish.temperature = 3; })).toContain('tasks.polish.temperature');
    expect(invalid(c => { delete c.tasks.polish; })).toContain('tasks.polish');
    expect(invalid(c => { c.tasks.extra = c.tasks.polish; })).toContain('tasks.extra');
  });
});
```

- [ ] **Step 2: 运行确认失败**：`npx vitest run __tests__/llm-validate.test.js` → FAIL
- [ ] **Step 3: 实现 `tasks.js`**

```js
// Code-owned task catalogue (design §2, §6, §8). Output mode, refusal policy and artifact
// status are not editable on the admin page.
const t = (output, refusal, extra = {}) => Object.freeze({ output, refusal, artifact: false, maxResponseBytes: 1048576, ...extra });
export const TASKS = Object.freeze({
  polish: t('text', 'none'),
  classify: t('json_loose', 'substring'),
  title: t('text', 'substring'),
  understand: t('json_loose', 'substring'),
  understand_match: t('text', 'substring'),
  briefing: t('json', 'none'),
  grain: t('json', 'none'),
  portal_translate: t('text', 'none'),
  reschedule: t('text', 'none'),
  voice_command: t('json', 'none'),
  translate: t('stream', 'none', { artifact: true }),
  digest: t('json', 'none', { artifact: true, requireResponseModel: true, maxDeadlineMs: 50000, maxResponseBytes: 131072 }),
});
```

- [ ] **Step 4: 实现 `seed.js`**（数值取自当前调用点；价格未经核实一律为 `null`）

```js
const model = (provider, name, o = {}) => ({ provider, name, enabled: true, context_tokens: 128000, max_output_tokens: 16384,
  json_mode: false, json_needs_keyword: false, stream: false, expect_response_model: null, price: { version: 1, input: null, output: null }, ...o });
const task = (models, temperature, max_tokens, attempt_timeout_ms, deadline_ms) => ({ models, temperature, max_tokens, attempt_timeout_ms, deadline_ms });
const LEGACY = ['openai:gpt-4o-mini', 'dashscope_cn:qwen-turbo', 'gemini:gemini-2.0-flash'];
// First configuration version (design §9). Mirrored as a literal in migration 20260929120000;
// test-llm-config-db.mjs asserts they are identical.
export const SEED = Object.freeze({
  schema: 'pa-llm-config-v1',
  models: {
    'openai:gpt-4o-mini': model('openai', 'gpt-4o-mini', { json_mode: true, stream: true }),
    'openai:gpt-4o-mini-2024-07-18': model('openai', 'gpt-4o-mini-2024-07-18', { json_mode: true, expect_response_model: 'gpt-4o-mini-2024-07-18' }),
    'dashscope_cn:qwen-turbo': model('dashscope_cn', 'qwen-turbo'),
    'dashscope_cn:qwen-flash': model('dashscope_cn', 'qwen-flash'),
    'dashscope_us:qwen-turbo': model('dashscope_us', 'qwen-turbo'),
    'gemini:gemini-2.0-flash': model('gemini', 'gemini-2.0-flash', { context_tokens: 1000000, max_output_tokens: 8192 }),
  },
  tasks: {
    polish: task(['dashscope_cn:qwen-flash', 'openai:gpt-4o-mini'], 0.2, 500, 30000, 60000),
    classify: task(LEGACY, 0, 300, 15000, 45000),
    title: task(LEGACY, 0, 50, 15000, 45000),
    understand: task(LEGACY, 0, 800, 15000, 45000),
    understand_match: task(LEGACY, 0, 10, 15000, 45000),
    briefing: task(['openai:gpt-4o-mini', 'dashscope_us:qwen-turbo'], 0.5, 4096, 30000, 60000),
    grain: task(['openai:gpt-4o-mini', 'dashscope_us:qwen-turbo'], 0.2, 1500, 30000, 60000),
    portal_translate: task(['openai:gpt-4o-mini'], null, 4096, 60000, 60000),
    reschedule: task(['openai:gpt-4o-mini'], 0, 120, 30000, 30000),
    voice_command: task(['openai:gpt-4o-mini'], null, 500, 30000, 30000),
    translate: task(['openai:gpt-4o-mini'], 0.3, 16384, 60000, 60000),
    digest: task(['openai:gpt-4o-mini-2024-07-18'], 0.3, 6000, 45000, 50000),
  },
});
```

- [ ] **Step 5: 实现 `validate.js`**

```js
import { LLMError } from './errors.js';
import { PROVIDERS } from './providers.js';
import { TASKS } from './tasks.js';
const MODEL_KEYS = ['provider', 'name', 'enabled', 'context_tokens', 'max_output_tokens', 'json_mode', 'json_needs_keyword', 'stream', 'expect_response_model', 'price'];
const TASK_KEYS = ['models', 'temperature', 'max_tokens', 'attempt_timeout_ms', 'deadline_ms'];
const int = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const obj = v => v && typeof v === 'object' && !Array.isArray(v);
const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
// Whole-document validation (design §11). Returns a deep-frozen copy or throws with every failing path.
export function validateConfig(input) {
  const errors = [];
  const bad = path => errors.push(path);
  if (!obj(input) || input.schema !== 'pa-llm-config-v1' || !obj(input.models) || !obj(input.tasks)) throw new LLMError('LLM_CONFIG_INVALID', 'config', 422, { details: ['schema'] });
  for (const k of Object.keys(input)) if (!['schema', 'models', 'tasks'].includes(k)) bad(k);
  const models = Object.entries(input.models);
  if (models.length < 1 || models.length > 64) bad('models');
  for (const [id, m] of models) {
    const p = `models.${id}`;
    if (!obj(m)) { bad(p); continue; }
    for (const k of Object.keys(m)) if (!MODEL_KEYS.includes(k)) bad(`${p}.${k}`);
    if (!Object.hasOwn(PROVIDERS, m.provider)) bad(`${p}.provider`);
    if (typeof m.name !== 'string' || !/^[A-Za-z0-9._:/-]{1,100}$/.test(m.name) || id !== `${m.provider}:${m.name}`) bad(`${p}.name`);
    // The Gemini adapter implements neither streaming nor response_format: reject rather than ignore.
    if (m.stream && PROVIDERS[m.provider]?.protocol === 'gemini') bad(`${p}.stream`);
    if ((m.json_mode || m.json_needs_keyword) && PROVIDERS[m.provider]?.protocol === 'gemini') bad(`${p}.json_mode`);
    for (const k of ['enabled', 'json_mode', 'json_needs_keyword', 'stream']) if (typeof m[k] !== 'boolean') bad(`${p}.${k}`);
    if (!int(m.context_tokens, 1024, 10_000_000)) bad(`${p}.context_tokens`);
    if (!int(m.max_output_tokens, 1, 1_000_000)) bad(`${p}.max_output_tokens`);
    if (m.expect_response_model !== null && (typeof m.expect_response_model !== 'string' || !/^[A-Za-z0-9._:/-]{1,100}$/.test(m.expect_response_model))) bad(`${p}.expect_response_model`);
    const pr = m.price;
    if (!obj(pr) || Object.keys(pr).sort().join() !== 'input,output,version' || !int(pr.version, 1, 1_000_000)
      || ![pr.input, pr.output].every(v => v === null || int(v, 0, 1_000_000_000_000))) bad(`${p}.price`);
  }
  for (const name of Object.keys(input.tasks)) if (!Object.hasOwn(TASKS, name)) bad(`tasks.${name}`);
  for (const [name, spec] of Object.entries(TASKS)) {
    const p = `tasks.${name}`, t = input.tasks[name];
    if (!obj(t)) { bad(p); continue; }
    for (const k of Object.keys(t)) if (!TASK_KEYS.includes(k)) bad(`${p}.${k}`);
    const list = t.models;
    const okList = Array.isArray(list) && list.length >= 1 && list.length <= 3 && new Set(list).size === list.length
      && list.every(id => typeof id === 'string' && obj(input.models[id]) && input.models[id].enabled === true
        && (spec.output !== 'stream' || input.models[id].stream === true)
        && (t.max_tokens == null || t.max_tokens <= input.models[id].max_output_tokens))
      && (!spec.artifact || list.length === 1)
      && (!spec.requireResponseModel || list.every(id => typeof input.models[id]?.expect_response_model === 'string'));
    if (!okList) bad(`${p}.models`);
    if (t.temperature !== null && !(typeof t.temperature === 'number' && t.temperature >= 0 && t.temperature <= 2)) bad(`${p}.temperature`);
    if (!int(t.max_tokens, 1, 1_000_000)) bad(`${p}.max_tokens`);
    if (!int(t.attempt_timeout_ms, 1000, 120000)) bad(`${p}.attempt_timeout_ms`);
    if (!int(t.deadline_ms, 1000, spec.maxDeadlineMs ?? 280000) || t.deadline_ms < t.attempt_timeout_ms) bad(`${p}.deadline_ms`);
  }
  if (errors.length) throw new LLMError('LLM_CONFIG_INVALID', 'config', 422, { details: [...new Set(errors)] });
  return freeze(structuredClone(input));
}
```

- [ ] **Step 6: 运行确认通过**：`npx vitest run __tests__/llm-validate.test.js` → PASS
- [ ] **Step 7: Commit**：`git add apps/web/app/api/lib/llm/{tasks,seed,validate}.js apps/web/__tests__/llm-validate.test.js && git commit -m "feat(llm): task catalogue, seed configuration and validation"`

### Task L1.4：配置读取与故障策略

**Files:** Create `apps/web/app/api/lib/llm/config.js`；Test `apps/web/__tests__/llm-config.test.js`

- [ ] **Step 1: 写失败测试**

```js
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { currentConfig, __setConfigLoaderForTests } from '../app/api/lib/llm/config.js';
import { SEED } from '../app/api/lib/llm/seed.js';

const row = v => ({ version: v, config: structuredClone(SEED) });
beforeEach(() => { vi.unstubAllEnvs(); });
afterEach(() => { __setConfigLoaderForTests(null); });
describe('llm config loading', () => {
  it('caches a good read for 30 s, then serves the cache while refreshing in the background', async () => {
    const load = vi.fn(async () => row(3)); __setConfigLoaderForTests(load);
    expect((await currentConfig(1000)).version).toBe(3);
    await currentConfig(30000); expect(load).toHaveBeenCalledTimes(1);
    load.mockImplementation(async () => row(4));
    expect((await currentConfig(31001)).version).toBe(3);
    await new Promise(r => setTimeout(r, 0));
    expect(load).toHaveBeenCalledTimes(2);
    expect((await currentConfig(31002)).version).toBe(4);
  });
  it('never blocks on a stalled refresh while last-known-good is valid', async () => {
    let stall = false; __setConfigLoaderForTests(async () => (stall ? new Promise(() => {}) : row(4)));
    await currentConfig(0); stall = true;
    const started = Date.now();
    expect((await currentConfig(60000)).version).toBe(4);
    expect(Date.now() - started).toBeLessThan(100);
  });
  it('keeps last-known-good for 15 minutes, then fails closed', async () => {
    let ok = true; __setConfigLoaderForTests(async () => { if (!ok) throw new Error('db'); return row(4); });
    await currentConfig(0); ok = false;
    expect((await currentConfig(15 * 60000 - 1)).version).toBe(4);
    await expect(currentConfig(15 * 60000 + 1)).rejects.toMatchObject({ code: 'LLM_CONFIG_UNAVAILABLE', status: 503 });
  });
  it('bounds a cold-start read to 3 s', async () => {
    vi.useFakeTimers();
    __setConfigLoaderForTests(() => new Promise(() => {}));
    const p = expect(currentConfig(0)).rejects.toMatchObject({ code: 'LLM_CONFIG_UNAVAILABLE' });
    await vi.advanceTimersByTimeAsync(3001); await p;
    vi.useRealTimers();
  });
  it('fails closed on a cold start unless the deployment opts into builtin', async () => {
    __setConfigLoaderForTests(async () => { throw new Error('db'); });
    await expect(currentConfig(0)).rejects.toMatchObject({ code: 'LLM_CONFIG_UNAVAILABLE' });
    vi.stubEnv('LLM_CONFIG_OUTAGE_POLICY', 'builtin');
    const c = await currentConfig(0);
    expect(c).toMatchObject({ version: 0, builtin: true });
    expect(c.config.tasks.polish.models).toEqual(SEED.tasks.polish.models);
  });
  it('a read started before invalidation cannot overwrite a newer one', async () => {
    const { invalidateConfigCache } = await import('../app/api/lib/llm/config.js');
    let releaseOld; const old = new Promise(r => { releaseOld = r; });
    const load = vi.fn().mockImplementationOnce(() => old).mockImplementationOnce(async () => row(2));
    __setConfigLoaderForTests(load);
    const first = currentConfig(0).catch(() => null);
    invalidateConfigCache();
    expect((await currentConfig(0)).version).toBe(2);
    releaseOld(row(1)); await first;
    expect((await currentConfig(1)).version).toBe(2);
  });
  it('treats an invalid stored document as a failed read', async () => {
    __setConfigLoaderForTests(async () => ({ version: 5, config: { schema: 'x' } }));
    await expect(currentConfig(0)).rejects.toMatchObject({ code: 'LLM_CONFIG_UNAVAILABLE' });
  });
});
```

- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现**

```js
import { LLMError } from './errors.js';
import { SEED } from './seed.js';
import { validateConfig } from './validate.js';
const FRESH_MS = 30_000, STALE_MS = 15 * 60_000, READ_TIMEOUT_MS = 3000;
let cache = null, inflight = null, generation = 0;
async function defaultLoader() {
  const { getServiceSupabase } = await import('../knowledge/supabase.js');
  const { data, error } = await getServiceSupabase().rpc('llm_config_current');
  if (error || !data || !Number.isSafeInteger(data.version)) throw new Error('LLM_CONFIG_READ_FAILED');
  return data;
}
let loader = defaultLoader;
export function __setConfigLoaderForTests(fn) { loader = fn || defaultLoader; cache = null; inflight = null; generation++; }
// A read started before invalidation can never overwrite what a later read stored.
export function invalidateConfigCache() { cache = null; inflight = null; generation++; }
// One bounded, deduplicated read at a time.
function refresh(now) {
  if (!inflight) {
    let timer;
    const mine = generation;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('LLM_CONFIG_READ_TIMEOUT')), READ_TIMEOUT_MS); });
    const run = inflight = Promise.race([Promise.resolve().then(() => loader()), timeout])
      .then(row => {
        const next = Object.freeze({ version: row.version, config: validateConfig(row.config), at: now, builtin: false });
        if (mine === generation && (!cache || next.version >= cache.version)) cache = next;
        return next;
      })
      .finally(() => { clearTimeout(timer); if (inflight === run) inflight = null; });
  }
  return inflight;
}
// Design §4: fresh for 30 s; after that serve last-known-good immediately and refresh in the
// background, for at most 15 min; then (or on a cold start) wait up to 3 s for a read and fail
// closed. The built-in seed is used only when LLM_CONFIG_OUTAGE_POLICY=builtin.
export async function currentConfig(now = Date.now()) {
  if (cache && now - cache.at < FRESH_MS) return cache;
  if (cache && now - cache.at < STALE_MS) { refresh(now).catch(() => {}); return cache; }
  try { return await refresh(now); }
  catch {
    if (process.env.LLM_CONFIG_OUTAGE_POLICY === 'builtin') return Object.freeze({ version: 0, config: validateConfig(structuredClone(SEED)), at: now, builtin: true });
    throw new LLMError('LLM_CONFIG_UNAVAILABLE', 'config', 503);
  }
}
```

- [ ] **Step 4: 运行确认通过** → PASS
- [ ] **Step 5: 测试环境默认内置配置**：Create `apps/web/__tests__/setup/llm-config.js`

```js
// Unit tests never read or write a database: seed configuration, usage writes discarded
// (so existing Supabase RPC mocks are not consumed by telemetry).
import { __setConfigLoaderForTests } from '../../app/api/lib/llm/config.js';
import { __setUsageSinkForTests } from '../../app/api/lib/llm/usage.js';
import { SEED } from '../../app/api/lib/llm/seed.js';
__setConfigLoaderForTests(async () => ({ version: 1, config: structuredClone(SEED) }));
__setUsageSinkForTests(async () => {}, () => {});
```

Modify `apps/web/vitest.config.js` 的 `test` 块，加入 `setupFiles: ["./__tests__/setup/llm-config.js"],`。Vitest 每个测试文件有独立模块实例；`llm-config.test.js` 每个用例自行设置 loader。`usage.js` 在 L1.5 才创建，因此本步骤的 setup 先只写 config 两行，L1.5 Step 5 再补 usage 两行。

- [ ] **Step 6: 全量单元测试**：`npx vitest run` → 全部 PASS（新 setup 不影响现有测试）
- [ ] **Step 7: Commit**：`git add apps/web/app/api/lib/llm/config.js apps/web/__tests__/llm-config.test.js apps/web/__tests__/setup/llm-config.js apps/web/vitest.config.js && git commit -m "feat(llm): config cache, last-known-good and fail-closed outage policy"`

### Task L1.5：适配纯函数与用量记录器

**Files:** Create `apps/web/app/api/lib/llm/adapt.js`、`usage.js`；Test `apps/web/__tests__/llm-adapt-usage.test.js`

- [ ] **Step 1: 写失败测试**

```js
import { describe, it, expect, vi } from 'vitest';
import { JSON_KEYWORD_SENTENCE, adaptedSystemPrompt, requestParameters } from '../app/api/lib/llm/adapt.js';
import { usageRecorder, costMicroCny, __setUsageSinkForTests } from '../app/api/lib/llm/usage.js';

const attempt = o => ({ json_mode: true, json_needs_keyword: false, params: { max_tokens: 6000, temperature: 0.3 }, ...o });
describe('adapt', () => {
  it('appends the keyword sentence unconditionally when the model needs it in json mode', () => {
    expect(adaptedSystemPrompt(attempt({ json_needs_keyword: true }), 'json', 'Output JSON only.')).toBe(`Output JSON only.\n\n${JSON_KEYWORD_SENTENCE}`);
    expect(adaptedSystemPrompt(attempt({ json_needs_keyword: true }), 'text', 'P')).toBe('P');
    expect(adaptedSystemPrompt(attempt(), 'json', 'P')).toBe('P');
  });
  it('orders parameters max_tokens, temperature, response_format, stream and omits nulls', () => {
    expect(JSON.stringify(requestParameters(attempt(), 'json'))).toBe('{"max_tokens":6000,"temperature":0.3,"response_format":{"type":"json_object"}}');
    expect(JSON.stringify(requestParameters(attempt({ json_mode: false }), 'json'))).toBe('{"max_tokens":6000,"temperature":0.3}');
    expect(JSON.stringify(requestParameters(attempt({ params: { max_tokens: 16384, temperature: 0.3 } }), 'stream'))).toBe('{"max_tokens":16384,"temperature":0.3,"stream":true}');
    expect(JSON.stringify(requestParameters(attempt({ params: { max_tokens: 500, temperature: null } }), 'json_loose'))).toBe('{"max_tokens":500}');
  });
});
describe('usage', () => {
  it('computes cost only when tokens and prices are known', () => {
    expect(costMicroCny({ input: 2_000_000, output: 8_000_000 }, 1_000_000, 500_000)).toBe(6_000_000);
    expect(costMicroCny({ input: null, output: 1 }, 1, 1)).toBeNull();
    expect(costMicroCny({ input: 1, output: 1 }, 1, 1)).toBe(0);
  });
  it('flushes all rows of one recorder in a single write after the response', async () => {
    const sink = vi.fn(async () => {}); const scheduled = [];
    __setUsageSinkForTests(sink, fn => scheduled.push(fn));
    const r = usageRecorder();
    r.add({ task: 'translate' }); r.add({ task: 'translate' });
    expect(sink).not.toHaveBeenCalled(); expect(scheduled).toHaveLength(1);
    await scheduled[0]();
    expect(sink).toHaveBeenCalledTimes(1); expect(sink.mock.calls[0][0]).toHaveLength(2);
    __setUsageSinkForTests(null, null);
  });
  it('flushes rows added while a write is in flight, even with an immediate scheduler', async () => {
    const seen = []; let release;
    __setUsageSinkForTests(async r => { seen.push(r.length); if (seen.length === 1) await new Promise(x => { release = x; }); }, fn => { void fn(); });
    const r = usageRecorder(); r.add({}); r.add({}); release(); await new Promise(x => setTimeout(x, 0));
    expect(seen).toEqual([1, 1]);
    __setUsageSinkForTests(null, null);
  });
  it('swallows sink failures', async () => {
    const scheduled = [];
    __setUsageSinkForTests(async () => { throw new Error('db'); }, fn => scheduled.push(fn));
    const r = usageRecorder(); r.add({ task: 'polish' });
    await expect(scheduled[0]()).resolves.toBeUndefined();
    __setUsageSinkForTests(null, null);
  });
});
```

- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现 `adapt.js`**

```js
// Pure request adaptation shared by the client and the artifact contracts (design §8, R3-1):
// the recipe hashes exactly what is sent.
export const JSON_KEYWORD_SENTENCE = 'Respond with a single JSON object.';
export function adaptedSystemPrompt(attempt, output, prompt) {
  return output === 'json' && attempt.json_needs_keyword ? `${prompt}\n\n${JSON_KEYWORD_SENTENCE}` : prompt;
}
export function requestParameters(attempt, output) {
  const p = {};
  if (attempt.params.max_tokens != null) p.max_tokens = attempt.params.max_tokens;
  if (attempt.params.temperature != null) p.temperature = attempt.params.temperature;
  if (output === 'json' && attempt.json_mode) p.response_format = { type: 'json_object' };
  if (output === 'stream') p.stream = true;
  return p;
}
```

- [ ] **Step 4: 实现 `usage.js`**

```js
// 'next/server.js' (explicit extension) so plain-Node scripts such as test-knowledge-digest-db.mjs
// can import modules that depend on this one; Next resolves it identically.
import { after } from 'next/server.js';
async function defaultSink(rows) {
  const { getServiceSupabase } = await import('../knowledge/supabase.js');
  const { error } = await getServiceSupabase().rpc('llm_usage_record', { p_rows: rows });
  if (error) throw new Error('LLM_USAGE_WRITE_FAILED');
}
function defaultSchedule(fn) { try { after(fn); } catch { void fn(); } }
let sink = defaultSink, schedule = defaultSchedule;
export function __setUsageSinkForTests(s, sch) { sink = s || defaultSink; schedule = sch || defaultSchedule; }
// Prices are micro-CNY per million tokens. Unknown tokens or prices give NULL, never 0.
export function costMicroCny(tokens, priceIn, priceOut) {
  if (tokens.input == null || tokens.output == null || priceIn == null || priceOut == null) return null;
  return Math.round((tokens.input * priceIn + tokens.output * priceOut) / 1_000_000);
}
// One recorder per request: every attempt is buffered and written once, after the response
// (including streamed responses). Write failures are logged without content and never surface.
export function usageRecorder() {
  const rows = [];
  let scheduled = false;
  return {
    add(row) {
      if (rows.length < 64) rows.push(row);
      if (scheduled) return;
      scheduled = true;
      schedule(async () => {
        try { while (rows.length) await sink(rows.splice(0)); }
        catch { console.error('[llm.usage] write failed'); }
        finally { scheduled = false; }
      });
    },
  };
}
```

- [ ] **Step 5: 运行确认通过** → PASS；再把 L1.4 Step 5 注明的两行（import `__setUsageSinkForTests` 与 `__setUsageSinkForTests(async () => {}, () => {})`）补进 `__tests__/setup/llm-config.js`，`npx vitest run` 全部 PASS
- [ ] **Step 6: Commit**：`git add apps/web/app/api/lib/llm/{adapt,usage}.js apps/web/__tests__/llm-adapt-usage.test.js apps/web/__tests__/setup/llm-config.js && git commit -m "feat(llm): pure request adaptation and batched usage recorder"`

### Task L1.6：统一客户端

**Files:** Create `apps/web/app/api/lib/llm/client.js`；Test `apps/web/__tests__/llm-client.test.js`

- [ ] **Step 1: 写失败测试**（逐行覆盖设计 §6 错误分类表）

```js
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveTask, complete } from '../app/api/lib/llm/client.js';
import { __setUsageSinkForTests } from '../app/api/lib/llm/usage.js';

// Fresh Response per call: a Response body can be consumed only once.
const ok = (content, o = {}) => () => Response.json({ model: o.model ?? 'gpt-4o-mini', choices: [{ finish_reason: o.finish ?? 'stop', message: { content } }], usage: { prompt_tokens: 1, completion_tokens: 2 } });
const status = s => () => new Response('secret upstream text', { status: s });
const seq = (...fns) => { const f = vi.fn(); for (const x of fns) f.mockImplementationOnce(async (...a) => x(...a)); return f; };
let rows, queued;
const drain = async () => { while (queued.length) await queued.shift()(); };
beforeEach(() => {
  vi.unstubAllEnvs(); vi.stubEnv('OPENAI_API_KEY', 'sk'); vi.stubEnv('DASHSCOPE_TEXT_API_KEY', 'ds'); vi.stubEnv('DASHSCOPE_API_KEY', 'ds-us'); vi.stubEnv('GEMINI_API_KEY', '');
  rows = []; queued = []; __setUsageSinkForTests(async r => { rows.push(...r); }, fn => queued.push(fn));
});
afterEach(() => { vi.unstubAllGlobals(); __setUsageSinkForTests(async () => {}, () => {}); });

describe('resolveTask', () => {
  it('freezes a snapshot and skips providers without keys', async () => {
    const s = await resolveTask('classify');
    expect(Object.isFrozen(s)).toBe(true);
    expect(s.attempts.map(a => a.model_id)).toEqual(['openai:gpt-4o-mini', 'dashscope_cn:qwen-turbo']);
    expect(s.config_version).toBe(1);
  });
  it('rejects unknown tasks', async () => { await expect(resolveTask('nope')).rejects.toMatchObject({ code: 'LLM_UNKNOWN_TASK' }); });
  it('reports LLM_NOT_CONFIGURED when no key is present', async () => {
    vi.stubEnv('OPENAI_API_KEY', ''); vi.stubEnv('DASHSCOPE_TEXT_API_KEY', ''); vi.stubEnv('DASHSCOPE_API_KEY', '');
    await expect(complete({ task: 'polish', messages: [] })).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED' });
  });
});
describe('complete — error table (design §6)', () => {
  const hang = () => new Promise(() => {});
  it.each([
    ['429', status(429), 'rate_limited'],
    ['5xx', status(503), 'server_error'],
    ['401', status(401), 'auth'],
    ['400', status(400), 'bad_request'],
    ['network', () => { throw new TypeError('fetch failed'); }, 'network'],
    ['non-stop finish', ok('x', { finish: 'length' }), 'truncated'],
    ['empty output', ok('   '), 'invalid_output'],
  ])('%s falls back and is recorded as its class', async (_, first, cls) => {
    vi.stubGlobal('fetch', seq(first, ok('draft')));
    const r = await complete({ task: 'polish', messages: [{ role: 'user', content: 'x' }] });
    expect(r).toMatchObject({ text: 'draft', provider: 'openai', model: 'gpt-4o-mini', fallback_index: 1 });
    expect(fetch.mock.calls[0][0]).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    await drain();
    expect(rows.map(x => [x.attempt, x.ok, x.error_class])).toEqual([[0, false, cls], [1, true, null]]);
    expect(new Set(rows.map(x => x.call_id)).size).toBe(1);
    expect(JSON.stringify(rows)).not.toContain('secret upstream text');
  });
  it('timeout falls back within the deadline', async () => {
    const base = await resolveTask('polish');
    const s = Object.freeze({ ...base, deadline_ms: 5000, attempts: base.attempts.map(a => ({ ...a, attempt_timeout_ms: 1000 })) });
    vi.stubGlobal('fetch', seq((url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('t', 'TimeoutError')))), ok('late')));
    expect((await complete({ snapshot: s, messages: [] })).text).toBe('late');
    await drain(); expect(rows[0].error_class).toBe('timeout');
  });
  it('stops at the total deadline without starting another attempt', async () => {
    const base = await resolveTask('polish');
    const s = Object.freeze({ ...base, deadline_ms: 1500, attempts: base.attempts.map(a => ({ ...a, attempt_timeout_ms: 1000 })) });
    vi.stubGlobal('fetch', vi.fn((url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('t', 'TimeoutError'))))));
    await expect(complete({ snapshot: s, messages: [] })).rejects.toMatchObject({ code: 'LLM_ALL_FAILED', cls: 'timeout' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([[401], [403], [400]])('HTTP %i skips every model of that provider for the call', async code => {
    const base = await resolveTask('classify');
    const other = { ...base.attempts[0], model_id: 'openai:gpt-4o-mini-2024-07-18', name: 'gpt-4o-mini-2024-07-18' };
    const s = Object.freeze({ ...base, attempts: [base.attempts[0], other, base.attempts[1]] });
    vi.stubGlobal('fetch', seq(status(code), ok('{"a":1}')));
    const r = await complete({ snapshot: s, messages: [] });
    expect(r.provider).toBe('dashscope_cn'); expect(r.fallback_index).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('never makes another paid call after the caller aborts', async () => {
    const c = new AbortController();
    vi.stubGlobal('fetch', vi.fn(async () => { c.abort(); throw new DOMException('aborted', 'AbortError'); }));
    await expect(complete({ task: 'polish', messages: [], signal: c.signal })).rejects.toMatchObject({ cls: 'aborted' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('fails immediately on a substring refusal for tasks that use it, and only those', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok('I cannot help with that')()));
    await expect(complete({ task: 'title', messages: [] })).rejects.toMatchObject({ cls: 'refused' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await complete({ task: 'polish', messages: [] })).text).toBe('I cannot help with that');
  });
  it('mismatched response model is invalid output', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok('{}', { model: 'gpt-4o-mini' })()));
    await expect(complete({ task: 'digest', messages: [] })).rejects.toMatchObject({ code: 'LLM_ALL_FAILED', cls: 'invalid_output', lastCode: 'LLM_MODEL_MISMATCH' });
  });
});
describe('complete — output modes', () => {
  it('parses json strictly, json_loose via extractJSON, and runs the task validator', async () => {
    vi.stubGlobal('fetch', seq(ok('not json'), ok('{"a":1}')));
    expect((await complete({ task: 'grain', messages: [] })).json).toEqual({ a: 1 });
    expect(fetch.mock.calls[1][0]).toBe('https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions');
    vi.stubGlobal('fetch', vi.fn(async () => ok('```json\n{"b":2}\n```')()));
    expect((await complete({ task: 'classify', messages: [] })).json).toEqual({ b: 2 });
    vi.stubGlobal('fetch', seq(ok('{"a":1}'), ok('{"a":2}')));
    expect((await complete({ task: 'grain', messages: [], validate: v => { if (v.a !== 2) throw new Error('bad'); return v; } })).json).toEqual({ a: 2 });
  });
  it('sends response_format only in json mode on json-capable models', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok('{"a":1}')()));
    await complete({ task: 'voice_command', messages: [{ role: 'system', content: 's' }] });
    expect(JSON.parse(fetch.mock.calls[0][1].body).response_format).toEqual({ type: 'json_object' });
    await complete({ task: 'classify', messages: [{ role: 'system', content: 's' }] });
    expect(JSON.parse(fetch.mock.calls[1][1].body).response_format).toBeUndefined();
  });
  it('uses a passed snapshot without re-reading configuration', async () => {
    const s = await resolveTask('polish');
    vi.stubGlobal('fetch', vi.fn(async () => ok('x')()));
    expect((await complete({ snapshot: s, messages: [] })).config_version).toBe(s.config_version);
  });
  it('shares one recorder across calls of one operation', async () => {
    const { usageRecorder } = await import('../app/api/lib/llm/usage.js');
    const usage = usageRecorder();
    vi.stubGlobal('fetch', vi.fn(async () => ok('x')()));
    await complete({ task: 'polish', messages: [], usage }); await complete({ task: 'polish', messages: [], usage });
    expect(queued).toHaveLength(1); await drain(); expect(rows).toHaveLength(2);
  });
  it('returns the stream body and records success or failure once via finish()', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('data: [DONE]\n\n', { status: 200 })));
    const r = await complete({ task: 'translate', messages: [] });
    expect(r.body).toBeInstanceOf(ReadableStream);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ stream: true, max_tokens: 16384, temperature: 0.3 });
    r.finish(true); r.finish(false);
    const f = await complete({ task: 'translate', messages: [] });
    f.finish(false, 'aborted');
    await drain();
    expect(rows.map(x => [x.ok, x.error_class, x.input_tokens, x.cost_micro_cny])).toEqual([[true, null, null, null], [false, 'aborted', null, null]]);
  });
});
```

- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现**

```js
import { randomUUID } from 'node:crypto';
import { LLMError, httpClass, FALLBACK_CLASSES } from './errors.js';
import { PROVIDERS, providerKey, buildRequest, parseResponse } from './providers.js';
import { TASKS } from './tasks.js';
import { currentConfig } from './config.js';
import { adaptedSystemPrompt, requestParameters } from './adapt.js';
import { usageRecorder, costMicroCny } from './usage.js';

const REFUSALS = ['i cannot', "i can't", "i'm unable", 'i am unable', 'as an ai', 'as a language model', '无法完成', '不能帮助', '抱歉，我无法', '很抱歉，我不能'];
const refused = text => REFUSALS.some(p => text.toLowerCase().includes(p));
export function extractJSON(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* continue */ }
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) { try { return JSON.parse(fenced[1].trim()); } catch { /* continue */ } }
  const brace = raw.match(/\{[\s\S]*\}/);
  if (brace) { try { return JSON.parse(brace[0]); } catch { /* continue */ } }
  return null;
}
function attemptOf(id, config, taskConfig) {
  const m = config.models[id];
  return Object.freeze({ model_id: id, provider: m.provider, name: m.name, protocol: PROVIDERS[m.provider].protocol,
    json_mode: m.json_mode, json_needs_keyword: m.json_needs_keyword, stream: m.stream, expect_response_model: m.expect_response_model,
    price: Object.freeze({ ...m.price }), attempt_timeout_ms: taskConfig.attempt_timeout_ms,
    params: Object.freeze({ max_tokens: taskConfig.max_tokens, temperature: taskConfig.temperature }) });
}
// Design §6.1: one immutable snapshot per logical operation.
export async function resolveTask(task) {
  if (!Object.hasOwn(TASKS, task)) throw new LLMError('LLM_UNKNOWN_TASK', 'config', 500);
  const { version, config } = await currentConfig();
  const tc = config.tasks[task], spec = TASKS[task];
  const attempts = tc.models.filter(id => providerKey(config.models[id].provider)).map(id => attemptOf(id, config, tc));
  // primary: the configured first model even without a key — artifact readers derive their
  // recipe from it so cached results stay readable when generation is unavailable.
  return Object.freeze({ task, config_version: version, output: spec.output, refusal: spec.refusal,
    maxResponseBytes: spec.maxResponseBytes, deadline_ms: tc.deadline_ms, primary: attemptOf(tc.models[0], config, tc), attempts: Object.freeze(attempts) });
}
async function readBounded(response, limit, signal) {
  const reader = response.body?.getReader();
  if (!reader) throw new LLMError('LLM_EMPTY_BODY', 'invalid_output', 502);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', size = 0;
  const onAbort = () => reader.cancel().catch(() => {});
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw signal.reason;
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new LLMError('LLM_RESPONSE_TOO_LARGE', 'invalid_output', 502);
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof LLMError || signal.aborted) throw error;
    throw new LLMError('LLM_INVALID_ENVELOPE', 'invalid_output', 502);
  } finally { signal.removeEventListener('abort', onAbort); reader.releaseLock(); }
}
function interpret(snapshot, attempt, parsed, validate) {
  if (parsed.refusal || (snapshot.refusal === 'substring' && refused(parsed.text))) throw new LLMError('LLM_REFUSED', 'refused', 422);
  if (parsed.finish !== 'stop') throw new LLMError('LLM_TRUNCATED', 'truncated', 502);
  if (attempt.expect_response_model && parsed.responseModel !== attempt.expect_response_model) throw new LLMError('LLM_MODEL_MISMATCH', 'invalid_output', 502);
  const text = parsed.text.trim();
  if (!text) throw new LLMError('LLM_EMPTY_OUTPUT', 'invalid_output', 502);
  let json;
  if (snapshot.output === 'json') { try { json = JSON.parse(text); } catch { throw new LLMError('LLM_INVALID_JSON', 'invalid_output', 502); } }
  if (snapshot.output === 'json_loose') { json = extractJSON(text); if (json == null) throw new LLMError('LLM_INVALID_JSON', 'invalid_output', 502); }
  if (validate) { try { const v = validate(json ?? text); if (json !== undefined) json = v; } catch { throw new LLMError('LLM_VALIDATION_FAILED', 'invalid_output', 502); } }
  return { text, json };
}
/**
 * complete({ snapshot | task, messages, signal, validate, usage })
 * Design §6: fallback only on the classes in FALLBACK_CLASSES, never after a caller abort,
 * at most 3 attempts within deadline_ms. Stream tasks return the provider body before any
 * byte is consumed; the caller reports the outcome with finish(ok, errorClass).
 */
export async function complete({ snapshot, task, messages, signal, validate, usage = usageRecorder(), testTask }) {
  const s = snapshot || await resolveTask(task);
  if (!s.attempts.length) throw new LLMError('LLM_NOT_CONFIGURED', 'config', 503);
  const callId = randomUUID(), started = Date.now();
  const caller = signal || new AbortController().signal;
  let last = null, i = 0;
  const skip = new Set();   // providers that rejected credentials or parameters (4xx) are not retried
  for (const a of s.attempts) {
    if (i >= 3) break;
    if (skip.has(a.provider)) continue;
    if (caller.aborted) throw new LLMError('LLM_ABORTED', 'aborted', 499);
    const remaining = s.deadline_ms - (Date.now() - started);
    if (remaining < 1000) break;
    const n = i++;
    const t0 = Date.now();
    const row = (ok, cls, parsed = {}) => usage.add({ call_id: callId, attempt: n, task: testTask || s.task, config_version: s.config_version,
      provider_id: a.provider, model: a.name, response_model: parsed.responseModel ?? null, ok, error_class: ok ? null : cls,
      input_tokens: parsed.inputTokens ?? null, output_tokens: parsed.outputTokens ?? null, unit_price_input: a.price.input,
      unit_price_output: a.price.output, price_version: a.price.version,
      cost_micro_cny: costMicroCny({ input: parsed.inputTokens ?? null, output: parsed.outputTokens ?? null }, a.price.input, a.price.output),
      latency_ms: Date.now() - t0 });
    const timeout = AbortSignal.timeout(Math.min(a.attempt_timeout_ms, remaining));
    const attemptSignal = AbortSignal.any([caller, timeout]);
    const adapted = messages.map(m => (m.role === 'system' ? { ...m, content: adaptedSystemPrompt(a, s.output, m.content) } : m));
    try {
      const key = providerKey(a.provider);
      if (!key) throw new LLMError('LLM_KEY_MISSING', 'auth', 503);
      const { url, init } = buildRequest(a.provider, a.name, adapted, requestParameters(a, s.output), key);
      let response;
      try { response = await fetch(url, { ...init, signal: attemptSignal }); }
      catch { throw caller.aborted ? new LLMError('LLM_ABORTED', 'aborted', 499) : timeout.aborted ? new LLMError('LLM_TIMEOUT', 'timeout', 504) : new LLMError('LLM_NETWORK', 'network', 502); }
      if (!response.ok) { response.body?.cancel().catch(() => {}); throw new LLMError('LLM_HTTP_' + response.status, httpClass(response.status), 502); }
      if (s.output === 'stream') {
        let done = false;
        return { body: response.body, provider: a.provider, model: a.name, config_version: s.config_version, fallback_index: n,
          finish(okFlag, cls = 'invalid_output') { if (!done) { done = true; row(!!okFlag, okFlag ? null : cls); } } };
      }
      let parsed;
      try { parsed = parseResponse(a.protocol, await readBounded(response, s.maxResponseBytes, attemptSignal)); }
      catch (error) { if (caller.aborted) throw new LLMError('LLM_ABORTED', 'aborted', 499); if (timeout.aborted) throw new LLMError('LLM_TIMEOUT', 'timeout', 504); throw error; }
      try {
        const out = interpret(s, a, parsed, validate);
        row(true, null, parsed);
        return { ...out, provider: a.provider, model: a.name, response_model: parsed.responseModel, config_version: s.config_version,
          fallback_index: n, usage: { input: parsed.inputTokens, output: parsed.outputTokens } };
      } catch (error) { row(false, error.cls, parsed); throw Object.assign(error, { recorded: true }); }
    } catch (error) {
      const e = error instanceof LLMError ? error : new LLMError('LLM_NETWORK', 'network', 502);
      if (!e.recorded) row(false, e.cls);
      if (e.cls === 'aborted' || !FALLBACK_CLASSES.has(e.cls)) throw e;
      if (e.cls === 'auth' || e.cls === 'bad_request') skip.add(a.provider);   // design §6: skip this provider for the call
      last = e;
    }
  }
  throw new LLMError('LLM_ALL_FAILED', last?.cls || 'timeout', 502, { lastCode: last?.code || 'LLM_DEADLINE' });
}
/** One attempt against one enabled model, no fallback (admin test call, design §11). */
export async function testModel(modelId, usage, signal) {
  const { version, config } = await currentConfig();
  const m = config.models[modelId];
  if (!m || !m.enabled) throw new LLMError('LLM_UNKNOWN_MODEL', 'config', 422);
  const tc = { models: [modelId], temperature: 0, max_tokens: 16, attempt_timeout_ms: 20000, deadline_ms: 20000 };
  const snapshot = Object.freeze({ task: 'test', config_version: version, output: 'text', refusal: 'none', maxResponseBytes: 65536,
    deadline_ms: 20000, attempts: providerKey(m.provider) ? [attemptOf(modelId, config, tc)] : [] });
  return complete({ snapshot, signal, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], usage, testTask: 'test' });
}
```

- [ ] **Step 4: 运行确认通过**：`npx vitest run __tests__/llm-client.test.js` → PASS
- [ ] **Step 5: Commit**：`git add apps/web/app/api/lib/llm/client.js apps/web/__tests__/llm-client.test.js && git commit -m "feat(llm): unified client with snapshots, classified fallback and deadlines"`

### Task L1.7：数据库迁移与本地 PostgreSQL 测试

**Files:** Create `supabase/migrations/20260929120000_llm_config.sql`、`supabase/rollbacks/20260929120000_llm_config.sql`、`apps/web/scripts/test-llm-config-db.mjs`

- [ ] **Step 1: 写失败的数据库测试** `apps/web/scripts/test-llm-config-db.mjs`

```js
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { SEED } from '../app/api/lib/llm/seed.js';

// Disposable local PostgreSQL only (same harness as test-brain-machine-status-db). No application
// environment, credentials, provider or production database.
if ((process.env.PGHOST && process.env.PGHOST !== '127.0.0.1') || (process.env.PGPORT && process.env.PGPORT !== '55439') || process.argv.length > 2) {
  throw new Error('LOCAL_ONLY: requires 127.0.0.1:55439 with no arguments');
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
env.PGCONNECT_TIMEOUT = '3'; env.PGCLIENTENCODING = 'UTF8';
const database = `pa_llm_config_test_${randomUUID().replaceAll('-', '')}`;
env.PGPASSFILE = `/tmp/${database}.no-pgpass`;
const args = name => ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55439', ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', name];
const call = (name, input) => execFileSync('psql', args(name), { input, encoding: 'utf8', env, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = input => call(database, input);
const parallel = async input => (await promisify(execFile)('psql', [...args(database), '-c', input], { encoding: 'utf8', env })).stdout.trim();
const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const q = v => `'${String(v).replaceAll("'", "''")}'`;
const fails = (statement, pattern) => { let f; try { sql(statement); } catch (e) { f = e; } assert.ok(f, 'Expected SQL failure: ' + statement); assert.match(String(f.stderr || f.message), pattern); };
const svc = body => JSON.parse(sql(`SET ROLE service_role; ${body}`));
const owner = randomUUID();
const migration = '../../../supabase/migrations/20260929120000_llm_config.sql';
const rollback = '../../../supabase/rollbacks/20260929120000_llm_config.sql';
let created = false;
try {
  call('postgres', `CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`); created = true;
  sql(`CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    INSERT INTO auth.users VALUES(${q(owner)});
    CREATE TABLE public.audit_log(id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), event text NOT NULL, payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());`);
  sql(file(migration));

  // Seed parity: the migration literal equals seed.js.
  const current = svc('SELECT public.llm_config_current();');
  assert.equal(current.version, 1);
  assert.deepEqual(current.config, JSON.parse(JSON.stringify(SEED)));

  // Optimistic concurrency and audit.
  const next = { ...current.config, tasks: { ...current.config.tasks, polish: { ...current.config.tasks.polish, temperature: 0.1 } } };
  const save = (expected, cfg = next) => svc(`SELECT public.llm_config_save(${q(owner)}, ${expected}, ${q(JSON.stringify(cfg))}::jsonb, 'n', '{"changed":["tasks.polish.temperature"]}'::jsonb);`);
  assert.deepEqual(save(1), { ok: true, version: 2 });
  assert.deepEqual(save(1), { ok: false, code: 'LLM_CONFIG_CONFLICT', version: 2 });
  assert.equal(sql(`SELECT count(*) FROM public.audit_log WHERE event='llm_config.saved' AND payload->>'to'='2'`), '1');
  const [a, b] = await Promise.all([parallel(`SET ROLE service_role; SELECT public.llm_config_save(${q(owner)},2,${q(JSON.stringify(next))}::jsonb,null,'{}'::jsonb)`), parallel(`SET ROLE service_role; SELECT public.llm_config_save(${q(owner)},2,${q(JSON.stringify(next))}::jsonb,null,'{}'::jsonb)`)]);
  assert.deepEqual([a, b].map(x => JSON.parse(x.split('\n').pop()).ok).sort(), [false, true]);

  // History, newest first, bounded.
  const history = svc('SELECT public.llm_config_history(2);');
  assert.deepEqual(history.map(h => h.version), [3, 2]);

  // Append-only even for service_role and the table owner.
  fails('UPDATE llm_private.config_version SET note=\'x\'', /LLM_CONFIG_APPEND_ONLY/);
  fails('DELETE FROM llm_private.config_version', /LLM_CONFIG_APPEND_ONLY/);
  fails('TRUNCATE llm_private.config_version', /LLM_CONFIG_APPEND_ONLY/);
  for (const stmt of ['SELECT * FROM llm_private.config_version', "UPDATE llm_private.config_version SET note='x'", 'DELETE FROM llm_private.config_version',
    'TRUNCATE llm_private.config_version', 'SELECT * FROM llm_private.usage', 'DELETE FROM llm_private.usage']) fails(`SET ROLE service_role; ${stmt}`, /permission denied/);
  for (const role of ['anon', 'authenticated']) fails(`SET ROLE ${role}; SELECT public.llm_config_current()`, /permission denied/);

  // Usage: batched insert, constraints, summary, retention.
  const row = o => ({ call_id: randomUUID(), attempt: 0, task: 'polish', config_version: 3, provider_id: 'openai', model: 'gpt-4o-mini', response_model: null, ok: true, error_class: null, input_tokens: 10, output_tokens: 5, unit_price_input: null, unit_price_output: null, price_version: 1, cost_micro_cny: null, latency_ms: 12, ...o });
  assert.deepEqual(svc(`SELECT public.llm_usage_record(${q(JSON.stringify([row(), row({ ok: false, error_class: 'timeout', attempt: 1, input_tokens: null, output_tokens: null })]))}::jsonb);`), { ok: true, inserted: 2 });
  fails(`SET ROLE service_role; SELECT public.llm_usage_record(${q(JSON.stringify([row({ error_class: 'raw upstream text', ok: false })]))}::jsonb)`, /violates check constraint/);
  fails(`SET ROLE service_role; SELECT public.llm_usage_record(${q(JSON.stringify(Array.from({ length: 65 }, () => row())))}::jsonb)`, /INVALID_INPUT/);
  const summary = svc('SELECT public.llm_usage_summary(7);');
  assert.equal(summary.rows[0].attempts, 2); assert.equal(summary.rows[0].failures, 1); assert.equal(summary.rows[0].unknown_cost, 2);
  sql(`UPDATE llm_private.usage SET at=now()-interval '181 days' WHERE attempt=1`);
  assert.equal(svc('SELECT public.llm_usage_retention();').ok, true);
  assert.equal(sql('SELECT count(*) FROM llm_private.usage'), '1');

  // Test-call reservation: 25 concurrent, exactly 20 admitted.
  const results = await Promise.all(Array.from({ length: 25 }, () => parallel(`SET ROLE service_role; SELECT public.llm_test_reserve(${q(owner)})`)));
  assert.equal(results.map(r => JSON.parse(r.split('\n').pop())).filter(r => r.ok).length, 20);

  // Rollback removes everything.
  sql(file(rollback));
  assert.equal(sql(`SELECT count(*) FROM pg_namespace WHERE nspname='llm_private'`), '0');
  assert.equal(sql(`SELECT to_regprocedure('public.llm_config_current()') IS NULL`), 't');
  console.log('PASS: llm config migration, append-only, concurrency, usage, reservation, rollback');
} finally {
  if (created) call('postgres', `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
}
```

- [ ] **Step 2: 运行确认失败**：先启动一次性库（与现有 DB 测试相同的 55439 实例，若未运行：`initdb -D /tmp/pa-llm-pg -A trust --no-locale && pg_ctl -D /tmp/pa-llm-pg -o "-p 55439 -h 127.0.0.1" -l /tmp/pa-llm-pg.log start`），然后 `node scripts/test-llm-config-db.mjs` → FAIL（迁移文件不存在）
- [ ] **Step 3: 写迁移** `supabase/migrations/20260929120000_llm_config.sql`

```sql
-- PA configurable LLM layer, phase 1 (design docs/superpowers/specs/2026-09-29-pa-llm-config-design.md).
-- Service-only schema: append-only configuration versions, per-attempt usage and test-call
-- reservations. All access through SECURITY DEFINER RPCs granted to service_role only.
BEGIN;
DO $$ BEGIN IF to_regclass('public.audit_log') IS NULL THEN RAISE EXCEPTION 'LLM_CONFIG_AUDIT_LOG_REQUIRED'; END IF; END $$;
CREATE SCHEMA llm_private;
REVOKE ALL ON SCHEMA llm_private FROM PUBLIC;

CREATE TABLE llm_private.config_version(
  id bigserial PRIMARY KEY,
  config jsonb NOT NULL CHECK (jsonb_typeof(config)='object' AND config->>'schema'='pa-llm-config-v1' AND octet_length(config::text)<=262144),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  note text CHECK (note IS NULL OR char_length(note)<=500));
CREATE FUNCTION llm_private.reject_change() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'LLM_CONFIG_APPEND_ONLY' USING errcode='42501'; END $$;
CREATE TRIGGER config_version_append_only BEFORE UPDATE OR DELETE ON llm_private.config_version FOR EACH ROW EXECUTE FUNCTION llm_private.reject_change();
CREATE TRIGGER config_version_no_truncate BEFORE TRUNCATE ON llm_private.config_version FOR EACH STATEMENT EXECUTE FUNCTION llm_private.reject_change();

CREATE TABLE llm_private.usage(
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  call_id uuid NOT NULL,
  attempt smallint NOT NULL CHECK (attempt BETWEEN 0 AND 2),
  task text NOT NULL CHECK (task ~ '^[a-z_]{2,32}$'),
  config_version bigint NOT NULL CHECK (config_version>=0),
  provider_id text NOT NULL CHECK (provider_id ~ '^[a-z_]{2,32}$'),
  model text NOT NULL CHECK (model ~ '^[A-Za-z0-9._:/-]{1,100}$'),
  response_model text CHECK (response_model IS NULL OR char_length(response_model) BETWEEN 1 AND 100),
  ok boolean NOT NULL,
  error_class text CHECK (error_class IN ('aborted','rate_limited','server_error','timeout','network','invalid_output','truncated','refused','auth','bad_request','config')),
  input_tokens integer CHECK (input_tokens>=0),
  output_tokens integer CHECK (output_tokens>=0),
  unit_price_input bigint CHECK (unit_price_input>=0),
  unit_price_output bigint CHECK (unit_price_output>=0),
  price_version integer NOT NULL CHECK (price_version>=1),
  cost_micro_cny bigint CHECK (cost_micro_cny>=0),
  latency_ms integer NOT NULL CHECK (latency_ms>=0),
  CHECK (ok = (error_class IS NULL)));
CREATE INDEX usage_at ON llm_private.usage(at DESC);
CREATE INDEX usage_task_at ON llm_private.usage(task, at DESC);

CREATE TABLE llm_private.test_reservation(id bigserial PRIMARY KEY, actor uuid NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX test_reservation_at ON llm_private.test_reservation(at DESC);

REVOKE ALL ON ALL TABLES IN SCHEMA llm_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA llm_private FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.llm_config_current() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('version', id, 'config', config) FROM llm_private.config_version ORDER BY id DESC LIMIT 1 $$;

CREATE FUNCTION public.llm_config_save(p_actor uuid, p_expected bigint, p_config jsonb, p_note text, p_summary jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE cur bigint; new_id bigint;
BEGIN
  IF p_actor IS NULL OR p_expected IS NULL OR p_config IS NULL OR p_summary IS NULL OR octet_length(p_summary::text)>16384 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('llm_private.config_version'));
  SELECT max(id) INTO cur FROM llm_private.config_version;
  IF cur IS DISTINCT FROM p_expected THEN RETURN jsonb_build_object('ok', false, 'code', 'LLM_CONFIG_CONFLICT', 'version', cur); END IF;
  INSERT INTO llm_private.config_version(config, created_by, note) VALUES (p_config, p_actor, p_note) RETURNING id INTO new_id;
  INSERT INTO public.audit_log(user_id, event, payload)
    VALUES (p_actor, 'llm_config.saved', jsonb_build_object('from', cur, 'to', new_id, 'note', p_note, 'summary', p_summary));
  RETURN jsonb_build_object('ok', true, 'version', new_id);
END $$;

CREATE FUNCTION public.llm_config_history(p_limit integer) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('version', id, 'created_by', created_by, 'created_at', created_at, 'note', note, 'config', config) ORDER BY id DESC), '[]'::jsonb)
    FROM (SELECT * FROM llm_private.config_version ORDER BY id DESC LIMIT p_limit) v);
END $$;

CREATE FUNCTION public.llm_usage_record(p_rows jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  INSERT INTO llm_private.usage(call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms)
  SELECT call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms
  FROM jsonb_to_recordset(p_rows) AS r(call_id uuid, attempt smallint, task text, config_version bigint, provider_id text, model text,
    response_model text, ok boolean, error_class text, input_tokens integer, output_tokens integer, unit_price_input bigint,
    unit_price_output bigint, price_version integer, cost_micro_cny bigint, latency_ms integer);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'inserted', n);
END $$;

CREATE FUNCTION public.llm_usage_summary(p_days integer) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_days IS NULL OR p_days < 1 OR p_days > 31 THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
  RETURN jsonb_build_object('days', p_days, 'rows', (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.task, s.provider_id, s.model), '[]'::jsonb) FROM (
    SELECT task, provider_id, model, count(DISTINCT call_id) AS calls, count(*) AS attempts,
      count(*) FILTER (WHERE NOT ok) AS failures, count(*) FILTER (WHERE attempt>0) AS fallbacks,
      coalesce(sum(cost_micro_cny), 0) AS cost_micro_cny, count(*) FILTER (WHERE cost_micro_cny IS NULL) AS unknown_cost,
      (SELECT coalesce(jsonb_object_agg(e.error_class, e.n), '{}'::jsonb) FROM (SELECT u2.error_class, count(*) n FROM llm_private.usage u2
        WHERE u2.task=u.task AND u2.provider_id=u.provider_id AND u2.model=u.model AND NOT u2.ok AND u2.at > clock_timestamp() - make_interval(days => p_days)
        GROUP BY u2.error_class) e) AS errors
    FROM llm_private.usage u WHERE at > clock_timestamp() - make_interval(days => p_days)
    GROUP BY task, provider_id, model) s));
END $$;

CREATE FUNCTION public.llm_test_reserve(p_actor uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $$
DECLARE used integer;
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('llm_private.test_reservation'));
  SELECT count(*) INTO used FROM llm_private.test_reservation WHERE at > clock_timestamp() - interval '1 hour';
  IF used >= 20 THEN RETURN jsonb_build_object('ok', false, 'code', 'LLM_TEST_RATE_LIMITED'); END IF;
  INSERT INTO llm_private.test_reservation(actor) VALUES (p_actor);
  RETURN jsonb_build_object('ok', true, 'remaining', 19 - used);
END $$;

CREATE FUNCTION public.llm_usage_retention() RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE u integer; r integer;
BEGIN
  DELETE FROM llm_private.usage WHERE at < clock_timestamp() - interval '180 days'; GET DIAGNOSTICS u = ROW_COUNT;
  DELETE FROM llm_private.test_reservation WHERE at < clock_timestamp() - interval '2 days'; GET DIAGNOSTICS r = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'usage_deleted', u, 'reservations_deleted', r);
END $$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY['public.llm_config_current()', 'public.llm_config_save(uuid,bigint,jsonb,text,jsonb)', 'public.llm_config_history(integer)',
    'public.llm_usage_record(jsonb)', 'public.llm_usage_summary(integer)', 'public.llm_test_reserve(uuid)', 'public.llm_usage_retention()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- First version: must equal apps/web/app/api/lib/llm/seed.js (asserted by scripts/test-llm-config-db.mjs).
INSERT INTO llm_private.config_version(config, created_by, note) VALUES ($seed$
<<SEED_JSON>>
$seed$::jsonb, NULL, 'initial: reproduces current routing; polish -> qwen-flash');
COMMIT;
```

`<<SEED_JSON>>` 用以下命令生成后原样粘贴（两空格缩进 JSON），不要手写：

```bash
cd apps/web && node -e "import('./app/api/lib/llm/seed.js').then(m=>console.log(JSON.stringify(m.SEED,null,2)))"
```

- [ ] **Step 4: 写回滚** `supabase/rollbacks/20260929120000_llm_config.sql`

```sql
BEGIN;
DROP FUNCTION IF EXISTS public.llm_config_current(), public.llm_config_save(uuid,bigint,jsonb,text,jsonb), public.llm_config_history(integer),
  public.llm_usage_record(jsonb), public.llm_usage_summary(integer), public.llm_test_reserve(uuid), public.llm_usage_retention();
DROP SCHEMA IF EXISTS llm_private CASCADE;
COMMIT;
```

- [ ] **Step 5: 运行确认通过**：`node scripts/test-llm-config-db.mjs` → `PASS: llm config migration, …`
- [ ] **Step 6: Commit**：`git add supabase/migrations/20260929120000_llm_config.sql supabase/rollbacks/20260929120000_llm_config.sql apps/web/scripts/test-llm-config-db.mjs && git commit -m "feat(llm): llm_private schema, append-only config versions, usage and reservations"`

### Task L1.8：L1 全量验证、Codex 审计、PR

- [ ] `cd apps/web && npx vitest run` → 全部 PASS；`npm run build` → 成功（PA 无独立 lint 脚本）；`node scripts/test-llm-config-db.mjs` → PASS
- [ ] Codex 审计（命令见文首）→ 修复所有 P1/P2，重复直到无 P1/P2
- [ ] `git checkout origin/main -- AGENTS.md`（若被插件改写），显式暂存、推送、开 PR（标题 `feat(llm): configurable LLM core and storage (L1)`），bind_pr + set_monitor
- [ ] 合并后：owner 授权下对生产库单事务应用迁移并写迁移历史（沿用 #80–#85 的做法）；L1 代码不被调用，线上行为不变

---

## 工作包 L2：调用点迁移

基于合并 L1 后的 `origin/main` 新建 `codex/llm-config-callsites`。原则：每个调用点**先改测试**描述新入口（`task` 与配置决定的模型），看它失败，再改实现。现有测试中直接断言 `https://api.openai.com/...` 或 `gpt-4o-mini` 的，保留断言（首个配置版本下目标不变），只把“直接 `fetch` 构造”换成“经 `complete`”。

### Task L2.1：`llm.js` 适配函数

**Files:** Modify `apps/web/app/api/lib/llm.js`、`apps/web/app/api/lib/knowledge/llm.js`；Test `apps/web/__tests__/llm-single-chain.test.js`、`apps/web/__tests__/llm.test.js`

- [ ] **Step 1: 改测试**：`llm-single-chain.test.js` 整体替换为下列内容（原用例逐条对应：OpenAI 优先、回退到美国 DashScope 且去掉 `response_format`、空输出回退、全失败抛错、无密钥、计量事件、计量故障不影响调用；回退模型名改为 `qwen-turbo`）。`llm.test.js` 中对 `callLLM` 的用例同样补 `task`，信封改用下方 `envelope()`。

```js
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { chatCompletion, callLLM, setLLMMeter } from "../app/api/lib/llm.js";
import { chatCompletion as reExported } from "../app/api/lib/knowledge/llm.js";

const MESSAGES = [{ role: "system", content: "s" }, { role: "user", content: "hi" }];
const envelope = (content, model = "gpt-4o-mini") => () => Response.json({ model, choices: [{ finish_reason: "stop", message: { content } }] });
const fail = status => () => new Response("boom", { status });
const seq = (...fns) => { const f = vi.fn(); for (const x of fns) f.mockImplementationOnce(async () => x()); return f; };
beforeEach(() => { vi.unstubAllEnvs(); vi.stubEnv("OPENAI_API_KEY", "sk-test"); vi.stubEnv("DASHSCOPE_API_KEY", "ds-test"); vi.stubEnv("DASHSCOPE_TEXT_API_KEY", ""); vi.stubEnv("GEMINI_API_KEY", ""); });
afterEach(() => { vi.unstubAllGlobals(); setLLMMeter(() => {}); });

describe("chatCompletion adapter", () => {
  it("re-export from knowledge/llm.js is the same function", () => { expect(reExported).toBe(chatCompletion); });
  it("requires a task", async () => { await expect(chatCompletion({ messages: MESSAGES })).rejects.toThrow("LLM_TASK_REQUIRED"); });
  it("uses OpenAI first with response_format for grain", async () => {
    vi.stubGlobal("fetch", seq(envelope('{"grains":[]}')));
    expect(await chatCompletion({ task: "grain", messages: MESSAGES })).toBe('{"grains":[]}');
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(JSON.parse(init.body)).toMatchObject({ model: "gpt-4o-mini", max_tokens: 1500, temperature: 0.2, response_format: { type: "json_object" } });
  });
  it("falls back to DashScope-US qwen-turbo with response_format stripped", async () => {
    vi.stubGlobal("fetch", seq(fail(500), envelope('{"grains":[]}', "qwen-turbo")));
    await chatCompletion({ task: "grain", messages: MESSAGES });
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe("https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("qwen-turbo"); expect(body.response_format).toBeUndefined();
  });
  it("treats an empty completion as failure and falls through", async () => {
    vi.stubGlobal("fetch", seq(envelope(""), envelope("recovered")));
    expect(await chatCompletion({ task: "polish", messages: MESSAGES })).toBe("recovered");
  });
  it("throws a sanitized error when all providers fail", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fail(503)()));
    await expect(chatCompletion({ task: "briefing", messages: MESSAGES })).rejects.toMatchObject({ code: "LLM_ALL_FAILED", cls: "server_error" });
  });
  it("throws without any API key", async () => {
    vi.stubEnv("OPENAI_API_KEY", ""); vi.stubEnv("DASHSCOPE_API_KEY", "");
    await expect(chatCompletion({ task: "briefing", messages: MESSAGES })).rejects.toMatchObject({ code: "LLM_NOT_CONFIGURED" });
  });
  it("emits one metering event per logical call with task and final provider", async () => {
    const events = []; setLLMMeter(e => events.push(e));
    vi.stubGlobal("fetch", seq(fail(500), envelope('{"grains":[]}', "qwen-turbo")));
    await chatCompletion({ task: "grain", messages: MESSAGES });
    expect(events.map(e => [e.fn, e.task, e.provider, e.ok])).toEqual([["chatCompletion", "grain", "dashscope_us", true]]);
  });
  it("a broken meter never breaks the call", async () => {
    setLLMMeter(() => { throw new Error("meter down"); });
    vi.stubGlobal("fetch", seq(envelope("fine")));
    await expect(chatCompletion({ task: "polish", messages: MESSAGES })).resolves.toBe("fine");
  });
});
describe("callLLM adapter", () => {
  it("requires a task", async () => { await expect(callLLM({ system: "s", user: "u" })).resolves.toMatchObject({ ok: false, error: "LLM_TASK_REQUIRED" }); });
  it("returns refusal without trying another provider", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope("I cannot do that")()));
    expect(await callLLM({ task: "classify", system: "s", user: "u" })).toMatchObject({ ok: false, error: "refusal" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("passes the caller signal through", async () => {
    const c = new AbortController(); c.abort();
    vi.stubGlobal("fetch", vi.fn());
    expect(await callLLM({ task: "understand", system: "s", user: "u", signal: c.signal })).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
  });
});
```
- [ ] **Step 2: 运行确认失败**：`npx vitest run __tests__/llm-single-chain.test.js __tests__/llm.test.js` → FAIL
- [ ] **Step 3: 实现**：删除 `getProviders`、`callOpenAICompat`、`callGemini`、`KNOWLEDGE_FALLBACK_*`、旧 `callLLM` / `chatCompletion` 主体，以及原第 451 行的 `export function extractJSON`（改为下方从 `llm/client.js` 重新导出，否则重复导出导致语法错误）；`isRefusal` 若 `grep -rn isRefusal apps/web packages` 无其他引用一并删除；保留 `callVision`（及其内部函数）与 `setLLMMeter` 不动。新增：

```js
import { complete } from "./llm/client.js";
import { extractJSON as extract } from "./llm/client.js";
export const extractJSON = extract;

/**
 * Adapter over the unified client (design §6). Return shape unchanged:
 * { ok, data, raw, provider } on success, { ok:false, error } otherwise.
 */
export async function callLLM({ task, system, user, context = [], signal, usage } = {}) {
  if (!task) return { ok: false, error: "LLM_TASK_REQUIRED" };
  const messages = [{ role: "system", content: system }, ...context, { role: "user", content: user }];
  try {
    const r = await complete({ task, messages, signal, usage });
    recordLLMCall({ fn: "callLLM", task, provider: r.provider, model: r.model, ok: true });
    return { ok: true, data: r.json ?? null, raw: r.text, provider: r.provider };
  } catch (error) {
    recordLLMCall({ fn: "callLLM", task, provider: null, ok: false, reason: error.cls });
    return { ok: false, error: error.cls === "refused" ? "refusal" : error.code || "LLM_FAILED" };
  }
}

/** Adapter: returns the raw string, throws on failure (knowledge pipeline semantics). */
export async function chatCompletion({ task, messages, signal, usage } = {}) {
  if (!task) throw new Error("LLM_TASK_REQUIRED");
  const r = await complete({ task, messages, signal, usage });
  recordLLMCall({ fn: "chatCompletion", task, provider: r.provider, model: r.model, ok: true });
  return r.text;
}
```

说明：温度、输出上限、超时改由任务配置决定（首个版本的数值与原调用点相同，见 `seed.js`）；调用点传入的 `max_tokens` / `temperature` / `maxTokens` / `timeout` 被忽略，Step 5 起逐个删除。`isRefusal` 保留导出（`classify.js` 之外若无引用则删除）。
- [ ] **Step 4: 运行确认通过** → PASS
- [ ] **Step 5: Commit**：`git add apps/web/app/api/lib/llm.js apps/web/__tests__/llm-single-chain.test.js apps/web/__tests__/llm.test.js && git commit -m "refactor(llm): callLLM/chatCompletion become task-bound adapters over the unified client"`

### Task L2.2：共用客户端的 6 个调用点

**Files:** Modify `journal/route.js`、`lib/knowledge/classify.js`、`understand/route.js`、`packages/prompt-kit/src/understand-rules.js`、`knowledge-briefing/route.js`、`lib/knowledge/grain-extract.js`；Tests `timeline-journal.test.js`、`knowledge-classify.test.js`、`understand.test.js`、`understand-rules.test.js`、`packages/prompt-kit/prompt-kit.test.mjs`、`grain-extract.test.js`

- [ ] **Step 1: 改测试**（每个测试文件断言注入函数收到正确 `task`）：
  - `knowledge-classify.test.js`：mock 的 `callLLM` 断言 `classifyContent` 调用参数含 `task: 'classify'`，`generateTitle` 含 `task: 'title'`；新增“纯文本标题被采用”：mock 返回 `{ ok: true, raw: '周报计划' }` → `generateTitle` 返回 `'周报计划'`。
  - `understand-rules.test.js` / `prompt-kit.test.mjs`：`semanticMatchCandidates` 调用 `callLLM` 时含 `task: 'understand_match'`。
  - `understand.test.js`：mock 的 `callLLM` 收到 `task: 'understand'`。
  - `grain-extract.test.js`：注入的 `chatCompletion` 收到 `task: 'grain'`。
  - `timeline-journal.test.js`（或新建 `journal-route.test.js`）：`refine` 调用 `chatCompletion` 时含 `task: 'polish'`。
  - briefing：新建 `__tests__/knowledge-briefing-task.test.js`，mock `../app/api/lib/knowledge/llm.js`，断言 `chatCompletion` 收到 `task: 'briefing'`。
- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现**（每处只加 `task`，删除被配置接管的参数）：

```js
// journal/route.js
refine: body.refine === false ? null : (draft) => chatCompletion({
  task: "polish",
  signal: request.signal,
  messages: [
    { role: "system", content: "将事实日记润色成简洁、克制的第一人称中文日记。不得添加未提供的事件或判断，只返回正文。" },
    { role: "user", content: draft },
  ],
}),
// classify.js — classifyContent
const result = await callLLM({ task: "classify", system: CLASSIFY_SYSTEM, user: `标题: ${title}\n\n内容摘要:\n${truncatedContent}` });
// classify.js — generateTitle
const result = await callLLM({ task: "title", system: "根据以下文字内容，生成一个简短的中文标题（10字以内）。只返回标题文字，不要任何额外内容。", user: text.slice(0, 2000) });
// understand/route.js — one recorder and the request signal for classification and semantic matching
const usage = usageRecorder();   // import { usageRecorder } from "../lib/llm/usage.js";
const llm = opts => callLLM({ ...opts, signal: request.signal, usage });
const llmResult = await llm({ task: "understand", system: buildUnderstandSystemPrompt(today), user: userMsg, context: memory });
// …lines 123 and 128:
semanticMatch: (keyword, candidates) => semanticMatchCandidates(keyword, candidates, { callLLM: llm }),
// understand-rules.js
const result = await callLLM({ task: "understand_match", system: `从以下列表中选出最匹配"${keyword}"的一项，只返回序号数字。如果没有匹配，返回 0。`, user: titles });
// knowledge-briefing/route.js
const raw = await chatCompletion({ task: "briefing", signal: request.signal, messages: [ /* 原有 system 与 user 不变 */ ] });
// grain-extract.js
raw = await chatCompletion({ task: "grain", messages: buildPrompt(item.title, content) });
```

`understand/route.js` 中对 `llmResult.error === "OPENAI_API_KEY 未配置"` 的分支改为 `llmResult.error === "LLM_NOT_CONFIGURED"`（503 文案不变）。
`classifyContent` / `generateTitle` / `extractGrains` 增加可选 `signal` 参数并透传（`classifyContent({ title, content }, { signal } = {})` 等）。
中间服务层一并贯穿：`knowledge-save/route.js:100` 改为 `.save(payload, { userId, signal: request.signal })`；`services/knowledge-save.js` 的 `save(payload, opts)` 把 `opts.signal` 传到第 417–418 行 `generateTitle(content, { signal })` 与 `classify({ title, content }, { signal })`（该服务注入的 `classify` 依赖同样接收第二个参数）。
`grep -rn "generateTitle(\|classifyContent(\|classify(\|extractGrains(" apps/web/app` 逐处核对：有 `request` 的调用点全部传 `request.signal`，无请求上下文的后台 worker 不传。测试：`knowledge-save` 服务测试新增“已中止的 signal 传到 generateTitle 与 classify”。测试：`understand.test.js` 新增“分类与语义匹配都带上请求的 signal 与同一个 usage 记录器”（断言 mock 的 `callLLM` 每次调用参数的 `signal === request.signal`，且两次调用的 `usage` 为同一对象）。取消后不再发起付费请求由 L1.6 客户端测试（已中止的 signal → 0 次 `fetch`）与 L2.1 适配测试（“passes the caller signal through”）覆盖。
- [ ] **Step 4: 运行确认通过**：`npx vitest run` 与 `node --test packages/prompt-kit/prompt-kit.test.mjs`（以包内现有测试命令为准）→ PASS
- [ ] **Step 5: Commit**：显式 `git add` 上述 6 个源文件与测试，`git commit -m "refactor(llm): shared-client call sites pass their task"`

### Task L2.3：3 个直连调用点

**Files:** Modify `portal-translate/route.js`、`reschedule/route.js`、`voice-command/route.js`；Tests 新建 `__tests__/llm-direct-routes.test.js`，并更新 `voice-command-mac-queue.test.js`

- [ ] **Step 1: 写失败测试** `llm-direct-routes.test.js`（各路由的鉴权依赖按现有测试方式 mock）：对每个路由 `vi.stubGlobal('fetch')` 返回 OpenAI 信封，断言：请求 URL 为 `https://api.openai.com/v1/chat/completions`、请求体 `model:'gpt-4o-mini'`、各自参数（portal：`max_tokens:4096` 且无 `temperature`；reschedule：`max_tokens:120, temperature:0`；voice：`max_tokens:500`、`response_format:{type:'json_object'}` 且无 `temperature`）；上游 500 时 portal/reschedule 返回 502 且响应体**不含**上游原文；缺 `OPENAI_API_KEY` 时返回 503 `LLM_NOT_CONFIGURED`；voice 在模型输出非 JSON 时仍返回原来的“抱歉，我没能理解您的指令…”响应；reschedule 在首个模型输出非 JSON 时回退到下一个模型（用量记 `invalid_output`），全部非 JSON 时返回 502 且响应体不含模型输出；portal 的外层异常不再返回 `String(err)`。
- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现**

```js
// portal-translate/route.js（替换 apiKey 检查与 fetch 段）
import { complete } from "../lib/llm/client.js";
// ...
let translated;
try {
  translated = (await complete({ task: "portal_translate", signal: request.signal, messages: [{ role: "system", content: systemPrompt }, { role: "user", content: text }] })).text;
} catch (error) {
  return NextResponse.json({ error: error.code || "LLM_FAILED" }, { status: error.code === "LLM_NOT_CONFIGURED" ? 503 : 502 });
}
return NextResponse.json({ translated });

// reschedule/route.js — import { complete } from "../lib/llm/client.js";
// 删除第 16 行附近的 OPENAI_API_KEY 检查；替换 fetch 段；JSON 解析失败不回传模型输出
let raw;
try {
  // Text mode keeps the seed request (no response_format); the validator makes malformed JSON
  // a fallback-eligible invalid_output inside the client instead of a success.
  raw = (await complete({ task: "reschedule", signal: request.signal, validate: t => JSON.parse(t),
    messages: [{ role: "system", content: systemPrompt }, { role: "user", content: transcript.trim() }] })).text;
} catch (error) {
  console.error("[reschedule] LLM failed:", error.code);
  return NextResponse.json({ error: "LLM 调用失败", code: error.code }, { status: error.code === "LLM_NOT_CONFIGURED" ? 503 : 502 });
}
let parsed;
try { parsed = JSON.parse(raw); } catch { return NextResponse.json({ error: "LLM_INVALID_OUTPUT" }, { status: 502 }); }
// 其后的 "null" 字符串清洗与返回保持不变；外层 catch 改为返回 { error: "RESCHEDULE_FAILED" }，不再 String(err)

// voice-command/route.js — import { complete } from "../lib/llm/client.js";（替换 apiKey 检查、fetch 与 JSON.parse 段）
let intent;
try {
  intent = (await complete({ task: "voice_command", signal: request.signal, messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: transcript }] })).json;
} catch (error) {
  if (error.code === "LLM_NOT_CONFIGURED") return NextResponse.json({ error: "LLM_NOT_CONFIGURED" }, { status: 503 });
  if (error.cls === "invalid_output") {
    return NextResponse.json({ action: "unknown", params: {}, response: "抱歉，我没能理解您的指令。您可以说：加目标、记日记、查日程。" });
  }
  return NextResponse.json({ error: error.code || "LLM_FAILED" }, { status: 502 });
}
```

（行为变化：上游错误原文不再回传给客户端，符合设计 §9 第 4 条。）
- [ ] **Step 4: 运行确认通过** → PASS
- [ ] **Step 5: Commit**：`git commit -m "refactor(llm): portal-translate, reschedule and voice-command use the unified client"`（显式 add 三个路由与测试）

### Task L2.4：翻译（产物任务）

**Files:** Modify `lib/knowledge/translation-artifacts.js`、`knowledge-translate/route.js`；Tests `knowledge-translate.test.js`、`knowledge-translation-auth.test.js`，新建 `__tests__/translation-contract.test.js`

- [ ] **Step 1: 写失败测试** `translation-contract.test.js`

```js
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { translationContract, recipeForContract } from '../app/api/lib/knowledge/translation-artifacts.js';
import { resolveTask } from '../app/api/lib/llm/client.js';

const CURRENT = 'bilingual-v1:bcb3b71683b8661864d5b7a5ad9d840c4b7e751b9bb8c4bf056b0f238dcb3f70';
beforeEach(() => { vi.stubEnv('OPENAI_API_KEY', 'sk'); });
describe('translation contract from snapshot', () => {
  it('reproduces the current recipe byte-for-byte under the seed', async () => {
    const s = await resolveTask('translate');
    expect(recipeForContract(translationContract(s.attempts[0]))).toBe(CURRENT);
  });
  it('changes the recipe when model, temperature or max_tokens change', async () => {
    const a = (await resolveTask('translate')).attempts[0];
    for (const o of [{ name: 'gpt-4.1-mini' }, { params: { ...a.params, temperature: 0.2 } }, { params: { ...a.params, max_tokens: 8000 } }]) {
      expect(recipeForContract(translationContract({ ...a, ...o }))).not.toBe(CURRENT);
    }
  });
});
```

并在 `knowledge-translate.test.js` 新增：
  - SSE 格式正确但段落编号不完整时，本批用量记为失败（`invalid_output`），不记成功；流在 `finish_reason` 之前结束记为 `truncated`；请求被取消记为 `aborted`；
  - 配置在批次之间被保存（`__setConfigLoaderForTests` 在第一批 `fetch` 调用后切换为 `models:['deepseek:…']` 的配置），全部批次仍发往首个快照的 URL、发布时 `p_recipe` 等于首个快照的 recipe；
  - 缺 key 且无已有产物返回 503 `LLM_NOT_CONFIGURED`；缺 key 但有匹配产物时照常复用（不发起 `fetch`）；
  - 已有产物（recipe 匹配）不发起任何 `fetch`（原有用例保留）。
- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现 `translation-artifacts.js`**：保留 `prompt`、`recipeForContract`、`translationTarget`、`byteLength` 等；把常量契约改为由快照生成，并把 recipe 作为参数传入读取路径：

```js
import { adaptedSystemPrompt, requestParameters } from '../llm/adapt.js';
const BASE = Object.freeze({ version: 'bilingual-v1',
  rules: 'split-v1: fenced-code/frontmatter/image/heading preserved; prose length>5; zh ratio>0.3; original then empty block then translation joined with double newline',
  batchSize: 25 });
// Contract = what is actually sent for this snapshot attempt (design §8). Key order preserved
// so the seed configuration yields the historical recipe byte-for-byte.
export function translationContract(attempt) {
  return Object.freeze({ version: BASE.version, rules: BASE.rules, provider: attempt.provider, model: attempt.name, batchSize: BASE.batchSize,
    parameters: Object.freeze(requestParameters(attempt, 'stream')),
    prompts: Object.freeze({ zh: adaptedSystemPrompt(attempt, 'stream', prompt('English', 'Chinese')), en: adaptedSystemPrompt(attempt, 'stream', prompt('Chinese', 'English')) }) });
}
export const TRANSLATION_BATCH_SIZE = BASE.batchSize;
export const translationPromptHash = (contract, target) => hash(contract.prompts[target]);
export function artifactMatches(a, source, contract, target = translationTarget(source.body)) {
  return !!a && a.item_id === source.item_id && a.revision_id === source.revision_id
    && a.body_hash === source.body_hash && a.target_language === target && a.recipe_version === recipeForContract(contract)
    && a.provider === contract.provider && a.model === contract.model
    && a.prompt_hash === translationPromptHash(contract, target) && typeof a.bilingual_body === 'string';
}
export async function translationPreflight(sb, userId, id, contract) {
  const recipe = recipeForContract(contract);
  const { data, error } = await sb.rpc('knowledge_translation_preflight', { p_user: userId, p_saved_id: id, p_recipe: recipe });
  // ...原有校验不变...
  data.target_language = translationTarget(data.body);
  data.recipe_version = recipe;
  data.artifacts = data.artifacts.filter(a => artifactMatches(a, data, contract));
  return data;
}
```

**读取方同步迁移**：`app/api/knowledge-content/route.js:33` 改为

```js
import { resolveTask } from "../lib/llm/client.js";
import { UUID, translationPreflight, translationContract } from "../lib/knowledge/translation-artifacts.js";
// …
const snapshot = await resolveTask('translate');   // 在原 try 内：配置不可读 → translationStatus 'unavailable'
source = await translationPreflight(sb, userId, id, translationContract(snapshot.primary));
```

并在其测试（`grep -ln knowledge-content apps/web/__tests__`）新增“无 provider key 时仍返回匹配的已有译文”。
删除导出 `TRANSLATION_CONTRACT`、`TRANSLATION_RECIPE`、`TRANSLATION_MODEL`；`grep -rn "TRANSLATION_CONTRACT\|TRANSLATION_RECIPE\|TRANSLATION_MODEL" apps/web` 的其余引用（组件、测试）改用 `translationContract` 或服务端返回的 `recipe_version`。
- [ ] **Step 4: 实现 `knowledge-translate/route.js`**：在 `readTranslationRequest` 之后、预检之前解析一次快照，贯穿全部批次与发布：

```js
import { resolveTask, complete } from "../lib/llm/client.js";
import { usageRecorder } from "../lib/llm/usage.js";
// ...
let snapshot, contract;
try {
  id = await readTranslationRequest(request);
  snapshot = await resolveTask('translate');
  contract = translationContract(snapshot.primary);   // 无 key 时已有产物仍可复用
  sb = getServiceSupabase();
  source = await translationPreflight(sb, userId, id, contract);
  // ...原有正文与大小检查...
}
const recipe = recipeForContract(contract);
const systemPrompt = contract.prompts[toLang];   // 已是适配后的提示词
const promptHash = translationPromptHash(contract, toLang);
const existing = source.artifacts.find(a => artifactMatches(a, source, contract, toLang));
const usage = usageRecorder();
// 原 “!existing && !apiKey → 503” 改为：
if (!existing && snapshot.attempts[0]?.model_id !== snapshot.primary.model_id) return Response.json({ error: 'LLM_NOT_CONFIGURED' }, { status: 503 });
// publish(): p_recipe: recipe, p_provider: contract.provider, p_model: contract.model, p_prompt_hash: promptHash；
//            发布结果校验改为 artifactMatches(data.artifact, source, contract, toLang)（原第 99 行第三个参数是 toLang，必须改）；
//            返回的 source_revision.recipe_version 用 recipe
// 全文检查：grep -n "artifactMatches(" 路由与组件，每处都传 contract
// 批次循环内替换 fetch：
const call = await complete({ snapshot, usage, signal: request.signal,
  messages: [{ role: 'system', content: contract.prompts[toLang] }, { role: 'user', content: numbered }] })
  .catch(error => { throw new Error(error.code || 'TRANSLATION_PROVIDER_ERROR'); });
let rawTranslation, translations;
// Stream phase: termination/provider/caller errors. Validation phase: paragraph numbering.
try {
  rawTranslation = await readTranslationStream(call.body, batchChars => controller.enqueue(encoder.encode(`data: ${JSON.stringify({ progress: completedChars + batchChars })}\n\n`)));
} catch (error) {
  call.finish(false, request.signal.aborted ? 'aborted' : error.message === 'TRANSLATION_INCOMPLETE' ? 'truncated'
    : error.message === 'TRANSLATION_PROVIDER_ERROR' ? 'server_error' : error.name === 'TimeoutError' ? 'timeout'
    : error.name === 'TypeError' || error.name === 'AbortError' ? 'network' : 'invalid_output');
  throw error;
}
try { translations = parseNumberedTranslations(rawTranslation, batch.length); }
catch (error) { call.finish(false, 'invalid_output'); throw error; }
call.finish(true);   // 输出校验通过后才记成功
// 其后原来的 `const translations = parseNumberedTranslations(...)` 删除，直接使用上面的 translations
```

注意：`complete` 内部对系统消息再做一次 `adaptedSystemPrompt`；翻译为 `stream` 输出模式，适配为恒等，不会重复追加。删除 `OPENAI_API_KEY` 检查；`createTranslationBatches` 默认批大小改用 `TRANSLATION_BATCH_SIZE`。
- [ ] **Step 5: 运行确认通过**：`npx vitest run __tests__/translation-contract.test.js __tests__/knowledge-content*.test.js __tests__/knowledge-translate.test.js __tests__/knowledge-translation-auth.test.js __tests__/knowledge-translation-*.test.jsx` → PASS；`node scripts/test-knowledge-translation-db.mjs` → PASS（RPC 未改）
- [ ] **Step 6: Commit**：`git commit -m "refactor(translate): contract and recipe derived from one snapshot across all batches"`（显式 add）

### Task L2.5：摘要（产物任务）

**Files:** Modify `lib/knowledge/digest-artifacts.js`、`knowledge-digest-article/route.js`；Tests `knowledge-digest-api.test.js`，新建 `__tests__/digest-contract.test.js`

- [ ] **Step 1: 写失败测试** `digest-contract.test.js`

```js
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { digestContract, digestRecipe, digestProvenance } from '../app/api/lib/knowledge/digest-artifacts.js';
import { resolveTask } from '../app/api/lib/llm/client.js';

const RECIPE = 'digest-v2:eaf0b7d5dc05dc45c306bfa5dcd46bfc1999fa41f9328d741de20f5843bd37c4';
const PROMPT_HASH = '95d0cef94f4584a320353de252156d50a0d4f9bf6cb76e4884b3a13785c7a8c8';
beforeEach(() => { vi.stubEnv('OPENAI_API_KEY', 'sk'); });
describe('digest contract from snapshot', () => {
  it('reproduces the current recipe and provenance under the seed', async () => {
    const a = (await resolveTask('digest')).attempts[0];
    expect(digestRecipe(digestContract(a))).toBe(RECIPE);
    expect(digestProvenance(digestContract(a))).toEqual({ recipe_version: RECIPE, provider: 'openai', model: 'gpt-4o-mini-2024-07-18', prompt_hash: PROMPT_HASH });
  });
  it('json_needs_keyword changes recipe and prompt_hash; json_mode changes only the recipe', async () => {
    const a = (await resolveTask('digest')).attempts[0];
    const kw = digestProvenance(digestContract({ ...a, json_needs_keyword: true }));
    expect(kw.recipe_version).not.toBe(RECIPE); expect(kw.prompt_hash).not.toBe(PROMPT_HASH);
    const jm = digestProvenance(digestContract({ ...a, json_mode: false }));
    expect(jm.recipe_version).not.toBe(RECIPE); expect(jm.prompt_hash).toBe(PROMPT_HASH);
  });
});
```

并在 `knowledge-digest-api.test.js`：
  - 文件顶部 `beforeAll` 中 `vi.stubEnv('OPENAI_API_KEY','sk')` 后计算 `SEED_ATTEMPT = (await resolveTask('digest')).attempts[0]`、`PROV = digestProvenance(digestContract(SEED_ATTEMPT))`；`recipe:PROVENANCE` 改为 `recipe:PROV`，`CONTRACT.model` 改为 `'gpt-4o-mini-2024-07-18'`，`RECIPE` 改为 `PROV.recipe_version`；
  - “timeout/abort covers a stalled body…” 用例：`boundedJSON` 部分不变；两处 `generateDigest('original', null, fetcher)` 改为 `vi.stubGlobal('fetch', fetcher)` 后调用 `generateDigest('original', null, snapshot)`，其中停滞用例的 `snapshot = Object.freeze({ ...s, deadline_ms: 1500, attempts: s.attempts.map(a => ({ ...a, attempt_timeout_ms: 1000 })) })`（真实计时 1 秒，不用假计时器——`AbortSignal.timeout` 不受假计时器驱动），期望 `{ status: 504 }`；超大信封用例期望仍为 `DIGEST_TOO_LARGE`；
  - “rejects actual model drift and truncated…” 用例同样改为 `stubGlobal('fetch')` + `generateDigest('original', null, s)`；
  - 用量写入在 setup 中已被丢弃，不会消耗排队的 `rpc` mock；
  - 把 `CONTRACT` 引用换成 `digestContract((await resolveTask('digest')).attempts[0])`；新增“领取之后保存新配置，发布仍用领取时的 provenance”（在 `claim` 的 RPC mock 里调用 `__setConfigLoaderForTests` 切换配置，断言 `publish` 调用的 `p_recipe` 与 `claim` 相同）、“返回模型不符 → `DIGEST_PROVIDER_INVALID` 502”、“缺 key → 503 `DIGEST_PROVIDER_UNAVAILABLE`”。
- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现 `digest-artifacts.js`**

```js
import { adaptedSystemPrompt, requestParameters } from '../llm/adapt.js';
import { complete } from '../llm/client.js';
export function digestContract(attempt) {
  return Object.freeze({ version: 'digest-v2', provider: attempt.provider, model: attempt.name, prompt: adaptedSystemPrompt(attempt, 'json', PROMPT),
    maxBody: MAX_BODY, maxOutput: MAX_OUTPUT, maxEnvelope: MAX_ENVELOPE, timeoutMs: attempt.attempt_timeout_ms,
    validation: 'strict-v1;zh-ratio>.3;chars-no-whitespace;minutes-400zh-1000en', parameters: Object.freeze(requestParameters(attempt, 'json')) });
}
export const digestRecipe = contract => `${contract.version}:${hash(JSON.stringify(contract))}`;
export const digestProvenance = contract => Object.freeze({ recipe_version: digestRecipe(contract), provider: contract.provider, model: contract.model, prompt_hash: hash(contract.prompt) });
export async function generateDigest(body, signal, snapshot) {
  const lang = metadata(body).lang;
  try {
    const r = await complete({ snapshot, signal, messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: body }], validate: v => validateDigest(v, lang) });
    return { ...r.json, ...metadata(body) };
  } catch (error) {
    // Keep the existing route error contract: cancel/timeout 504, oversize 413, invalid 502.
    if (error.cls === 'aborted' || error.cls === 'timeout' || signal?.aborted) throw fail('DIGEST_CANCELLED', 504);
    if (error.code === 'LLM_NOT_CONFIGURED') throw fail('DIGEST_PROVIDER_UNAVAILABLE');
    if (error.lastCode === 'LLM_RESPONSE_TOO_LARGE') throw fail('DIGEST_TOO_LARGE', 413);
    throw fail(['invalid_output', 'truncated'].includes(error.cls) ? 'DIGEST_PROVIDER_INVALID' : 'DIGEST_PROVIDER_FAILED', 502);
  }
}
export async function digestRPC(sb, user, id, action, provenance, pins = null, token = null, digest = null) {
  const { data, error } = await sb.rpc('knowledge_digest_access', { p_user: user, p_saved: id, p_action: action, p_recipe: provenance, p_pins: pins, p_token: token, p_digest: digest });
  // ...原有校验不变，其中 PROVENANCE 换成参数 provenance...
}
```

删除常量 `CONTRACT`、`RECIPE`、`PROVENANCE` 与 `boundedJSON` 之外不再使用的 `generateDigest` 旧实现（`boundedJSON` 仍被路由用于读请求体，保留）。`MAX_ENVELOPE` 保留（契约字段 + `TASKS.digest.maxResponseBytes` 同值 131072）。
- [ ] **Step 4: 实现路由**：在 `load` 之前解析快照，贯穿领取、生成与发布：

```js
import { resolveTask } from '../lib/llm/client.js';
import { digestContract, digestProvenance } from '../lib/knowledge/digest-artifacts.js';
// ...鉴权与输入校验之后：
// Cache-only reads keep working without a provider key: provenance comes from the configured
// primary model; generation additionally needs a keyed attempt for that same model.
const snapshot = await resolveTask('digest').catch(() => null);
if (!snapshot) throw fail('DIGEST_UNAVAILABLE');
const provenance = digestProvenance(digestContract(snapshot.primary));
const source = await digestRPC(sb, userId, input.id, 'load', provenance);
// …原有 cached/load 返回不变；生成前（原 OPENAI_API_KEY 检查处）：
if (snapshot.attempts[0]?.model_id !== snapshot.primary.model_id) throw fail('DIGEST_PROVIDER_UNAVAILABLE');
// ...claim: digestRPC(sb, userId, input.id, 'claim', provenance, source.pins)
// ...generate: generateDigest(source.body, request.signal, snapshot)
// ...publish: digestRPC(sb, userId, input.id, 'publish', provenance, source.pins, claim.token, digest)
```

原 `process.env.OPENAI_API_KEY` 检查被上面的 `attempts[0]` 检查替代（位置相同：`load` 之后、`claim` 之前），因此现有“无 key 时只做一次 load RPC”的用例（`knowledge-digest-api.test.js:84`）保持原断言不变。
- [ ] **Step 5: 运行确认通过**：`npx vitest run __tests__/digest-contract.test.js __tests__/knowledge-digest-*.test.js*` → PASS；`node scripts/test-knowledge-digest-db.mjs` → PASS
- [ ] **Step 6: Commit**：`git commit -m "refactor(digest): provenance derived from one snapshot spanning load, claim and publish"`（显式 add）

### Task L2.6：残留检查、全量验证、Codex 审计、PR

- [ ] 残留检查：`grep -rn "api.openai.com\|generativelanguage\|dashscope" apps/web/app apps/web/lib packages --include=*.js | grep -v "lib/llm/providers.js" | grep -v "lib/llm.js"` → 只剩 `callVision`（`lib/llm.js`）、`embed.js`、语音/TTS 等设计排除项；逐条核对
- [ ] `grep -rn "chatCompletion(\|callLLM(" apps/web/app apps/web/__tests__ packages | grep -v "task:"` → 无结果（除适配函数定义本身与断言“requires a task”的用例）；评测脚本 `apps/web/__tests__/eval/classify.eval.js:95` 补 `task: 'understand'`（`npm run test:eval` 需真实 key，不在 CI 中运行，改动后只做语法检查 `node --check`）
- [ ] `npx vitest run`、`npm run build`、`node scripts/test-knowledge-translation-db.mjs`、`node scripts/test-knowledge-digest-db.mjs`、`node scripts/test-llm-config-db.mjs` → 全部 PASS
- [ ] Codex 审计至无 P1/P2 → 显式暂存、推送、PR（`refactor(llm): route all PA text calls through the unified client (L2)`）、bind_pr + set_monitor
- [ ] 合并部署后生产核对（owner 已授权的只读查询与一次日记润色）：`llm_usage_summary(1)` 出现 `polish` / `dashscope_cn` / `qwen-flash` 行；翻译与摘要已有产物仍命中（打开一篇已有译文、一篇已有摘要，确认无新 `usage` 行）

---

## 工作包 L3：后台接口与页面

基于合并 L1 后的 `origin/main` 新建 `codex/llm-config-admin`（可与 L2 并行）。

### Task L3.1：后台服务与接口

**Files:** Create `apps/web/app/api/lib/llm/admin.js`、`apps/web/app/api/llm-config/route.js`；Test `apps/web/__tests__/llm-admin.test.js`

- [ ] **Step 1: 写失败测试**

```js
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createLlmAdminHandler } from '../app/api/lib/llm/admin.js';
import { SEED } from '../app/api/lib/llm/seed.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const req = (body, headers = {}) => new Request('https://pa.example/api/llm-config', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://pa.example', ...headers }, body: JSON.stringify(body) });
let rpc, handler, testModel;
beforeEach(() => {
  rpc = vi.fn(async (name) => ({ data: { llm_config_current: { version: 7, config: structuredClone(SEED) }, llm_config_save: { ok: true, version: 8 }, llm_test_reserve: { ok: true, remaining: 19 }, llm_usage_summary: { days: 7, rows: [] }, llm_config_history: [] }[name], error: null }));
  testModel = vi.fn(async () => ({ text: 'ok', provider: 'openai', model: 'gpt-4o-mini', usage: { input: 1, output: 1 } }));
  handler = createLlmAdminHandler({ env: () => ({ OWNER_USER_ID: OWNER, OPENAI_API_KEY: 'sk-secret-value' }), authenticate: async () => ({ userId: OWNER, source: 'session' }), supabase: () => ({ rpc }), testModel });
});
describe('llm admin api', () => {
  it.each([
    [{ userId: OWNER, source: 'integration_token' }], [{ userId: OWNER, source: 'inbox_token' }], [{ userId: OWNER, source: 'cron' }],
    [{ userId: OWNER, source: 'owner_fallback' }], [{ userId: '22222222-2222-4222-8222-222222222222', source: 'session' }], [{ userId: null, source: null }],
  ])('rejects %o', async identity => {
    const h = createLlmAdminHandler({ env: () => ({ OWNER_USER_ID: OWNER }), authenticate: async () => identity, supabase: () => ({ rpc }), testModel });
    expect((await h(req({ action: 'load' }))).status).toBe(403); expect(rpc).not.toHaveBeenCalled();
  });
  it('rejects cross-site, foreign origin, non-JSON and oversized bodies', async () => {
    expect((await handler(req({ action: 'load' }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await handler(req({ action: 'load' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await handler(new Request('https://pa.example/api/llm-config', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }))).status).toBe(415);
    expect((await handler(req({ action: 'save', note: 'x'.repeat(70000) }))).status).toBe(413);
  });
  it('load returns config, provider status without key values, and task catalogue', async () => {
    const r = await (await handler(req({ action: 'load' }))).json();
    expect(r.version).toBe(7);
    expect(r.providers.find(p => p.id === 'openai')).toEqual({ id: 'openai', base: 'https://api.openai.com/v1', key_names: ['OPENAI_API_KEY'], key_in_use: 'OPENAI_API_KEY', configured: true });
    expect(JSON.stringify(r)).not.toContain('sk-secret-value');
  });
  it('save validates the whole document before any write and passes expected_version', async () => {
    const bad = structuredClone(SEED); bad.tasks.digest.models.push('openai:gpt-4o-mini');
    const res = await handler(req({ action: 'save', expected_version: 7, config: bad, note: '' }));
    expect(res.status).toBe(422); expect((await res.json()).details).toContain('tasks.digest.models');
    expect(rpc).not.toHaveBeenCalledWith('llm_config_save', expect.anything());
    const good = structuredClone(SEED); good.tasks.polish.temperature = 0.1;
    expect(await (await handler(req({ action: 'save', expected_version: 7, config: good, note: 'x' }))).json()).toMatchObject({ ok: true, version: 8 });
    expect(rpc).toHaveBeenCalledWith('llm_config_save', expect.objectContaining({ p_actor: OWNER, p_expected: 7, p_summary: { changed: ['tasks.polish.temperature'] } }));
  });
  it('reserves quota before a paid test call and refuses when exhausted', async () => {
    await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini' }));
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(testModel.mock.invocationCallOrder[0]);
    rpc.mockImplementation(async () => ({ data: { ok: false, code: 'LLM_TEST_RATE_LIMITED' }, error: null }));
    expect((await handler(req({ action: 'test', model_id: 'openai:gpt-4o-mini' }))).status).toBe(429);
    expect(testModel).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现 `admin.js`**

```js
import { LLMError } from './errors.js';
import { PROVIDERS, providerKey } from './providers.js';
import { TASKS } from './tasks.js';
import { validateConfig } from './validate.js';
import { invalidateConfigCache } from './config.js';
import { usageRecorder, costMicroCny } from './usage.js';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' } });
const fail = (code, status) => Object.assign(new Error(code), { status });
async function readJson(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw fail('JSON_REQUIRED', 415);
  const reader = request.body?.getReader(); if (!reader) throw fail('INVALID_INPUT', 422);
  const parts = []; let size = 0, timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(fail('INPUT_TIMEOUT', 408)), 5000); });
  try {
    for (;;) { const { done, value } = await Promise.race([reader.read(), deadline]); if (done) break; size += value.length; if (size > 65536) throw fail('INPUT_LIMIT', 413); parts.push(Buffer.from(value)); }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch (e) { if (e.status) throw e; throw fail('INVALID_INPUT', 422); }
  finally { clearTimeout(timer); reader.cancel().catch(() => {}); }
}
export function changedPaths(a, b, base = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) return [base];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => changedPaths(a[k], b[k], base ? `${base}.${k}` : k));
}
const rpcData = async (sb, name, args) => { const { data, error } = await sb.rpc(name, args); if (error) throw fail('LLM_ADMIN_UNAVAILABLE', 503); return data; };
// Design §11: verified owner browser session only; same-origin; bounded input.
export function createLlmAdminHandler({ env, authenticate, supabase, testModel }) {
  return async request => {
    try {
      const config = env();
      const origin = request.headers.get('origin');
      if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== new URL(request.url).origin)) throw fail('ORIGIN_REJECTED', 403);
      const identity = await authenticate(request);
      if (!UUID.test(identity?.userId || '') || identity.source !== 'session' || !UUID.test(config.OWNER_USER_ID || '') || identity.userId !== config.OWNER_USER_ID) throw fail('SESSION_REQUIRED', 403);
      const input = await readJson(request);
      const sb = supabase();
      switch (input?.action) {
        case 'load': {
          const current = await rpcData(sb, 'llm_config_current');
          const providers = Object.entries(PROVIDERS).map(([id, p]) => { const k = providerKey(id, config); return { id, base: p.base, key_names: [...p.keys], key_in_use: k?.name ?? null, configured: !!k }; });
          return reply({ ok: true, version: current.version, config: current.config, providers, tasks: TASKS });
        }
        case 'save': case 'restore': {
          if (!Number.isSafeInteger(input.expected_version) || (input.note != null && (typeof input.note !== 'string' || input.note.length > 500))) throw fail('INVALID_INPUT', 422);
          let next = input.config;
          if (input.action === 'restore') {
            if (!Number.isSafeInteger(input.from_version)) throw fail('INVALID_INPUT', 422);
            const history = await rpcData(sb, 'llm_config_history', { p_limit: 50 });
            next = history.find(h => h.version === input.from_version)?.config;
            if (!next) throw fail('LLM_VERSION_NOT_FOUND', 404);
          }
          let valid;
          try { valid = validateConfig(next); } catch (e) { if (e instanceof LLMError) return reply({ ok: false, code: e.code, details: e.details }, 422); throw e; }
          const current = await rpcData(sb, 'llm_config_current');
          const changed = changedPaths(current.config, valid).slice(0, 200);
          const note = input.action === 'restore' ? `restore v${input.from_version}${input.note ? `: ${input.note}` : ''}` : (input.note || null);
          const saved = await rpcData(sb, 'llm_config_save', { p_actor: identity.userId, p_expected: input.expected_version, p_config: valid, p_note: note, p_summary: { changed } });
          if (!saved.ok) return reply(saved, 409);
          invalidateConfigCache();
          return reply(saved);
        }
        case 'history': return reply({ ok: true, versions: await rpcData(sb, 'llm_config_history', { p_limit: 50 }) });
        case 'usage': {
          if (![1, 7, 30].includes(input.days)) throw fail('INVALID_INPUT', 422);
          return reply({ ok: true, ...(await rpcData(sb, 'llm_usage_summary', { p_days: input.days })) });
        }
        case 'test': {
          if (typeof input.model_id !== 'string' || input.model_id.length > 140) throw fail('INVALID_INPUT', 422);
          const reserved = await rpcData(sb, 'llm_test_reserve', { p_actor: identity.userId });
          if (!reserved.ok) return reply(reserved, 429);
          const started = Date.now();
          try {
            const r = await testModel(input.model_id, usageRecorder(), request.signal);
            const current = await rpcData(sb, 'llm_config_current');
            const price = current.config.models[input.model_id]?.price;
            const cost = price ? costMicroCny({ input: r.usage?.input ?? null, output: r.usage?.output ?? null }, price.input, price.output) : null;
            return reply({ ok: true, provider: r.provider, model: r.model, response_model: r.response_model ?? null, latency_ms: Date.now() - started, usage: r.usage, cost_micro_cny: cost, text: r.text.slice(0, 40) });
          } catch (e) { return reply({ ok: false, code: e.code || 'LLM_FAILED', class: e.cls || null, latency_ms: Date.now() - started }, 502); }
        }
        default: throw fail('INVALID_INPUT', 422);
      }
    } catch (error) {
      return reply({ ok: false, code: error.status ? error.message : 'LLM_ADMIN_UNAVAILABLE' }, error.status || 503);
    }
  };
}
```

`app/api/llm-config/route.js`：

```js
import { createLlmAdminHandler } from '../lib/llm/admin.js';
import { resolveAuthorizedUser } from '../lib/auth/resolve-user.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { testModel } from '../lib/llm/client.js';
export const maxDuration = 30;
export const POST = createLlmAdminHandler({ env: () => process.env, authenticate: request => resolveAuthorizedUser(request, { integrationToken: null }), supabase: getServiceSupabase, testModel });
```

- [ ] **Step 4: 运行确认通过** → PASS
- [ ] **Step 5: Commit**：`git commit -m "feat(llm): owner-session admin API with validation, history, usage and reserved test calls"`（显式 add）

### Task L3.2：用量保留期

**Files:** Modify `apps/web/app/api/life-horizon/retention/route.js`；Test 更新该路由现有测试（`grep -ln "life-horizon/retention" apps/web/__tests__`），无则新建 `__tests__/retention-route.test.js`

- [ ] **Step 1: 写失败测试**：mock `getServiceSupabase().rpc`，断言调用了 `llm_usage_retention`，其失败时响应 503 且 `llm` 字段为 `failed`，成功时 200 且 `{ lh:'ok', learning:'ok', llm:'ok' }`。
- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现**

```js
const results=await Promise.allSettled(['pa_lh_prune','brain_learning_prune','llm_usage_retention'].map(name=>getServiceSupabase().rpc(name)));
const states=results.map(r=>r.status==='fulfilled'&&!r.value.error&&r.value.data?.ok?'ok':'failed');
return Response.json({lh:states[0],learning:states[1],llm:states[2]},{status:states.every(s=>s==='ok')?200:503,headers:{'Cache-Control':'no-store'}});
```

- [ ] **Step 4: 运行确认通过** → PASS
- [ ] **Step 5: Commit**：`git commit -m "feat(llm): prune usage older than 180 days in the daily retention cron"`

### Task L3.3：页面

**Files:** Create `apps/web/app/settings/llm/page.jsx`、`apps/web/components/settings/LlmSettings.jsx`；Test `apps/web/__tests__/llm-settings.test.jsx`

- [ ] **Step 1: 写失败测试**（jsdom，mock `fetch` 返回 `load` 数据）

```jsx
// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LlmSettings from '../components/settings/LlmSettings.jsx';
import { SEED } from '../app/api/lib/llm/seed.js';
import { TASKS } from '../app/api/lib/llm/tasks.js';

const loadBody = { ok: true, version: 7, config: structuredClone(SEED), tasks: TASKS, providers: [{ id: 'openai', base: 'https://api.openai.com/v1', key_names: ['OPENAI_API_KEY'], configured: true }] };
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
});
```

- [ ] **Step 2: 运行确认失败** → FAIL
- [ ] **Step 3: 实现页面入口** `app/settings/llm/page.jsx`

```jsx
import { notFound, redirect } from 'next/navigation';
import LlmSettings from '../../../components/settings/LlmSettings.jsx';
import { resolveAuthorizedUser } from '../../api/lib/auth/resolve-user.js';
import { headers } from 'next/headers';
export const dynamic = 'force-dynamic';
export default async function LlmSettingsPage() {
  const identity = await resolveAuthorizedUser(new Request('https://pa.invalid/', { headers: await headers() }), { integrationToken: null });
  if (identity.source !== 'session' || !identity.userId) redirect('/login');
  if (identity.userId !== process.env.OWNER_USER_ID) notFound();
  return <LlmSettings />;
}
```

- [ ] **Step 4: 实现组件** `components/settings/LlmSettings.jsx`（五个分区；所有写入经 `/api/llm-config`；样式沿用站内 CSS 变量）

```jsx
'use client';
import React, { useEffect, useState } from 'react';
const api = async body => { const r = await fetch('/api/llm-config', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const box = { padding: 16, border: '1px solid var(--border, rgba(100,210,255,0.12))', borderRadius: 12, background: 'var(--bg-2, #111a2b)', marginBottom: 16 };
const cny = v => (v == null ? '—' : `¥${(v / 1e6).toFixed(4)}`);
const diff = (a, b, base = '') => (JSON.stringify(a) === JSON.stringify(b) ? [] : (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) ? [base]
  : [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => diff(a[k], b[k], base ? `${base}.${k}` : k)));
const newModel = (provider, name) => ({ provider, name, enabled: true, context_tokens: 128000, max_output_tokens: 8192, json_mode: false, json_needs_keyword: false, stream: false, expect_response_model: null, price: { version: 1, input: null, output: null } });
const num = v => (v === '' ? null : Number(v));
export default function LlmSettings() {
  const [state, setState] = useState(null), [draft, setDraft] = useState(null), [note, setNote] = useState('');
  const [message, setMessage] = useState(''), [details, setDetails] = useState([]), [tab, setTab] = useState('tasks');
  const [history, setHistory] = useState([]), [usage, setUsage] = useState(null), [tests, setTests] = useState({});
  const [addProvider, setAddProvider] = useState('dashscope_cn'), [addName, setAddName] = useState('');
  const load = async () => { const r = await api({ action: 'load' }); if (r.body.ok) { setState(r.body); setDraft(structuredClone(r.body.config)); } else setMessage(r.body.code); };
  useEffect(() => { load(); }, []);
  useEffect(() => { if (tab === 'history') api({ action: 'history' }).then(r => setHistory(r.body.versions || [])); if (tab === 'usage') api({ action: 'usage', days: 7 }).then(r => setUsage(r.body)); }, [tab]);
  if (!state || !draft) return <main style={{ padding: 24 }}>{message || '加载中…'}</main>;
  const modelIds = Object.keys(draft.models).filter(id => draft.models[id].enabled);
  const setTask = (name, patch) => setDraft(d => ({ ...d, tasks: { ...d.tasks, [name]: { ...d.tasks[name], ...patch } } }));
  const setModel = (id, patch) => setDraft(d => ({ ...d, models: { ...d.models, [id]: { ...d.models[id], ...patch } } }));
  const save = async () => {
    setMessage(''); setDetails([]);
    const r = await api({ action: 'save', expected_version: state.version, config: draft, note });
    if (r.body.ok) { setMessage(`已保存为版本 ${r.body.version}`); setNote(''); await load(); }
    else { setMessage(r.body.code === 'LLM_CONFIG_CONFLICT' ? '配置已被其他地方修改，请重新加载' : r.body.code); setDetails(r.body.details || []); }
  };
  const test = async id => { setTests(t => ({ ...t, [id]: '测试中…' })); const r = await api({ action: 'test', model_id: id });
    setTests(t => ({ ...t, [id]: r.body.ok ? `${r.body.model} · ${r.body.latency_ms} ms · ${r.body.usage?.input ?? '?'}/${r.body.usage?.output ?? '?'} tokens · ${cny(r.body.cost_micro_cny)}` : `失败：${r.body.code}` })); };
  const addModel = () => { const id = `${addProvider}:${addName.trim()}`; if (!addName.trim() || draft.models[id]) return; setDraft(d => ({ ...d, models: { ...d.models, [id]: newModel(addProvider, addName.trim()) } })); setAddName(''); };
  const restore = async v => { const r = await api({ action: 'restore', expected_version: state.version, from_version: v, note: '' }); setMessage(r.body.ok ? `已恢复为新版本 ${r.body.version}` : r.body.code); if (r.body.ok) await load(); };
  const tabs = [['tasks', '任务'], ['models', '模型'], ['providers', '供应商'], ['history', '历史'], ['usage', '用量']];
  return (
    <main style={{ padding: 24, maxWidth: 1080, margin: '0 auto' }}>
      <h1 style={{ fontSize: 20 }}>大语言模型配置 <small style={{ color: 'var(--text-muted, #8a97a8)' }}>当前版本 {state.version}</small></h1>
      <nav style={{ display: 'flex', gap: 8, margin: '12px 0' }}>{tabs.map(([k, l]) => <button key={k} onClick={() => setTab(k)} aria-pressed={tab === k}>{l}</button>)}</nav>
      {message && <p role="status">{message}</p>}
      {details.length > 0 && <ul role="alert">{details.map(d => <li key={d}>{d}</li>)}</ul>}
      {tab === 'tasks' && <section style={box}>
        <p style={{ fontSize: 13, color: 'var(--text-muted, #8a97a8)' }}>修改 translate / digest 的模型或参数后，已有译文与摘要不再显示，直到重新生成；改回原设置即恢复。修改 polish / grain 会影响之后写入的日记与颗粒。</p>
        <table style={{ width: '100%', fontSize: 13 }}><thead><tr><th>任务</th><th>模型（首选 → 回退）</th><th>温度</th><th>输出上限</th><th>单次超时 ms</th><th>总截止 ms</th></tr></thead>
          <tbody>{Object.keys(state.tasks).map(name => { const t = draft.tasks[name]; const artifact = state.tasks[name].artifact; return (
            <tr key={name}><td>{name}{artifact ? '（产物）' : ''}</td>
              <td>{[0, 1, 2].slice(0, artifact ? 1 : 3).map(i => (
                <select key={i} aria-label={`${name} 模型 ${i + 1}`} value={t.models[i] || ''} onChange={e => { const list = [...t.models]; if (e.target.value) list[i] = e.target.value; else list.splice(i); setTask(name, { models: list.filter(Boolean) }); }}>
                  {i > 0 && <option value="">（无）</option>}{modelIds.map(id => <option key={id} value={id}>{id}</option>)}
                </select>))}</td>
              <td><input aria-label={`${name} 温度`} type="number" step="0.1" min="0" max="2" value={t.temperature ?? ''} onChange={e => setTask(name, { temperature: e.target.value === '' ? null : Number(e.target.value) })} style={{ width: 64 }} /></td>
              <td><input aria-label={`${name} 输出上限`} type="number" value={t.max_tokens} onChange={e => setTask(name, { max_tokens: Number(e.target.value) })} style={{ width: 80 }} /></td>
              <td><input aria-label={`${name} 单次超时`} type="number" value={t.attempt_timeout_ms} onChange={e => setTask(name, { attempt_timeout_ms: Number(e.target.value) })} style={{ width: 80 }} /></td>
              <td><input aria-label={`${name} 总截止`} type="number" value={t.deadline_ms} onChange={e => setTask(name, { deadline_ms: Number(e.target.value) })} style={{ width: 80 }} /></td></tr>); })}</tbody></table>
      </section>}
      {tab === 'models' && <section style={box}>
        <table style={{ width: '100%', fontSize: 13 }}><thead><tr><th>模型</th><th>上下文</th><th>输出上限</th><th>返回模型须为</th><th>启用</th><th>JSON 模式</th><th>需 JSON 关键词</th><th>流式</th><th>输入价 微元/百万</th><th>输出价 微元/百万</th><th>价格版本</th><th /></tr></thead>
          <tbody>{Object.entries(draft.models).map(([id, m]) => (
            <tr key={id}><td>{id}</td>
              <td><input type="number" aria-label={`${id} 上下文`} value={m.context_tokens} onChange={e => setModel(id, { context_tokens: num(e.target.value) })} style={{ width: 90 }} /></td>
              <td><input type="number" aria-label={`${id} 输出上限`} value={m.max_output_tokens} onChange={e => setModel(id, { max_output_tokens: num(e.target.value) })} style={{ width: 80 }} /></td>
              <td><input aria-label={`${id} 返回模型`} value={m.expect_response_model ?? ''} onChange={e => setModel(id, { expect_response_model: e.target.value.trim() || null })} style={{ width: 150 }} /></td>
              {['enabled', 'json_mode', 'json_needs_keyword', 'stream'].map(k => <td key={k}><input type="checkbox" aria-label={`${id} ${k}`} checked={m[k]} onChange={e => setModel(id, { [k]: e.target.checked })} /></td>)}
              {['input', 'output'].map(k => <td key={k}><input type="number" aria-label={`${id} ${k} 价格`} value={m.price[k] ?? ''} style={{ width: 110 }}
                onChange={e => { const v = e.target.value === '' ? null : Number(e.target.value); const base = state.config.models[id]?.price; const changed = v !== base?.[k] || m.price[k === 'input' ? 'output' : 'input'] !== base?.[k === 'input' ? 'output' : 'input'];
                  setModel(id, { price: { ...m.price, [k]: v, version: (base?.version ?? 0) + (changed ? 1 : 0) || 1 } }); }} /></td>)}
              <td>{m.price.version}</td>
              <td><button onClick={() => test(id)} disabled={!m.enabled || !state.config.models[id]}>测试调用</button> <small>{tests[id] || (!state.config.models[id] ? '保存后可测试' : '')}</small></td></tr>))}</tbody></table>
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <select aria-label="新模型供应商" value={addProvider} onChange={e => setAddProvider(e.target.value)}>{state.providers.map(p => <option key={p.id} value={p.id}>{p.id}</option>)}</select>
          <input aria-label="新模型名" placeholder="模型名，如 qwen-plus" value={addName} onChange={e => setAddName(e.target.value)} />
          <button onClick={addModel}>添加模型</button>
        </div>
      </section>}
      {tab === 'providers' && <section style={box}><ul>{state.providers.map(p => <li key={p.id}><b>{p.id}</b> {p.base} · 可用变量 {p.key_names.join(' / ')} · {p.configured ? `已配置（使用 ${p.key_in_use}）` : '未配置'}</li>)}</ul></section>}
      {tab === 'history' && <section style={box}><ul>{history.map((h, i) => <li key={h.version} style={{ marginBottom: 8 }}>
        v{h.version} · {new Date(h.created_at).toLocaleString('zh-CN')} · {h.created_by ? h.created_by.slice(0, 8) : '迁移'} · {h.note || '（无备注）'}
        {history[i + 1] && <div style={{ fontSize: 12, color: 'var(--text-muted, #8a97a8)' }}>变更：{diff(history[i + 1].config, h.config).join('，') || '无'}</div>}
        {h.version !== state.version && <button onClick={() => restore(h.version)}>恢复到此版本</button>}</li>)}</ul></section>}
      {tab === 'usage' && <section style={box}>{!usage ? '加载中…' : <table style={{ width: '100%', fontSize: 13 }}><thead><tr><th>任务</th><th>模型</th><th>调用</th><th>尝试</th><th>失败</th><th>回退</th><th>费用</th><th>未知费用</th><th>错误类别</th></tr></thead>
        <tbody>{(usage.rows || []).map(r => <tr key={`${r.task}${r.provider_id}${r.model}`}><td>{r.task}</td><td>{r.provider_id}:{r.model}</td><td>{r.calls}</td><td>{r.attempts}</td><td>{r.failures}</td><td>{r.fallbacks}</td><td>{cny(r.cost_micro_cny)}</td><td>{r.unknown_cost}</td><td>{Object.entries(r.errors || {}).map(([k, v]) => `${k}:${v}`).join(' ')}</td></tr>)}</tbody></table>}<p style={{ fontSize: 12 }}>用量为尽力记录。</p></section>}
      {['tasks', 'models'].includes(tab) && <div style={{ display: 'flex', gap: 8 }}><input aria-label="备注" placeholder="备注（可选）" value={note} onChange={e => setNote(e.target.value)} maxLength={500} /><button onClick={save}>保存</button><button onClick={() => setDraft(structuredClone(state.config))}>放弃修改</button></div>}
    </main>
  );
}
```

- [ ] **Step 5: 运行确认通过**：`npx vitest run __tests__/llm-settings.test.jsx` → PASS
- [ ] **Step 6: 浏览器验证**：`npm run dev`，内置浏览器以 owner 会话打开 `/settings/llm`：五个分区可切换；把 polish 温度改为非法值 3 → 显示 `tasks.polish.temperature` 且未保存；未登录访问重定向 `/login`（测试调用在本地用无效 key 验证失败提示，不发起真实付费请求）
- [ ] **Step 7: Commit**：`git commit -m "feat(llm): /settings/llm owner page"`（显式 add）

### Task L3.4：全量验证、Codex 审计、PR

- [ ] `npx vitest run`、`npm run build`、`node scripts/test-llm-config-db.mjs` → PASS
- [ ] Codex 审计至无 P1/P2 → 显式暂存、推送、PR（`feat(llm): owner admin API and /settings/llm page (L3)`）、bind_pr + set_monitor
- [ ] 部署后生产验收（设计 §12）：owner 在页面录入 `qwen-flash` 官方单价与输出上限并保存；点“测试调用”确认 `dashscope_cn:qwen-flash` 可用；写一次日记润色；用量页出现 `polish` 行与费用

---

## 自查

- 第 7 轮：NO P1/P2；剩余 P3（流读取的超时/网络错误分类）已处理。
- 第 6 轮（1 个 P2、1 个 P3）已处理：`usage.js` 用 `next/server.js` 导入（纯 Node 脚本可加载）；翻译流阶段与段落校验阶段分别分类。
- 第 5 轮（2 个 P2、1 个 P3）已处理：reschedule 在客户端内做 JSON 校验以便回退；Gemini 模型不允许开启 JSON 模式/流式（适配器不支持，拒绝而非忽略）；翻译流失败按类别记录。
- 第 4 轮（1 个 P2）已处理：评测脚本 `classify.eval.js` 补 `task`，残留扫描包含测试目录。
- 第 3 轮（4 个 P2）已处理：`knowledge-content` 读取方迁移、400 同样跳过该供应商、取消测试改为断言 signal 贯穿、翻译用量在段落校验后才记成功。
- 第 2 轮（7 个 P2）已处理：配置读取代际令牌、客户端测试残段、组件 React 导入、`extractJSON` 重复导出、knowledge-save 服务层取消信号、摘要/翻译无 key 时仍可读缓存（快照 `primary`）、鉴权失败跳过同一供应商。
- 第 1 轮 Codex 计划审计（9 个 P2、1 个 P3）已处理：翻译发布校验签名、直连路由导入/密钥门/解析泄露、摘要返回模型必填、配置非阻塞刷新、取消信号贯穿、用量批量与测试、测试可运行性、既有测试迁移、模型管理与历史/凭据/费用显示。
- 设计覆盖：§4 存储/故障（L1.4、L1.7）；§5 密钥绑定（L1.2、L1.3）；§6 客户端与错误表（L1.6）；§7 用量（L1.5、L1.7、L3.2）；§8 产物（L2.4、L2.5）；§9 首版与行为变化（L1.3 seed、L2 各任务测试）；§11 鉴权/页面/限流（L3.1、L3.3）；§12 测试（各任务测试 + DB 脚本 + 浏览器）。
- 行为变化逐条有测试：同供应商不原地重试（L1.6 “falls back …”）；取消不再调用（L1.6）；回退模型名修正（L2.1）；Gemini 头 + 不回传上游原文（L1.2、L2.3）；用量写表（L1.6）；纯文本标题（L2.2）；JSON 失败换模型、拒答按任务（L1.6）。另：直连调用点新增超时（seed 中 30–60 秒），翻译每批新增 60 秒首包超时——在 PR 描述中列出。
- 类型一致：`resolveTask` 返回 `{task, config_version, output, refusal, maxResponseBytes, deadline_ms, attempts[]}`；attempt 字段 `provider/name/params/json_mode/json_needs_keyword/stream/expect_response_model/price/attempt_timeout_ms` 在 adapt、契约、客户端中一致。
