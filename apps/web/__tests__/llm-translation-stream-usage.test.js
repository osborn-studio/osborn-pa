import { describe, it, expect } from 'vitest';
import { readTranslationStream } from '../app/api/lib/knowledge/translation-stream.js';

const body = (text, { chunked = false } = {}) => { const bytes = new TextEncoder().encode(text); return new ReadableStream({ start(c) { if (chunked) for (const b of bytes) c.enqueue(new Uint8Array([b])); else c.enqueue(bytes); c.close(); } }); };
const frame = o => `data: ${JSON.stringify(o)}\n\n`;
const content = (t, finish = null) => frame({ model: 'qwen-flash-2026', choices: [{ index: 0, delta: { content: t }, finish_reason: finish }] });
const usage = (p, c) => frame({ model: 'qwen-flash-2026', choices: [], usage: { prompt_tokens: p, completion_tokens: c, total_tokens: p + c } });
const DONE = 'data: [DONE]\n\n';

describe('readTranslationStream usage sink (TokenHub learnings design §5.2)', () => {
  it('fills sink.usage from the final usage frame only once [DONE] arrived, with the echoed model name', async () => {
    const sink = {};
    const text = await readTranslationStream(body(content('[0] 一段', 'stop') + usage(12, 7) + DONE), () => {}, sink);
    expect(text).toBe('[0] 一段');
    expect(sink.usage).toEqual({ inputTokens: 12, outputTokens: 7, responseModel: 'qwen-flash-2026' });
  });
  it('a later usage frame overrides an earlier one; a usage frame without [DONE] leaves sink.usage undefined', async () => {
    const sink = {};
    await readTranslationStream(body(content('[0] x', 'stop') + usage(1, 1) + usage(12, 7) + DONE), () => {}, sink);
    expect(sink.usage).toMatchObject({ inputTokens: 12, outputTokens: 7 });
    const cut = {};
    await expect(readTranslationStream(body(content('[0] x', 'stop') + usage(12, 7)), () => {}, cut)).rejects.toThrow('TRANSLATION_INCOMPLETE');
    expect(cut.usage).toBeUndefined();
  });
  it('non-integer, negative or oversized token counts mean no usage at all', async () => {
    for (const [p, c] of [[1.5, 7], [-1, 7], [2147483648, 7], [12, 'seven']]) {
      const sink = {};
      await readTranslationStream(body(content('[0] x', 'stop') + frame({ choices: [], usage: { prompt_tokens: p, completion_tokens: c } }) + DONE), () => {}, sink);
      expect(sink.usage, JSON.stringify([p, c])).toBeUndefined();
    }
    const sink = {};
    await readTranslationStream(body(content('[0] x', 'stop') + frame({ model: 'bad name with spaces', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }) + DONE), () => {}, sink);
    expect(sink.usage).toEqual({ inputTokens: 1, outputTokens: 1, responseModel: null });
  });
  it('defers semantic completion errors (length, refusal, late delta) until [DONE] so the billed usage is still captured', async () => {
    const sink = {};
    await expect(readTranslationStream(body(content('[0] partial', 'length') + usage(30, 20) + DONE), () => {}, sink)).rejects.toThrow('TRANSLATION_INCOMPLETE');
    expect(sink.usage).toEqual({ inputTokens: 30, outputTokens: 20, responseModel: 'qwen-flash-2026' });
    const late = {};
    await expect(readTranslationStream(body(content('[0] a', 'stop') + content('late') + usage(3, 4) + DONE), () => {}, late)).rejects.toThrow('TRANSLATION_INVALID_EVENT');
    expect(late.usage).toMatchObject({ inputTokens: 3, outputTokens: 4 });
    const refusal = {};
    await expect(readTranslationStream(body(frame({ choices: [{ index: 0, delta: { refusal: 'no' } }] }) + usage(2, 0) + DONE), () => {}, refusal)).rejects.toThrow('TRANSLATION_INCOMPLETE');
    expect(refusal.usage).toMatchObject({ inputTokens: 2, outputTokens: 0 });
  });
  it('protocol errors still abort immediately and read nothing further', async () => {
    // Each frame arrives as its own chunk: a parser that kept reading after the error would call read() again.
    const chunks = [frame({ error: { message: 'secret' } }), usage(9, 9), DONE].map(t => new TextEncoder().encode(t));
    let reads = 0;
    const source = new ReadableStream({ pull(c) { reads++; const next = chunks.shift(); if (next) c.enqueue(next); else c.close(); } }, { highWaterMark: 0 });
    const sink = {};
    await expect(readTranslationStream(source, () => {}, sink)).rejects.toThrow('TRANSLATION_PROVIDER_ERROR');
    expect(sink.usage).toBeUndefined();
    expect(reads).toBe(1);
  });
  it('normalizes transport rejections to TRANSLATION_STREAM_FAILED, keeping the name for timeout/abort classification and the original in cause', async () => {
    const failing = msg => new ReadableStream({ pull() { const e = new Error(msg); throw e; } });
    const err = await readTranslationStream(failing('connection reset by sk-live-secret'), () => {}, {}).catch(e => e);
    expect(err.message).toBe('TRANSLATION_STREAM_FAILED'); expect(err.cause?.message).toContain('sk-live-secret');
    const timeout = new ReadableStream({ pull() { const e = new Error('took too long'); e.name = 'TimeoutError'; throw e; } });
    const t = await readTranslationStream(timeout, () => {}, {}).catch(e => e);
    expect(t.message).toBe('TRANSLATION_STREAM_FAILED'); expect(t.name).toBe('TimeoutError');
    // A terminated connection surfaces as a TypeError from fetch's body stream; the route maps that name to 'network'.
    const reset = new ReadableStream({ pull() { throw new TypeError('terminated'); } });
    const n = await readTranslationStream(reset, () => {}, {}).catch(e => e);
    expect(n.message).toBe('TRANSLATION_STREAM_FAILED'); expect(n.name).toBe('TypeError'); expect(n.cause).toBeInstanceOf(TypeError);
  });
  it('still works for callers that pass no sink', async () => {
    expect(await readTranslationStream(body(content('[0] ok', 'stop') + DONE))).toBe('[0] ok');
  });
});
