import { createHash } from 'node:crypto';
const hash = value => createHash('sha256').update(value).digest('hex');
const prompt = (from, to) => [
  `You are a professional translator. Translate from ${from} to ${to}.`,
  'The input contains numbered paragraphs like [0], [1], etc.',
  'Output the translation for each paragraph with the same numbering.',
  'Preserve the original meaning, tone, and any Markdown formatting.',
  'Do NOT translate proper nouns, brand names, URLs, or code snippets.',
  'Output ONLY the translations with their numbers, nothing else.',
].join('\n');
export const TRANSLATION_CONTRACT = Object.freeze({
  version: 'bilingual-v1',
  rules: 'split-v1: fenced-code/frontmatter/image/heading preserved; prose length>5; zh ratio>0.3; original then empty block then translation joined with double newline',
  provider: 'openai', model: 'gpt-4o-mini', batchSize: 25,
  parameters: Object.freeze({ max_tokens: 16384, temperature: 0.3, stream: true }),
  prompts: Object.freeze({ zh: prompt('English', 'Chinese'), en: prompt('Chinese', 'English') }),
});
export const recipeForContract = contract => `${contract.version}:${hash(JSON.stringify(contract))}`;
export const TRANSLATION_RECIPE = recipeForContract(TRANSLATION_CONTRACT);
export const TRANSLATION_MODEL = TRANSLATION_CONTRACT.model;
export const translationTarget = text => (text.match(/[\u4e00-\u9fff]/g) || []).length / (text.replace(/\s/g, '').length || 1) > 0.3 ? 'en' : 'zh';
export const translationPromptHash = target => hash(TRANSLATION_CONTRACT.prompts[target]);
export function artifactMatches(a, source, target = translationTarget(source.body)) {
  return !!a && a.item_id === source.item_id && a.revision_id === source.revision_id
    && a.body_hash === source.body_hash && a.target_language === target && a.recipe_version === TRANSLATION_RECIPE
    && a.provider === TRANSLATION_CONTRACT.provider && a.model === TRANSLATION_MODEL
    && a.prompt_hash === translationPromptHash(target) && typeof a.bilingual_body === 'string';
}
export function rpcFailure(error) {
  const code = /^[A-Z0-9]{5,12}$/.test(error?.code || '') ? error.code : 'UNKNOWN';
  return Object.assign(translationError(['42883', '42P01', 'PGRST202'].includes(code)
    ? 'TRANSLATION_SCHEMA_UNAVAILABLE' : 'TRANSLATION_UNAVAILABLE'), { rpcCode: code });
}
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
  if (error || !data) throw rpcFailure(error);
  if (!data.ok) throw translationError(data.code || 'TRANSLATION_SOURCE_CONFLICT', data.code === 'TRANSLATION_NOT_FOUND' ? 404 : 409);
  if (!UUID.test(data.item_id) || !UUID.test(data.revision_id) || !/^[a-f0-9]{64}$/.test(data.body_hash)
    || !Number.isSafeInteger(data.capture_epoch) || data.capture_epoch < 0 || typeof data.body !== 'string'
    || !Array.isArray(data.artifacts)) throw rpcFailure();
  data.target_language = translationTarget(data.body);
  data.recipe_version = TRANSLATION_RECIPE;
  data.artifacts = data.artifacts.filter(a => artifactMatches(a, data));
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
