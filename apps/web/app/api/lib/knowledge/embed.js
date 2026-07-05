// app/api/lib/knowledge/embed.js
//
// OSBORN Knowledge Layer M3 (vector half) — text → embedding vector.
// Default provider: SiliconFlow (硅基流动) OpenAI-compatible /embeddings,
// model BAAI/bge-m3, 1024-dim, multilingual (also covers Chinese, where the
// 'english' lexical FTS can't tokenize). Everything is overridable via env or
// opts, and every call is FAIL-SAFE: any error returns null / nulls so grain
// enrichment is never broken by an embedding outage.
//
// Env: EMBEDDING_API_KEY (or SILICONFLOW_API_KEY), EMBEDDING_API_URL,
//      EMBEDDING_MODEL. The vector dimension is baked into the pgvector column
//      (migration 0023) and MUST match the model - see EMBEDDING_DIM.

export const EMBEDDING_DIM = 1024; // BAAI/bge-m3

const DEFAULT_URL = "https://api.siliconflow.cn/v1/embeddings";
const DEFAULT_MODEL = "BAAI/bge-m3";
const DEFAULT_TIMEOUT_MS = 10_000;

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function isValidEmbedding(value) {
  return (
    Array.isArray(value) &&
    value.length === EMBEDDING_DIM &&
    value.every((entry) => Number.isFinite(entry))
  );
}

function resolveKey(opts) {
  if (opts.apiKey !== undefined) return opts.apiKey || null;
  if (opts.envKey === null) return null;
  return process.env.EMBEDDING_API_KEY || process.env.SILICONFLOW_API_KEY || null;
}

async function callEmbeddings(input, opts = {}) {
  const key = resolveKey(opts);
  if (!key) return null;
  const url = opts.apiUrl || process.env.EMBEDDING_API_URL || DEFAULT_URL;
  const model = opts.model || process.env.EMBEDDING_MODEL || DEFAULT_MODEL;
  const fetchFn = opts.fetch || fetch;
  if (!isHttpsUrl(url)) return null;

  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, input }),
      signal: opts.signal || AbortSignal.timeout(opts.timeoutMs || DEFAULT_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const data = Array.isArray(json?.data) ? json.data : null;
    return data;
  } catch {
    return null;
  }
}

/**
 * Embed a single string. Returns number[] or null.
 */
export async function embedText(text, opts = {}) {
  if (typeof text !== "string" || text.trim().length === 0) return null;
  const data = await callEmbeddings(text, opts);
  const embedding = data?.[0]?.embedding;
  return isValidEmbedding(embedding) ? embedding : null;
}

/**
 * Embed a batch. Returns an array the SAME length as inputs, each entry a
 * number[] or null. Never throws.
 */
export async function embedBatch(texts, opts = {}) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  const data = await callEmbeddings(texts, opts);
  if (!data) return texts.map(() => null);
  // Map results back by index (defensive: providers may return out of order).
  const byIndex = new Map(data.map((d) => [d.index, d.embedding]));
  return texts.map((_, i) => {
    const embedding = byIndex.get(i) || data[i]?.embedding;
    return isValidEmbedding(embedding) ? embedding : null;
  });
}
