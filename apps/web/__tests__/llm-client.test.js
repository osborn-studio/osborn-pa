import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveTask, complete, testModel } from '../app/api/lib/llm/client.js';
import { SEED } from '../app/api/lib/llm/seed.js';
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
  it('cancels an oversized response body before falling back', async () => {
    const cancelled = vi.fn();
    const big = () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(70000)); }, cancel: cancelled }), { status: 200 });
    vi.stubGlobal('fetch', vi.fn(async () => big()));
    await expect(complete({ task: 'digest', messages: [] })).rejects.toMatchObject({ lastCode: 'LLM_RESPONSE_TOO_LARGE' });
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
  it('does not fall back after an OpenAI-compatible content_filter finish', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok('', { finish: 'content_filter' })()));
    await expect(complete({ task: 'polish', messages: [] })).rejects.toMatchObject({ cls: 'refused' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not fall back after a Gemini safety block', async () => {
    vi.stubEnv('OPENAI_API_KEY', ''); vi.stubEnv('DASHSCOPE_TEXT_API_KEY', ''); vi.stubEnv('DASHSCOPE_API_KEY', ''); vi.stubEnv('GEMINI_API_KEY', 'g');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ promptFeedback: { blockReason: 'SAFETY' } })));
    await expect(complete({ task: 'classify', messages: [] })).rejects.toMatchObject({ cls: 'refused' });
    expect(fetch).toHaveBeenCalledTimes(1);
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
  it('adds the JSON instruction as a system message when a keyword model gets user-only messages', async () => {
    const base = await resolveTask('grain');
    const s1 = Object.freeze({ ...base, attempts: [{ ...base.attempts[0], json_needs_keyword: true }] });
    vi.stubGlobal('fetch', vi.fn(async () => ok('{"a":1}')()));
    await complete({ snapshot: s1, messages: [{ role: 'user', content: 'u' }] });
    const sent = JSON.parse(fetch.mock.calls[0][1].body).messages;
    expect(sent[0]).toEqual({ role: 'system', content: 'Respond with a single JSON object.' });
    expect(sent[1]).toEqual({ role: 'user', content: 'u' });
    await complete({ snapshot: s1, messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'u' }] });
    expect(JSON.parse(fetch.mock.calls[1][1].body).messages[0].content).toBe('S\n\nRespond with a single JSON object.');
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

describe('testModel', () => {
  it('gives reasoning models room to finish and reports the sanitized HTTP status on failure', async () => {
    const { testModel } = await import('../app/api/lib/llm/client.js');
    vi.stubGlobal('fetch', vi.fn(async () => ok('ok')()));
    await testModel('openai:gpt-4o-mini');
    expect(JSON.parse(fetch.mock.calls[0][1].body).max_tokens).toBe(512);
    vi.stubGlobal('fetch', vi.fn(async () => status(401)()));
    await expect(testModel('openai:gpt-4o-mini')).rejects.toMatchObject({ code: 'LLM_ALL_FAILED', cls: 'auth', lastCode: 'LLM_HTTP_401' });
  });
});
describe('2026-10-18: testModel snapshot and mismatch diagnostics', () => {
  it('uses the supplied {version, config} snapshot instead of the cached config', async () => {
    const config = structuredClone(SEED);
    config.models['openai:brand-new'] = { ...config.models['openai:gpt-4o-mini'], name: 'brand-new', expect_response_model: null };
    vi.stubGlobal('fetch', vi.fn(async () => ok('ok', { model: 'brand-new' })()));
    const r = await testModel('openai:brand-new', undefined, undefined, undefined, { version: 42, config });
    expect(r.model).toBe('brand-new');
    expect(JSON.parse(fetch.mock.calls[0][1].body).model).toBe('brand-new');
    await expect(testModel('openai:brand-new')).rejects.toMatchObject({ code: 'LLM_UNKNOWN_MODEL' });   // not in the cached config
  });
  it('a response-model mismatch carries the sanitized actual name through LLM_ALL_FAILED', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok('ok', { model: 'gpt-4o-mini-2024-07-18' })()));
    await expect(testModel('openai:gpt-4o-mini-2024-07-18', undefined, undefined, undefined, { version: 1, config: { ...structuredClone(SEED), models: { ...structuredClone(SEED).models, 'openai:gpt-4o-mini-2024-07-18': { ...SEED.models['openai:gpt-4o-mini-2024-07-18'], expect_response_model: 'gpt-4o-mini-2024-99-99' } } } }))
      .rejects.toMatchObject({ code: 'LLM_ALL_FAILED', lastCode: 'LLM_MODEL_MISMATCH', responseModel: 'gpt-4o-mini-2024-07-18' });
    vi.stubGlobal('fetch', vi.fn(async () => ok('ok', { model: 'weird name!' })()));
    await expect(testModel('openai:gpt-4o-mini-2024-07-18')).rejects.toMatchObject({ lastCode: 'LLM_MODEL_MISMATCH', responseModel: null });
  });
});

