// Contracts derived from the seed configuration (what production uses until the owner changes
// the translate/digest models). Test-only: application code derives them from a live snapshot.
import { SEED } from '../../app/api/lib/llm/seed.js';
import { translationContract, recipeForContract, translationPromptHash } from '../../app/api/lib/knowledge/translation-artifacts.js';
export function seedAttempt(task) {
  const id = SEED.tasks[task].models[0], m = SEED.models[id], t = SEED.tasks[task];
  return { model_id: id, provider: m.provider, name: m.name, json_mode: m.json_mode, json_needs_keyword: m.json_needs_keyword,
    stream: m.stream, expect_response_model: m.expect_response_model, attempt_timeout_ms: t.attempt_timeout_ms,
    params: { max_tokens: t.max_tokens, temperature: t.temperature } };
}
export const SEED_TRANSLATION_CONTRACT = translationContract(seedAttempt('translate'));
export const SEED_TRANSLATION_RECIPE = recipeForContract(SEED_TRANSLATION_CONTRACT);
export const seedTranslationPromptHash = target => translationPromptHash(SEED_TRANSLATION_CONTRACT, target);
import { digestContract, digestProvenance } from '../../app/api/lib/knowledge/digest-artifacts.js';
export const SEED_DIGEST_CONTRACT = digestContract(seedAttempt('digest'));
export const SEED_DIGEST_PROVENANCE = digestProvenance(SEED_DIGEST_CONTRACT);
