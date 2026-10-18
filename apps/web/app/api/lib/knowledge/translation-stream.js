export const MAX_TRANSLATION_PARAGRAPHS = 25;

// Parse complete SSE events, never individual network chunks. No provider calls.
const TOKEN_MAX = 2_147_483_647;   // usage table input_tokens/output_tokens are PG integer
const MODEL_ID = /^[A-Za-z0-9._:/-]{1,100}$/;
const tokenCount = v => (Number.isSafeInteger(v) && v >= 0 && v <= TOKEN_MAX ? v : null);
/**
 * Reads an OpenAI-compatible SSE stream into text. `sink.usage` is filled only after the `[DONE]` sentinel — that is
 * when the provider has billed the usage it reported — with { inputTokens, outputTokens, responseModel } (TokenHub
 * learnings design §5.2). Semantic completion errors (non-stop finish, refusal/tool calls, text after stop) are
 * deferred until [DONE] so that usage is still captured; protocol errors (error frames, bad JSON, bad UTF-8) and
 * transport failures abort at once. Transport rejections are normalized to TRANSLATION_STREAM_FAILED (original in
 * `cause`, `name` kept for TimeoutError/AbortError classification) so no upstream text can travel upwards.
 */
export async function readTranslationStream(body, onProgress = () => {}, sink = {}) {
  if (!body?.getReader) throw new Error('TRANSLATION_STREAM_MISSING');
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '', data = [], text = '', stopped = false, finished = false, bytes = 0, deferred = null, usage = null, responseModel = null;
  const defer = code => { if (!deferred) deferred = new Error(code); };
  function decode(value, options) {
    try { return decoder.decode(value, options); }
    catch { throw new Error('TRANSLATION_INVALID_EVENT'); }
  }
  function dispatch() {
    if (!data.length) return;
    const payload = data.join('\n'); data = [];
    if (payload === '[DONE]') {
      if (usage) sink.usage = { ...usage, responseModel };
      if (deferred) throw deferred;
      if (!stopped) throw new Error('TRANSLATION_INCOMPLETE');
      finished = true;
      return;
    }
    let event;
    try { event = JSON.parse(payload); } catch { throw new Error('TRANSLATION_INVALID_EVENT'); }
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('TRANSLATION_INVALID_EVENT');
    if (event.error || !Array.isArray(event.choices)) throw new Error('TRANSLATION_PROVIDER_ERROR');
    if (event.usage && typeof event.usage === 'object') {
      const i = tokenCount(event.usage.prompt_tokens), o = tokenCount(event.usage.completion_tokens);
      usage = i !== null && o !== null ? { inputTokens: i, outputTokens: o } : null;   // a later frame overrides an earlier one; a bad one clears it
    }
    if (typeof event.model === 'string') responseModel = MODEL_ID.test(event.model) ? event.model : null;
    // Empty choices are a provider usage-only frame, not completion evidence.
    for (const choice of event.choices) {
      if (!choice || typeof choice !== 'object' || Array.isArray(choice)) throw new Error('TRANSLATION_INVALID_EVENT');
      if (choice.index !== undefined && choice.index !== 0) { defer('TRANSLATION_INVALID_EVENT'); continue; }
      if (choice.delta?.refusal || choice.delta?.tool_calls) { defer('TRANSLATION_INCOMPLETE'); continue; }
      const delta = choice.delta?.content;
      if (delta != null && typeof delta !== 'string') throw new Error('TRANSLATION_INVALID_EVENT');
      if (delta) {
        if (stopped) { defer('TRANSLATION_INVALID_EVENT'); continue; }
        text += delta;
        if (text.length > 2_000_000) throw new Error('TRANSLATION_TOO_LARGE');
        onProgress(text.length);
      }
      if (choice.finish_reason != null) {
        if (choice.finish_reason !== 'stop' || stopped) defer('TRANSLATION_INCOMPLETE');
        stopped = true;
      }
    }
  }
  function line(value) {
    if (value === '') return dispatch();
    if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''));
  }
  try {
    while (!finished) {
      let chunk;
      try { chunk = await reader.read(); }
      catch (error) {
        const e = new Error('TRANSLATION_STREAM_FAILED', { cause: error });
        // The route classifies by name: TimeoutError → timeout, TypeError/AbortError → network (Codex code r1).
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || error?.name === 'TypeError') e.name = error.name;
        throw e;
      }
      if (chunk.done) {
        decode(); // Validate a trailing incomplete UTF-8 sequence too.
        break;
      }
      bytes += chunk.value.byteLength;
      if (bytes > 8_000_000) throw new Error('TRANSLATION_TOO_LARGE');
      buffer += decode(chunk.value, { stream: true });
      let newline;
      while (!finished && (newline = buffer.indexOf('\n')) !== -1) {
        const value = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        line(value);
      }
    }
    if (!finished || !stopped) throw deferred || new Error('TRANSLATION_INCOMPLETE');
    return text;
  } finally {
    try { await reader.cancel(); } catch { /* Preserve the parsing error. */ }
    reader.releaseLock();
  }
}

export function parseCompleteTranslations(raw, count) {
  if (typeof raw !== 'string' || !Number.isInteger(count) || count < 1 || count > MAX_TRANSLATION_PARAGRAPHS) {
    throw new Error('TRANSLATION_INCOMPLETE');
  }
  const markers = [...raw.matchAll(/^\[(\d+)\][ \t]*/gm)];
  if (markers.length !== count || raw.slice(0, markers[0]?.index).trim()) throw new Error('TRANSLATION_INCOMPLETE');
  const values = new Array(count);
  for (let i = 0; i < markers.length; i++) {
    const index = Number(markers[i][1]);
    const value = raw.slice(markers[i].index + markers[i][0].length, markers[i + 1]?.index ?? raw.length).trim();
    if (index >= count || values[index] !== undefined || !value) throw new Error('TRANSLATION_INCOMPLETE');
    values[index] = value;
  }
  return values;
}
