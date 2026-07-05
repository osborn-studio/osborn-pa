// app/api/lib/knowledge/search.js
//
// OSBORN Knowledge Layer M3 (lexical half) — grain-level retrieval.
// Wraps the search_grains RPC (Postgres full-text, ts_rank_cd) and returns
// citation-ready hits: each carries the grain id/text/kind plus its source
// item's title, url, and canonical_id for provenance — exactly what an answer
// layer needs to attach citations.
//
// The vector half (pgvector embeddings + RRF fusion) will layer onto this
// same shape once an embedding provider is chosen; callers won't change.

import { getServiceSupabase } from "./supabase.js";

function mapRow(r) {
  return {
    grainId: r.grain_id,
    contentItemId: r.content_item_id,
    ordinal: r.ordinal,
    kind: r.kind,
    text: r.text,
    quote: r.quote ?? undefined,
    rank: r.rank,
    item: { title: r.item_title, url: r.item_url, canonicalId: r.canonical_id },
  };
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
  const sb = getServiceSupabase();
  const { data, error } = await sb.rpc("search_grains", {
    p_user_id: scope.userId,
    p_query: q,
    p_limit: limit,
  });
  if (error) throw error;

  return { query: q, hits: (data || []).map(mapRow) };
}
