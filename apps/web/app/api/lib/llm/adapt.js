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
