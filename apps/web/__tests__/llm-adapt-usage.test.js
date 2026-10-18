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

describe('transportOptions — accounting-only request fields (TokenHub learnings design §5.1)', () => {
  it('adds stream_options.include_usage only for streamed OpenAI-compatible attempts whose provider accepts it', async () => {
    const { transportOptions, requestParameters } = await import('../app/api/lib/llm/adapt.js');
    const a = o => ({ ...attempt(), protocol: 'openai_compatible', stream_usage: true, ...o });
    expect(transportOptions(a(), 'stream')).toEqual({ stream_options: { include_usage: true } });
    expect(transportOptions(a(), 'text')).toEqual({});
    expect(transportOptions(a(), 'json')).toEqual({});
    expect(transportOptions(a({ protocol: 'gemini' }), 'stream')).toEqual({});
    expect(transportOptions(a({ stream_usage: false }), 'stream')).toEqual({});
    // requestParameters is hashed into the translation artifact recipe and must not change (Codex design r1 P1).
    expect(JSON.stringify(requestParameters(a({ params: { max_tokens: 16384, temperature: 0.3 } }), 'stream'))).toBe('{"max_tokens":16384,"temperature":0.3,"stream":true}');
  });
});
