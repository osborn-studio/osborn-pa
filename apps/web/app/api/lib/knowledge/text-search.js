// Knowledge search (knowledge loop item 5, 2026-10-07): ranked matches over title, the visible
// Brain analysis (summary, topics) and the body, from the service-only knowledge_search RPC.
// Callers keep their own filters and paging; this module only orders and annotates.

import { embedText } from "./embed.js";

const MAX_HITS = 200;

const FILTER_KEYS = ["status", "folder", "tag", "corpus_state", "action_state"];

/** Ranked hits, [] for an unusable query, or null when the RPC is not deployed (title fallback).
 * The Reader list filters run inside the RPC, before its limit. */
export async function searchKnowledge(db, userId, query, filters = {}, { machine = false } = {}) {
  const q = typeof query === "string" ? query.trim() : "";
  if (!q || q.length > 200) return [];
  const p_filters = Object.fromEntries(FILTER_KEYS.filter((k) => typeof filters[k] === "string" && filters[k] !== "").map((k) => [k, filters[k]]));
  // machine: BRAIN_MACHINE_ENABLED=owner — analysis is searchable and bodies follow the canonical Reader.
  const request = db.rpc("knowledge_search", { p_user: userId, p_query: q, p_limit: MAX_HITS, p_filters, p_machine: machine === true });
  // Same deadline as the list's other bounded reads.
  const { data, error } = await (typeof request?.abortSignal === "function" ? request.abortSignal(AbortSignal.timeout(8000)) : request);
  if (error) {
    if (error.code === "PGRST202" || (error.code === "42883" && /knowledge_search\s*\(/.test(error.message ?? ""))) return null;
    if (error.code === "22023") return [];
    throw Object.assign(new Error("KNOWLEDGE_SEARCH_UNAVAILABLE"), { cause: error });
  }
  return Array.isArray(data) ? data : [];
}

/** Filtered rows (any order) -> one page in search-rank order, each with { fields, snippet }. */
export function orderSearchPage(rows, hits, { page, limit }) {
  const position = new Map(hits.map((hit, index) => [hit.saved_id, index]));
  const ordered = (rows || [])
    .filter((row) => position.has(row.id))
    .sort((a, b) => position.get(a.id) - position.get(b.id))
    .map((row) => {
      const hit = hits[position.get(row.id)];
      return { ...row, search: { fields: hit.fields ?? [], snippet: hit.snippet ?? null } };
    });
  const from = (page - 1) * limit;
  return { articles: ordered.slice(from, from + limit), total: ordered.length };
}

// Semantic search (knowledge loop item 7): the service-only knowledge_semantic_search RPC returns
// one hit per article (its closest current-revision grain as the snippet) within a cosine
// distance, with the Reader filters and the keyword-hit exclusion applied before its limit.
// One deadline bounds the query embedding and the database read. Empty when the query cannot be
// embedded; errors surface so the caller falls back to keyword-only results.
const SEMANTIC_MAX_DISTANCE = 0.6;
const SEMANTIC_DEADLINE_MS = 6000;

export async function semanticHits(db, userId, query, { exclude = new Set(), filters = {}, machine = false, embed = embedText, limit = 30, maxDistance = SEMANTIC_MAX_DISTANCE } = {}) {
  const q = typeof query === "string" ? query.trim() : "";
  if (!q || q.length > 200) return [];
  const signal = AbortSignal.timeout(SEMANTIC_DEADLINE_MS);
  const vector = await embed(q, { signal, userId });
  if (!Array.isArray(vector) || vector.length === 0) return [];
  const p_filters = Object.fromEntries(FILTER_KEYS.filter((k) => typeof filters[k] === "string" && filters[k] !== "").map((k) => [k, filters[k]]));
  const request = db.rpc("knowledge_semantic_search", {
    p_user: userId, p_embedding: `[${vector.join(",")}]`, p_limit: limit, p_max_distance: maxDistance,
    p_filters, p_exclude: [...exclude].slice(0, 500), p_machine: machine === true,
  });
  const { data, error } = await (typeof request?.abortSignal === "function" ? request.abortSignal(signal) : request);
  if (error) throw Object.assign(new Error("KNOWLEDGE_SEMANTIC_UNAVAILABLE"), { cause: error });
  return (Array.isArray(data) ? data : []).map((hit) => ({ saved_id: hit.saved_id, rank: 0, fields: ["semantic"], snippet: hit.snippet ?? null }));
}
