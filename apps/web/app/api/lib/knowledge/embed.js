// app/api/lib/knowledge/embed.js
//
// Text → embedding vector (knowledge loop item 7): OpenAI text-embedding-3-small with
// dimensions=1024, matching the grain.embedding vector(1024) column and its HNSW index.
// The key comes from the LLM settings layer's provider registry (OPENAI_API_KEY) and every call
// writes one usage row (task "embed", config_version 0 = code-pinned, not admin-configurable:
// the task catalogue requires every task in every config version). FAIL-SAFE: any provider
// failure returns null / nulls and is recorded as a failed attempt.
// Spend admission (second-user design §3.5, I8): opts.userId is the tenant billed on the
// `embedding` meter. Each request reserves input bytes × price before the call; a refusal
// (SPEND_LIMIT, SPEND_LIMIT_MISSING, SPEND_BOUND_UNAVAILABLE, SPEND_UNAVAILABLE) is THROWN so
// callers can tell "quota exhausted" from "embeddings unavailable", never silently null.

import { randomUUID } from "node:crypto";
import { providerKey } from "../llm/providers.js";
import { httpClass } from "../llm/errors.js";
import { usageRecorder, costMicroCny } from "../llm/usage.js";
import { admitAttempt, inputTokenUpperBound } from "../llm/admission.js";
import { upperBoundMicroCny } from "../llm/spend.js";

export const EMBEDDING_DIM = 1024;
export const EMBEDDING_MODEL = "text-embedding-3-small";
// $0.02 per million input tokens at ~7.2 CNY/USD, in micro-CNY per million tokens (2026-10).
export const EMBEDDING_PRICE = Object.freeze({ version: 1, input: 144000, output: 0 });

const EMBEDDINGS_URL = "https://api.openai.com/v1/embeddings";
const DEFAULT_TIMEOUT_MS = 10_000;

function isValidEmbedding(value) {
  return Array.isArray(value) && value.length === EMBEDDING_DIM && value.every((entry) => Number.isFinite(entry));
}

function resolveKey(opts) {
  if (opts.apiKey !== undefined) return opts.apiKey || null;
  return providerKey("openai")?.value || null;
}

// One request for n inputs. Returns n vectors, or null when anything is missing or malformed:
// indices must be exactly 0..n-1 so a vector can never be attached to the wrong text.
async function callEmbeddings(inputs, opts = {}) {
  const key = resolveKey(opts);
  if (!key) return null;
  const fetchFn = opts.fetch || fetch;
  const usage = opts.usage || usageRecorder();
  const started = Date.now();
  // One id for the reservation (request_id, attempt_no 1) and the usage row (call_id, attempt 0): the spend
  // reconciler (llm_spend_reconcile) joins them on exactly this pair, as it does for client.js complete().
  const callId = randomUUID();
  const record = (ok, errorClass, inputTokens = null, responseModel = null) => usage.add({
    call_id: callId, attempt: 0, task: "embed", config_version: 0, provider_id: "openai", model: EMBEDDING_MODEL,
    response_model: responseModel, ok, error_class: ok ? null : errorClass, input_tokens: inputTokens,
    output_tokens: inputTokens == null ? null : 0, unit_price_input: EMBEDDING_PRICE.input, unit_price_output: EMBEDDING_PRICE.output,
    price_version: EMBEDDING_PRICE.version,
    cost_micro_cny: costMicroCny({ input: inputTokens, output: inputTokens == null ? null : 0 }, EMBEDDING_PRICE.input, EMBEDDING_PRICE.output),
    latency_ms: Math.max(0, Date.now() - started), user_id: opts.userId ?? null,
  });
  // I8: one request, one attempt, reserved at input bytes × price before the provider is contacted.
  // A caller abort during admission keeps the fail-safe contract (null, recorded as aborted);
  // spend refusals propagate.
  let spend;
  try {
    spend = await admitAttempt({
      userId: opts.userId, meter: "embedding", requestId: callId, attemptNo: 1, signal: opts.signal, timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
      bound: upperBoundMicroCny({ inputTokens: inputTokenUpperBound(inputs.map((content) => ({ content }))), maxOutputTokens: 0,
        priceInMicroPerMillion: EMBEDDING_PRICE.input, priceOutMicroPerMillion: EMBEDDING_PRICE.output }),
    });
  } catch (error) {
    if (error?.code === "LLM_ABORTED") { record(false, "aborted"); return null; }
    throw error;
  }
  const settleFrom = (tokens) => {
    const actual = costMicroCny({ input: tokens, output: tokens == null ? null : 0 }, EMBEDDING_PRICE.input, EMBEDDING_PRICE.output);
    return actual == null ? spend.keep() : spend.settle(actual);
  };
  const timeout = AbortSignal.timeout(opts.timeoutMs || DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

  let res;
  try {
    res = await fetchFn(EMBEDDINGS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: EMBEDDING_MODEL, input: inputs.length === 1 && opts.single ? inputs[0] : inputs, dimensions: EMBEDDING_DIM, encoding_format: "float" }),
      signal,
    });
  } catch {
    spend.keep();   // outcome unknown: the provider may have billed
    record(false, opts.signal?.aborted ? "aborted" : timeout.aborted ? "timeout" : "network");
    return null;
  }
  if (!res.ok) {
    const cls = httpClass(res.status);
    if (cls === "auth" || cls === "bad_request") await spend.release(); else spend.keep();
    record(false, cls);
    return null;
  }
  let json;
  try { json = await res.json(); } catch { spend.keep(); record(false, "invalid_output"); return null; }
  const tokens = Number.isSafeInteger(json?.usage?.prompt_tokens) && json.usage.prompt_tokens >= 0 ? json.usage.prompt_tokens : null;
  const responseModel = typeof json?.model === "string" && json.model.length <= 100 ? json.model : null;
  const data = Array.isArray(json?.data) ? json.data : null;
  const vectors = new Array(inputs.length).fill(null);
  const valid = data && data.length === inputs.length && data.every((d) => {
    if (!Number.isInteger(d?.index) || d.index < 0 || d.index >= inputs.length || vectors[d.index] || !isValidEmbedding(d.embedding)) return false;
    vectors[d.index] = d.embedding;
    return true;
  });
  await settleFrom(tokens);   // billed whether or not the vectors are usable
  if (!valid) {
    record(false, "invalid_output", tokens, responseModel);
    return null;
  }
  record(true, null, tokens, responseModel);
  return vectors;
}

/** Embed a single string. Returns number[] or null; throws only on a spend refusal. */
export async function embedText(text, opts = {}) {
  if (typeof text !== "string" || text.trim().length === 0) return null;
  const vectors = await callEmbeddings([text], { ...opts, single: true });
  return vectors ? vectors[0] : null;
}

/** Embed a batch. Returns an array the SAME length as inputs (number[] or null each). Throws only on a spend refusal. */
export async function embedBatch(texts, opts = {}) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  const vectors = await callEmbeddings(texts, opts);
  return vectors || texts.map(() => null);
}
