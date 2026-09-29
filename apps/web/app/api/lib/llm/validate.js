import { LLMError } from './errors.js';
import { PROVIDERS } from './providers.js';
import { TASKS } from './tasks.js';
const MODEL_KEYS = ['provider', 'name', 'enabled', 'context_tokens', 'max_output_tokens', 'json_mode', 'json_needs_keyword', 'stream', 'expect_response_model', 'price'];
const TASK_KEYS = ['models', 'temperature', 'max_tokens', 'attempt_timeout_ms', 'deadline_ms'];
const int = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const obj = v => v && typeof v === 'object' && !Array.isArray(v);
const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
// Whole-document validation (design §11). Returns a deep-frozen copy or throws with every failing path.
export function validateConfig(input) {
  const errors = [];
  const bad = path => errors.push(path);
  if (!obj(input) || input.schema !== 'pa-llm-config-v1' || !obj(input.models) || !obj(input.tasks)) throw new LLMError('LLM_CONFIG_INVALID', 'config', 422, { details: ['schema'] });
  for (const k of Object.keys(input)) if (!['schema', 'models', 'tasks'].includes(k)) bad(k);
  const models = Object.entries(input.models);
  if (models.length < 1 || models.length > 64) bad('models');
  for (const [id, m] of models) {
    const p = `models.${id}`;
    if (!obj(m)) { bad(p); continue; }
    for (const k of Object.keys(m)) if (!MODEL_KEYS.includes(k)) bad(`${p}.${k}`);
    if (!Object.hasOwn(PROVIDERS, m.provider)) bad(`${p}.provider`);
    if (typeof m.name !== 'string' || !/^[A-Za-z0-9._:/-]{1,100}$/.test(m.name) || id !== `${m.provider}:${m.name}`) bad(`${p}.name`);
    // The Gemini adapter implements neither streaming nor response_format: reject rather than ignore.
    if (m.stream && PROVIDERS[m.provider]?.protocol === 'gemini') bad(`${p}.stream`);
    if ((m.json_mode || m.json_needs_keyword) && PROVIDERS[m.provider]?.protocol === 'gemini') bad(`${p}.json_mode`);
    for (const k of ['enabled', 'json_mode', 'json_needs_keyword', 'stream']) if (typeof m[k] !== 'boolean') bad(`${p}.${k}`);
    if (!int(m.context_tokens, 1024, 10_000_000)) bad(`${p}.context_tokens`);
    if (!int(m.max_output_tokens, 1, 1_000_000)) bad(`${p}.max_output_tokens`);
    if (m.expect_response_model !== null && (typeof m.expect_response_model !== 'string' || !/^[A-Za-z0-9._:/-]{1,100}$/.test(m.expect_response_model))) bad(`${p}.expect_response_model`);
    const pr = m.price;
    if (!obj(pr) || Object.keys(pr).sort().join() !== 'input,output,version' || !int(pr.version, 1, 1_000_000)
      || ![pr.input, pr.output].every(v => v === null || int(v, 0, 1_000_000_000_000))) bad(`${p}.price`);
  }
  for (const name of Object.keys(input.tasks)) if (!Object.hasOwn(TASKS, name)) bad(`tasks.${name}`);
  for (const [name, spec] of Object.entries(TASKS)) {
    const p = `tasks.${name}`, t = input.tasks[name];
    if (!obj(t)) { bad(p); continue; }
    for (const k of Object.keys(t)) if (!TASK_KEYS.includes(k)) bad(`${p}.${k}`);
    const list = t.models;
    const okList = Array.isArray(list) && list.length >= 1 && list.length <= 3 && new Set(list).size === list.length
      && list.every(id => typeof id === 'string' && obj(input.models[id]) && input.models[id].enabled === true
        && (spec.output !== 'stream' || input.models[id].stream === true)
        && (t.max_tokens == null || t.max_tokens <= input.models[id].max_output_tokens))
      && (!spec.artifact || list.length === 1)
      && (!spec.requireResponseModel || list.every(id => typeof input.models[id]?.expect_response_model === 'string'));
    if (!okList) bad(`${p}.models`);
    if (t.temperature !== null && !(typeof t.temperature === 'number' && t.temperature >= 0 && t.temperature <= 2)) bad(`${p}.temperature`);
    if (!int(t.max_tokens, 1, 1_000_000)) bad(`${p}.max_tokens`);
    if (!int(t.attempt_timeout_ms, 1000, 120000)) bad(`${p}.attempt_timeout_ms`);
    if (!int(t.deadline_ms, 1000, spec.maxDeadlineMs ?? 280000) || t.deadline_ms < t.attempt_timeout_ms) bad(`${p}.deadline_ms`);
  }
  if (errors.length) throw new LLMError('LLM_CONFIG_INVALID', 'config', 422, { details: [...new Set(errors)] });
  return freeze(structuredClone(input));
}
