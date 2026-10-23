import { randomUUID } from 'node:crypto';
import { LLMError, httpClass, FALLBACK_CLASSES } from './errors.js';
import { PROVIDERS, providerKey, buildRequest, parseResponse } from './providers.js';
import { TASKS } from './tasks.js';
import { currentConfig } from './config.js';
import { JSON_KEYWORD_SENTENCE, adaptedSystemPrompt, requestParameters, transportOptions } from './adapt.js';
import { usageRecorder, costMicroCny } from './usage.js';
import { admitAttempt, attemptUpperBound } from './admission.js';

const REFUSALS = ['i cannot', "i can't", "i'm unable", 'i am unable', 'as an ai', 'as a language model', '无法完成', '不能帮助', '抱歉，我无法', '很抱歉，我不能'];
export const isRefusal = text => !!text && REFUSALS.some(p => text.toLowerCase().includes(p));
export function extractJSON(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* continue */ }
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) { try { return JSON.parse(fenced[1].trim()); } catch { /* continue */ } }
  const brace = raw.match(/\{[\s\S]*\}/);
  if (brace) { try { return JSON.parse(brace[0]); } catch { /* continue */ } }
  return null;
}
function attemptOf(id, config, taskConfig) {
  const m = config.models[id];
  return Object.freeze({ model_id: id, provider: m.provider, name: m.name, protocol: PROVIDERS[m.provider].protocol, stream_usage: PROVIDERS[m.provider].stream_usage === true,
    json_mode: m.json_mode, json_needs_keyword: m.json_needs_keyword, stream: m.stream, expect_response_model: m.expect_response_model,
    price: Object.freeze({ ...m.price }), attempt_timeout_ms: taskConfig.attempt_timeout_ms,
    params: Object.freeze({ max_tokens: taskConfig.max_tokens, temperature: taskConfig.temperature }) });
}
// Design §6.1: one immutable snapshot per logical operation.
export async function resolveTask(task) {
  if (!Object.hasOwn(TASKS, task)) throw new LLMError('LLM_UNKNOWN_TASK', 'config', 500);
  const { version, config } = await currentConfig();
  const tc = config.tasks[task], spec = TASKS[task];
  const attempts = tc.models.filter(id => providerKey(config.models[id].provider)).map(id => attemptOf(id, config, tc));
  // primary: the configured first model even without a key — artifact readers derive their
  // recipe from it so cached results stay readable when generation is unavailable.
  return Object.freeze({ task, config_version: version, output: spec.output, refusal: spec.refusal,
    maxResponseBytes: spec.maxResponseBytes, deadline_ms: tc.deadline_ms, primary: attemptOf(tc.models[0], config, tc), attempts: Object.freeze(attempts) });
}
async function readBounded(response, limit, signal) {
  const reader = response.body?.getReader();
  if (!reader) throw new LLMError('LLM_EMPTY_BODY', 'invalid_output', 502);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', size = 0, finished = false;
  const onAbort = () => reader.cancel().catch(() => {});
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw signal.reason;
      if (done) { finished = true; break; }
      size += value.byteLength;
      if (size > limit) throw new LLMError('LLM_RESPONSE_TOO_LARGE', 'invalid_output', 502);
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof LLMError || signal.aborted) throw error;
    throw new LLMError('LLM_INVALID_ENVELOPE', 'invalid_output', 502);
  } finally {
    signal.removeEventListener('abort', onAbort);
    // Stop an unfinished body (oversize, invalid bytes, abort) before the next paid attempt.
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function interpret(snapshot, attempt, parsed, validate) {
  if (parsed.refusal || (snapshot.refusal === 'substring' && isRefusal(parsed.text))) throw new LLMError('LLM_REFUSED', 'refused', 422);
  if (parsed.finish !== 'stop') throw new LLMError('LLM_TRUNCATED', 'truncated', 502);
  // Diagnostic only (admin test call adopts it); business callers ignore the field. Format-checked so no upstream text leaks.
  if (attempt.expect_response_model && parsed.responseModel !== attempt.expect_response_model) throw new LLMError('LLM_MODEL_MISMATCH', 'invalid_output', 502,
    { responseModel: typeof parsed.responseModel === 'string' && /^[A-Za-z0-9._:/-]{1,100}$/.test(parsed.responseModel) ? parsed.responseModel : null });
  const text = parsed.text.trim();
  if (!text) throw new LLMError('LLM_EMPTY_OUTPUT', 'invalid_output', 502);
  let json;
  if (snapshot.output === 'json') { try { json = JSON.parse(text); } catch { throw new LLMError('LLM_INVALID_JSON', 'invalid_output', 502); } }
  if (snapshot.output === 'json_loose') { json = extractJSON(text); if (json == null) throw new LLMError('LLM_INVALID_JSON', 'invalid_output', 502); }
  if (validate) { try { const v = validate(json ?? text); if (json !== undefined) json = v; } catch { throw new LLMError('LLM_VALIDATION_FAILED', 'invalid_output', 502); } }
  return { text, json };
}
/**
 * complete({ snapshot | task, messages, signal, validate, usage, userId })
 * Design §6: fallback only on the classes in FALLBACK_CLASSES, never after a caller abort,
 * at most 3 attempts within deadline_ms. Stream tasks return the provider body before any
 * byte is consumed; the caller reports the outcome with finish(ok, errorClass).
 * Spend admission (second-user design §3.5, I8): userId is the tenant billed. Every provider
 * attempt first reserves its upper bound on the llm_text meter under one request id (this call)
 * and its attempt number; a refusal (SPEND_*) ends the call without contacting any provider and
 * is never fallback-eligible. Success settles at actual usage; a definite 4xx refusal releases;
 * timeouts, network failures, 5xx and failures without a usage report keep the reservation.
 */
export async function complete({ snapshot, task, messages, signal, validate, usage = usageRecorder(), testTask, userId }) {
  const s = snapshot || await resolveTask(task);
  if (!s.attempts.length) throw new LLMError('LLM_NOT_CONFIGURED', 'config', 503);
  const callId = randomUUID(), started = Date.now();
  const caller = signal || new AbortController().signal;
  let last = null, i = 0, billed = false;   // billed: an earlier attempt kept or settled its reservation
  const skip = new Set();   // providers that rejected credentials or parameters (4xx) are not retried
  for (const a of s.attempts) {
    if (i >= 3) break;
    if (skip.has(a.provider)) continue;
    if (caller.aborted) throw new LLMError('LLM_ABORTED', 'aborted', 499);
    const remaining = s.deadline_ms - (Date.now() - started);
    if (remaining < 1000) break;
    const n = i++;
    const t0 = Date.now();
    const row = (ok, cls, parsed = {}) => usage.add({ call_id: callId, attempt: n, task: testTask || s.task, config_version: s.config_version,
      provider_id: a.provider, model: a.name, response_model: parsed.responseModel ?? null, ok, error_class: ok ? null : cls,
      input_tokens: parsed.inputTokens ?? null, output_tokens: parsed.outputTokens ?? null, unit_price_input: a.price.input,
      unit_price_output: a.price.output, price_version: a.price.version,
      cost_micro_cny: costMicroCny({ input: parsed.inputTokens ?? null, output: parsed.outputTokens ?? null }, a.price.input, a.price.output),
      latency_ms: Date.now() - t0, user_id: userId ?? null });
    let adapted = messages.map(m => (m.role === 'system' ? { ...m, content: adaptedSystemPrompt(a, s.output, m.content) } : m));
    // Keyword-enforcing providers need the JSON instruction even when the caller sent no system message.
    if (s.output === 'json' && a.json_needs_keyword && !messages.some(m => m.role === 'system')) adapted = [{ role: 'system', content: JSON_KEYWORD_SENTENCE }, ...adapted];
    // I8: reserve this attempt's upper bound before any provider contact, within the caller's
    // signal and the deadline. A refusal is final (not a provider attempt: no usage row, no fallback).
    let spend;
    try { spend = await admitAttempt({ userId, meter: 'llm_text', bound: attemptUpperBound(a, adapted), requestId: callId, attemptNo: n + 1, signal: caller, timeoutMs: remaining }); }
    // `paid`: an earlier attempt of this call may already have been billed (workers keep their ledger row).
    catch (error) { throw Object.assign(error, { paid: billed }); }
    const settleFrom = parsed => {
      const actual = costMicroCny({ input: parsed?.inputTokens ?? null, output: parsed?.outputTokens ?? null }, a.price.input, a.price.output);
      return actual == null || !Number.isSafeInteger(actual) || actual < 0 || actual > 1_000_000_000_000 ? spend.keep() : spend.settle(actual);
    };
    // Accounting took time: re-measure the budget; too little left means nothing is sent (release).
    const left = s.deadline_ms - (Date.now() - started);
    if (left < 1000) { await spend.release(); break; }
    const timeout = AbortSignal.timeout(Math.min(a.attempt_timeout_ms, left));
    const attemptSignal = AbortSignal.any([caller, timeout]);
    try {
      const key = providerKey(a.provider);
      if (!key) throw new LLMError('LLM_KEY_MISSING', 'auth', 503);
      const { url, init } = buildRequest(a.provider, a.name, adapted, { ...requestParameters(a, s.output), ...transportOptions(a, s.output) }, key);
      let response;
      try { response = await fetch(url, { ...init, signal: attemptSignal }); }
      catch { throw caller.aborted ? new LLMError('LLM_ABORTED', 'aborted', 499) : timeout.aborted ? new LLMError('LLM_TIMEOUT', 'timeout', 504) : new LLMError('LLM_NETWORK', 'network', 502); }
      if (!response.ok) { response.body?.cancel().catch(() => {}); throw new LLMError('LLM_HTTP_' + response.status, httpClass(response.status), 502); }
      if (s.output === 'stream') {
        // Settlement is decided by the caller's finish(): with the provider's final usage frame the reservation is
        // settled on the spot (success or billed failure alike — the provider charged either way); without usage it is
        // kept until reconciliation (§3.5). Callers MUST await finish(): admission hands a slow RPC to after() only
        // while the request is alive (TokenHub learnings design §5.3). Token counts are bounded to the usage table's
        // integer columns; anything else counts as "no usage".
        let done = false;
        const tokens = v => (Number.isSafeInteger(v) && v >= 0 && v <= 2_147_483_647 ? v : null);
        return { body: response.body, provider: a.provider, model: a.name, config_version: s.config_version, fallback_index: n,
          finish(okFlag, cls = 'invalid_output', usage = null) {
            if (done) return Promise.resolve(); done = true;
            const inputTokens = tokens(usage?.inputTokens), outputTokens = tokens(usage?.outputTokens);
            // Cost must be a safe integer in 0..1e12 (spend_settle's bigint and the usage table's cost column); otherwise the
            // usage counts as unknown: keep the reservation and write no token numbers (design §5.3).
            const cost = inputTokens !== null && outputTokens !== null ? costMicroCny({ input: inputTokens, output: outputTokens }, a.price.input, a.price.output) : null;
            const costOk = cost === null || (Number.isSafeInteger(cost) && cost >= 0 && cost <= 1_000_000_000_000);
            const parsed = inputTokens !== null && outputTokens !== null && costOk
              ? { inputTokens, outputTokens, responseModel: typeof usage?.responseModel === 'string' && /^[A-Za-z0-9._:/-]{1,100}$/.test(usage.responseModel) ? usage.responseModel : null }
              : {};
            row(!!okFlag, okFlag ? null : cls, parsed);
            return Promise.resolve(settleFrom(parsed));   // keep() is synchronous; callers await uniformly
          } };
      }
      let parsed;
      try { parsed = parseResponse(a.protocol, await readBounded(response, s.maxResponseBytes, attemptSignal)); }
      catch (error) { if (caller.aborted) throw new LLMError('LLM_ABORTED', 'aborted', 499); if (timeout.aborted) throw new LLMError('LLM_TIMEOUT', 'timeout', 504); throw error; }
      try {
        const out = interpret(s, a, parsed, validate);
        row(true, null, parsed);
        await settleFrom(parsed);
        return { ...out, provider: a.provider, model: a.name, response_model: parsed.responseModel, config_version: s.config_version,
          fallback_index: n, usage: { input: parsed.inputTokens, output: parsed.outputTokens } };
      } catch (error) {
        // Billed refusal or unusable output: settle at the provider's reported usage, else keep.
        row(false, error.cls, parsed); await settleFrom(parsed); throw Object.assign(error, { recorded: true });
      }
    } catch (error) {
      const e = error instanceof LLMError ? error : new LLMError('LLM_NETWORK', 'network', 502);
      if (!e.recorded) row(false, e.cls);
      // Definite 4xx refusals (credentials, parameters) cannot have been billed; everything else may.
      if (e.cls === 'auth' || e.cls === 'bad_request') await spend.release(); else { spend.keep(); billed = true; }
      if (e.cls === 'aborted' || !FALLBACK_CLASSES.has(e.cls)) throw e;
      if (e.cls === 'auth' || e.cls === 'bad_request') skip.add(a.provider);   // design §6: skip this provider for the call
      last = e;
    }
  }
  throw new LLMError('LLM_ALL_FAILED', last?.cls || 'timeout', 502, { lastCode: last?.code || 'LLM_DEADLINE', ...(last?.code === 'LLM_MODEL_MISMATCH' ? { responseModel: last.responseModel ?? null } : {}) });
}
/** One attempt against one enabled model, no fallback (admin test call, design §11). */
export async function testModel(modelId, usage, signal, userId, snapshotConfig) {
  // The admin page passes the database snapshot it just saved; business callers never do.
  const { version, config } = snapshotConfig ?? await currentConfig();
  const m = config.models[modelId];
  if (!m || !m.enabled) throw new LLMError('LLM_UNKNOWN_MODEL', 'config', 422);
  // Room for reasoning models to finish a one-word answer; the prompt keeps real output tiny.
  const tc = { models: [modelId], temperature: 0, max_tokens: Math.min(512, m.max_output_tokens), attempt_timeout_ms: 20000, deadline_ms: 20000 };
  const snapshot = Object.freeze({ task: 'test', config_version: version, output: 'text', refusal: 'none', maxResponseBytes: 65536,
    deadline_ms: 20000, attempts: providerKey(m.provider) ? [attemptOf(modelId, config, tc)] : [] });
  return complete({ snapshot, signal, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], usage, testTask: 'test', userId });
}
