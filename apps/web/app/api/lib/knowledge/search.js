// app/api/lib/knowledge/search.js
//
// OSBORN Knowledge Layer M3 - grain-level retrieval.
// Wraps the search_grains RPC (Postgres full-text, ts_rank_cd) and returns
// citation-ready hits: each carries the grain id/text/kind plus its source
// item's title, url, and canonical_id for provenance — exactly what an answer
// layer needs to attach citations.
//
// Lexical and vector retrieval share this shape and hybrid mode combines
// their rankings with reciprocal rank fusion.

import { getServiceSupabase } from "./supabase.js";
import { embedText } from "./embed.js";

function mapRow(r) {
  return {
    grainId: r.grain_id,
    contentItemId: r.content_item_id,
    ordinal: r.ordinal,
    kind: r.kind,
    text: r.text,
    quote: r.quote ?? undefined,
    rank: r.rank,
    distance: typeof r.distance === "number" ? r.distance : undefined,
    item: { title: r.item_title, url: r.item_url, canonicalId: r.canonical_id },
  };
}

/**
 * Reciprocal Rank Fusion. Merges N ranked lists of hits into one ordering:
 * score(id) = Σ 1/(k + rank_in_list), rank 1-based. An item appearing near the
 * top of multiple lists wins. Returns [{ id, score }] sorted desc.
 *
 * @param {Array<Array<{ grainId: string }>>} lists
 * @param {{ k?: number }} [opts]
 */
export function reciprocalRankFusion(lists = [], opts = {}) {
  const k = Number.isFinite(opts.k) ? opts.k : 60;
  const scores = new Map();
  for (const list of lists) {
    (list || []).forEach((hit, i) => {
      const id = hit.grainId;
      if (!id) return;
      scores.set(id, (scores.get(id) || 0) + 1 / (k + i + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}

/**
 * Lexical grain search, scoped to a user.
 *
 * @param {string} query
 * @param {{ userId?: string }} [scope]
 * @param {{ limit?: number }} [opts]
 * @returns {Promise<{ query: string, hits: Array<object> }>}
 */
export async function searchGrains(query, scope = {}, opts = {}) {
  const q = typeof query === "string" ? query.trim() : "";
  if (!q) return { query: "", hits: [] };
  if (!scope.userId) return { query: q, hits: [] }; // grains are per-user; no user → no results

  const limit = Number.isInteger(opts.limit) ? opts.limit : 10;
  if (opts.meter) return { query: q, hits: (await opts.meter({ query: q, limit })).map(mapRow) };
  const sb = getServiceSupabase();
  const { data, error } = await sb.rpc("search_grains", {
    p_user_id: scope.userId,
    p_query: q,
    p_limit: limit,
  });
  if (error) throw error;

  return { query: q, hits: (data || []).map(mapRow) };
}

/**
 * Vector grain search. Embeds the query and runs cosine nearest-neighbour
 * over grain.embedding. Returns empty hits (no RPC) when embeddings are
 * unavailable, so it degrades cleanly to lexical-only in hybrid mode.
 *
 * @param {{ limit?: number, embed?: Function }} [opts]  embed injectable for tests
 */
export async function searchGrainsVector(query, scope = {}, opts = {}) {
  const q = typeof query === "string" ? query.trim() : "";
  if (!q || !scope.userId) return { query: q, hits: [] };

  const embed = opts.embed || embedText;
  const vector = await embed(q, { userId: scope.userId });   // the searching user pays for the query embedding
  if (!Array.isArray(vector) || vector.length === 0) return { query: q, hits: [] };

  const limit = Number.isInteger(opts.limit) ? opts.limit : 10;
  const sb = getServiceSupabase();
  const { data, error } = await sb.rpc("search_grains_vector", {
    p_user_id: scope.userId,
    p_embedding: `[${vector.join(",")}]`, // pgvector text literal
    p_limit: limit,
  });
  if (error) throw error;

  return { query: q, hits: (data || []).map(mapRow) };
}

/**
 * Hybrid retrieval: lexical + vector, fused via RRF. Degrades to lexical-only
 * when embeddings are unavailable (the reported `mode` reflects which ran).
 *
 * @returns {Promise<{ query: string, mode: 'hybrid'|'lexical', hits: Array<object> }>}
 */
export async function searchGrainsHybrid(query, scope = {}, opts = {}) {
  const q = typeof query === "string" ? query.trim() : "";
  if (!q || !scope.userId) return { query: q, mode: "lexical", hits: [] };

  const limit = Number.isInteger(opts.limit) ? opts.limit : 10;
  const [lexical, vector] = await Promise.all([
    searchGrains(q, scope, { limit }),
    searchGrainsVector(q, scope, { limit, embed: opts.embed }),
  ]);

  // No vector results (no embedding key / empty) → pure lexical.
  if (vector.hits.length === 0) {
    return { query: q, mode: "lexical", hits: lexical.hits.slice(0, limit) };
  }

  const fused = reciprocalRankFusion([lexical.hits, vector.hits], { k: opts.k });
  const byId = new Map();
  for (const h of [...lexical.hits, ...vector.hits]) if (!byId.has(h.grainId)) byId.set(h.grainId, h);
  const hits = fused.map((f) => ({ ...byId.get(f.id), fusionScore: f.score })).slice(0, limit);

  return { query: q, mode: "hybrid", hits };
}
