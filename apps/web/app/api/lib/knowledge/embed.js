// app/api/lib/knowledge/embed.js
//
// Text → embedding vector (knowledge loop item 7): OpenAI text-embedding-3-small with
// dimensions=1024, matching the grain.embedding vector(1024) column and its HNSW index.
// The key comes from the LLM settings layer's provider registry (OPENAI_API_KEY) and every call
// writes one usage row (task "embed", config_version 0 = code-pinned, not admin-configurable:
// the task catalogue requires every task in every config version). FAIL-SAFE: any failure
// returns null / nulls and is recorded as a failed attempt.

import { randomUUID } from "node:crypto";
import { providerKey } from "../llm/providers.js";
import { httpClass } from "../llm/errors.js";
import { usageRecorder, costMicroCny } from "../llm/usage.js";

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
  const timeout = AbortSignal.timeout(opts.timeoutMs || DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const record = (ok, errorClass, inputTokens = null, responseModel = null) => usage.add({
    call_id: randomUUID(), attempt: 0, task: "embed", config_version: 0, provider_id: "openai", model: EMBEDDING_MODEL,
    response_model: responseModel, ok, error_class: ok ? null : errorClass, input_tokens: inputTokens,
    output_tokens: inputTokens == null ? null : 0, unit_price_input: EMBEDDING_PRICE.input, unit_price_output: EMBEDDING_PRICE.output,
    price_version: EMBEDDING_PRICE.version,
    cost_micro_cny: costMicroCny({ input: inputTokens, output: inputTokens == null ? null : 0 }, EMBEDDING_PRICE.input, EMBEDDING_PRICE.output),
    latency_ms: Math.max(0, Date.now() - started),
  });

  let res;
  try {
    res = await fetchFn(EMBEDDINGS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: EMBEDDING_MODEL, input: inputs.length === 1 && opts.single ? inputs[0] : inputs, dimensions: EMBEDDING_DIM, encoding_format: "float" }),
      signal,
    });
  } catch {
    record(false, opts.signal?.aborted ? "aborted" : timeout.aborted ? "timeout" : "network");
    return null;
  }
  if (!res.ok) {
    record(false, httpClass(res.status));
    return null;
  }
  let json;
  try { json = await res.json(); } catch { record(false, "invalid_output"); return null; }
  const tokens = Number.isSafeInteger(json?.usage?.prompt_tokens) && json.usage.prompt_tokens >= 0 ? json.usage.prompt_tokens : null;
  const responseModel = typeof json?.model === "string" && json.model.length <= 100 ? json.model : null;
  const data = Array.isArray(json?.data) ? json.data : null;
  const vectors = new Array(inputs.length).fill(null);
  const valid = data && data.length === inputs.length && data.every((d) => {
    if (!Number.isInteger(d?.index) || d.index < 0 || d.index >= inputs.length || vectors[d.index] || !isValidEmbedding(d.embedding)) return false;
    vectors[d.index] = d.embedding;
    return true;
  });
  if (!valid) {
    record(false, "invalid_output", tokens, responseModel);
    return null;
  }
  record(true, null, tokens, responseModel);
  return vectors;
}

/** Embed a single string. Returns number[] or null. */
export async function embedText(text, opts = {}) {
  if (typeof text !== "string" || text.trim().length === 0) return null;
  const vectors = await callEmbeddings([text], { ...opts, single: true });
  return vectors ? vectors[0] : null;
}

/** Embed a batch. Returns an array the SAME length as inputs (number[] or null each). Never throws. */
export async function embedBatch(texts, opts = {}) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  const vectors = await callEmbeddings(texts, opts);
  return vectors || texts.map(() => null);
}
