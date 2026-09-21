// This recipe identifies paragraph selection, prompt, model and assembly rules.
// Change the version whenever any of those semantics change.
export const TRANSLATION_RECIPE = 'bilingual-v1';
export const TRANSLATION_MODEL = 'gpt-4o-mini';
export const MAX_SOURCE_BYTES = 262144;
export const MAX_ARTIFACT_BYTES = 1048576;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const byteLength = value => new TextEncoder().encode(value).byteLength;

export function translationError(code, status = 503) {
  return Object.assign(new Error(code), { status });
}
export async function translationPreflight(sb, userId, id) {
  const { data, error } = await sb.rpc('knowledge_translation_preflight', {
    p_user: userId, p_saved_id: id, p_recipe: TRANSLATION_RECIPE,
  });
  if (error || !data) throw translationError('TRANSLATION_SCHEMA_UNAVAILABLE');
  if (!data.ok) throw translationError(data.code || 'TRANSLATION_SOURCE_CONFLICT', data.code === 'TRANSLATION_NOT_FOUND' ? 404 : 409);
  if (!UUID.test(data.item_id) || !UUID.test(data.revision_id) || !/^[a-f0-9]{64}$/.test(data.body_hash)
    || !Number.isSafeInteger(data.capture_epoch) || data.capture_epoch < 0 || typeof data.body !== 'string'
    || !Array.isArray(data.artifacts)) throw translationError('TRANSLATION_SCHEMA_UNAVAILABLE');
  return data;
}

// Bound bytes while consuming the request, including when Content-Length is absent.
export async function readTranslationRequest(request) {
  if (Number(request.headers.get('content-length')) > 4096) throw translationError('TRANSLATION_REQUEST_TOO_LARGE', 413);
  const reader = request.body?.getReader();
  if (!reader) throw translationError('INVALID_TRANSLATION_REQUEST', 400);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) throw translationError('TRANSLATION_REQUEST_TOO_LARGE', 413);
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const data = JSON.parse(text);
    if (!data || typeof data.id !== 'string' || !UUID.test(data.id)) throw new Error();
    return data.id;
  } catch (error) {
    if (error.status) throw error;
    throw translationError('INVALID_TRANSLATION_REQUEST', 400);
  } finally {
    try { await reader.cancel(); } catch { /* Keep validation error. */ }
    reader.releaseLock();
  }
}
