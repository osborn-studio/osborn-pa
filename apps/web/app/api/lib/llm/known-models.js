// Built-in defaults for the settings page (2026-10-18 design §6), now DERIVED from the cross-app registry
// (@osborn-pa/llm-registry, design 2026-10-18-llm-registry-l0 §5): limits and reference prices come from
// models.dev, verified names / official CNY prices / hints from data/models.overrides.json. These only PREFILL
// a new model's draft; every value is still checked by validate.js on save and the owner-saved prices are what
// usage accounting uses. Prices are micro-yuan per million tokens with the date they were read.
import { deriveKnownModels } from '@osborn-pa/llm-registry/derive';
export const KNOWN_MODELS = deriveKnownModels('pa');
const UNKNOWN = Object.freeze({ context_tokens: 128000, max_output_tokens: 8192, json_mode: false, json_needs_keyword: false, stream: false });
/** The registry entry, or null when the page should treat the model as unknown. */
export function knownDefaults(providerId, name) {
  const entry = Object.hasOwn(KNOWN_MODELS, providerId) && Object.hasOwn(KNOWN_MODELS[providerId], name) ? KNOWN_MODELS[providerId][name] : null;
  return entry || null;
}
/** Draft values for a model being added: known defaults or the conservative fallback. */
export function defaultsFor(providerId, name) {
  const k = knownDefaults(providerId, name);
  if (!k) return { ...UNKNOWN, expect_response_model: null, price: null, known: false, hint: null };
  return { context_tokens: k.context_tokens, max_output_tokens: k.max_output_tokens, json_mode: k.json_mode, json_needs_keyword: k.json_needs_keyword, stream: k.stream,
    expect_response_model: k.response_model ?? null, price: k.price ? { input: k.price.input, output: k.price.output, as_of: k.price.as_of } : null, known: true, hint: k.hint ?? null };
}
/** Suggestions shown when the provider's model list cannot be fetched. */
export function suggest(providerId) {
  if (!Object.hasOwn(KNOWN_MODELS, providerId)) return [];
  return Object.entries(KNOWN_MODELS[providerId]).map(([id, k]) => ({ id, known: true, hint: k.hint ?? null }));
}
