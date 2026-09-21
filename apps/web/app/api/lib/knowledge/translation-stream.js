export const MAX_TRANSLATION_PARAGRAPHS = 25;

// Parse complete SSE events, never individual network chunks. No provider calls.
export async function readTranslationStream(body, onProgress = () => {}) {
  if (!body?.getReader) throw new Error('TRANSLATION_STREAM_MISSING');
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '', data = [], text = '', stopped = false, finished = false, bytes = 0;
  function decode(value, options) {
    try { return decoder.decode(value, options); }
    catch { throw new Error('TRANSLATION_INVALID_EVENT'); }
  }
  function dispatch() {
    if (!data.length) return;
    const payload = data.join('\n'); data = [];
    if (payload === '[DONE]') {
      if (!stopped) throw new Error('TRANSLATION_INCOMPLETE');
      finished = true;
      return;
    }
    let event;
    try { event = JSON.parse(payload); } catch { throw new Error('TRANSLATION_INVALID_EVENT'); }
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('TRANSLATION_INVALID_EVENT');
    if (event.error || !Array.isArray(event.choices)) throw new Error('TRANSLATION_PROVIDER_ERROR');
    // Empty choices are a provider usage-only frame, not completion evidence.
    for (const choice of event.choices) {
      if (!choice || typeof choice !== 'object' || Array.isArray(choice)) throw new Error('TRANSLATION_INVALID_EVENT');
      if (choice.index !== undefined && choice.index !== 0) throw new Error('TRANSLATION_INVALID_EVENT');
      if (choice.delta?.refusal || choice.delta?.tool_calls) throw new Error('TRANSLATION_INCOMPLETE');
      const delta = choice.delta?.content;
      if (delta != null && typeof delta !== 'string') throw new Error('TRANSLATION_INVALID_EVENT');
      if (delta) {
        if (stopped) throw new Error('TRANSLATION_INVALID_EVENT');
        text += delta;
        if (text.length > 2_000_000) throw new Error('TRANSLATION_TOO_LARGE');
        onProgress(text.length);
      }
      if (choice.finish_reason != null) {
        if (choice.finish_reason !== 'stop' || stopped) throw new Error('TRANSLATION_INCOMPLETE');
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
      const chunk = await reader.read();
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
    if (!finished || !stopped) throw new Error('TRANSLATION_INCOMPLETE');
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
