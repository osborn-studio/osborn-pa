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

// Semantic search (knowledge loop item 7): grains of the current revision of non-removed articles,
// nearest to the query embedding. One hit per article (its closest grain as the snippet), within
// a cosine distance, after the keyword hits. Empty when the query cannot be embedded.
const SEMANTIC_MAX_DISTANCE = 0.6;
const SEMANTIC_GRAINS = 60;

export async function semanticHits(db, userId, query, { exclude = new Set(), embed = embedText, limit = 30, maxDistance = SEMANTIC_MAX_DISTANCE } = {}) {
  const q = typeof query === "string" ? query.trim() : "";
  if (!q || q.length > 200) return [];
  const vector = await embed(q, { signal: AbortSignal.timeout(5000) });
  if (!Array.isArray(vector) || vector.length === 0) return [];
  const { data, error } = await db.rpc("search_grains_vector", { p_user_id: userId, p_embedding: `[${vector.join(",")}]`, p_limit: SEMANTIC_GRAINS });
  if (error) throw Object.assign(new Error("KNOWLEDGE_SEMANTIC_UNAVAILABLE"), { cause: error });
  const best = new Map();
  for (const row of data || []) {
    if (!(row?.distance <= maxDistance) || best.has(row.content_item_id)) continue;
    best.set(row.content_item_id, row);
  }
  if (best.size === 0) return [];
  const items = await db.from("content_item").select("id, saved_url_id").eq("user_id", userId).in("id", [...best.keys()]);
  if (items.error) throw Object.assign(new Error("KNOWLEDGE_SEMANTIC_UNAVAILABLE"), { cause: items.error });
  const savedOf = new Map((items.data || []).map((item) => [item.id, item.saved_url_id]));
  const hits = [];
  for (const [itemId, row] of best) {
    const saved = savedOf.get(itemId);
    if (!saved || exclude.has(saved)) continue;
    hits.push({ saved_id: saved, rank: 0, fields: ["semantic"], snippet: typeof row.text === "string" ? row.text.slice(0, 160) : null });
    if (hits.length >= limit) break;
  }
  return hits;
}