describe('stream settlement (TokenHub learnings design §5.3)', () => {
  // The seed leaves prices empty; settlement needs a priced model, as admission requires in production.
  const priced = async (price = { version: 2, input: 1_000_000, output: 2_000_000 }) => { const { __setConfigLoaderForTests, invalidateConfigCache } = await import('../app/api/lib/llm/config.js'); const c = structuredClone(SEED); c.models['openai:gpt-4o-mini'].price = price; __setConfigLoaderForTests(async () => ({ version: 2, config: c })); invalidateConfigCache(); return () => { __setConfigLoaderForTests(null); invalidateConfigCache(); }; };
  it('sends stream_options.include_usage for OpenAI-compatible streams and settles at the reported usage via finish()', async () => {
    const { __setSpendGateForTests } = await import('../app/api/lib/llm/admission.js');
    const { recordingSpendGate } = await import('./setup/spend-double.js');
    const gate = recordingSpendGate(); __setSpendGateForTests(gate);
    const restore = await priced();
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('data: [DONE]\n\n', { status: 200 })));
      const r = await complete({ task: 'translate', messages: [], userId: '9f250d89-20be-47bc-9e69-2d8e64ee88e9' });
      expect(JSON.parse(fetch.mock.calls[0][1].body).stream_options).toEqual({ include_usage: true });
      const settled = r.finish(true, undefined, { inputTokens: 1000000, outputTokens: 2000000, responseModel: 'gpt-4o-mini-2024-07-18' });
      expect(settled).toBeInstanceOf(Promise); await settled; await drain();
      expect(gate.calls.filter(c => c[0] === 'settle')).toHaveLength(1);
      expect(rows[0]).toMatchObject({ ok: true, input_tokens: 1000000, output_tokens: 2000000, response_model: 'gpt-4o-mini-2024-07-18' });
      expect(rows[0].cost_micro_cny).not.toBeNull();
      // a billed failure (numbering invalid after a complete stream) still settles
      const f = await complete({ task: 'translate', messages: [], userId: '9f250d89-20be-47bc-9e69-2d8e64ee88e9' });
      await f.finish(false, 'invalid_output', { inputTokens: 10, outputTokens: 5, responseModel: null }); await drain();
      expect(gate.calls.filter(c => c[0] === 'settle')).toHaveLength(2);
      expect(rows[1]).toMatchObject({ ok: false, error_class: 'invalid_output', input_tokens: 10, output_tokens: 5 });
      // no usage → keep (no settle, no release); oversized counts → treated as no usage
      const k = await complete({ task: 'translate', messages: [], userId: '9f250d89-20be-47bc-9e69-2d8e64ee88e9' });
      await k.finish(true); const k2 = await complete({ task: 'translate', messages: [], userId: '9f250d89-20be-47bc-9e69-2d8e64ee88e9' });
      await k2.finish(true, undefined, { inputTokens: 2147483648, outputTokens: 1 }); await drain();
      expect(gate.calls.filter(c => c[0] === 'settle')).toHaveLength(2); expect(gate.calls.filter(c => c[0] === 'release')).toHaveLength(0);
      expect(rows[2]).toMatchObject({ ok: true, input_tokens: null }); expect(rows[3]).toMatchObject({ ok: true, input_tokens: null });
    } finally { __setSpendGateForTests(null); restore(); }
  });
  it('a reported usage whose cost leaves 0..1e12 micro-yuan is treated as no usage: reservation kept, no token numbers recorded (design §5.3, r3)', async () => {
    const { __setSpendGateForTests } = await import('../app/api/lib/llm/admission.js');
    const { recordingSpendGate } = await import('./setup/spend-double.js');
    const gate = recordingSpendGate(); __setSpendGateForTests(gate);
    const restore = await priced({ version: 2, input: 1_000_000_000_000, output: 1_000_000_000_000 });
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('data: [DONE]\n\n', { status: 200 })));
      const r = await complete({ task: 'translate', messages: [], userId: '9f250d89-20be-47bc-9e69-2d8e64ee88e9' });
      await r.finish(true, undefined, { inputTokens: 2_000_000_000, outputTokens: 2_000_000_000, responseModel: 'm' }); await drain();
      expect(gate.calls.filter(c => c[0] === 'settle')).toHaveLength(0); expect(gate.calls.filter(c => c[0] === 'release')).toHaveLength(0);
      expect(rows[0]).toMatchObject({ ok: true, input_tokens: null, output_tokens: null, cost_micro_cny: null });
      // exactly at the ceiling is still settled
      const edge = await complete({ task: 'translate', messages: [], userId: '9f250d89-20be-47bc-9e69-2d8e64ee88e9' });
      await edge.finish(true, undefined, { inputTokens: 1, outputTokens: 0 }); await drain();
      expect(gate.calls.filter(c => c[0] === 'settle')).toHaveLength(1);
      expect(gate.calls.find(c => c[0] === 'settle')[2]).toBe(1_000_000);
    } finally { __setSpendGateForTests(null); restore(); }
  });
  it('finish() resolves only after the settlement RPC completed (so a route that awaits it keeps the lifecycle alive)', async () => {
    const { __setSpendGateForTests } = await import('../app/api/lib/llm/admission.js');
    let done = false;
    __setSpendGateForTests({ reserve: async () => ({ reservationId: 'r1', remaining: 1, db: 'db' }), settle: async () => { await new Promise(r => setTimeout(r, 50)); done = true; }, release: async () => {} });
    const restore = await priced();
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('data: [DONE]\n\n', { status: 200 })));
      const r = await complete({ task: 'translate', messages: [], userId: '9f250d89-20be-47bc-9e69-2d8e64ee88e9' });
      const p = r.finish(true, undefined, { inputTokens: 1, outputTokens: 1 });
      expect(done).toBe(false); await p; expect(done).toBe(true);
    } finally { __setSpendGateForTests(null); restore(); }
  });
});
