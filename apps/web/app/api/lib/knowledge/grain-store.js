// app/api/lib/knowledge/grain-store.js
//
// OSBORN Knowledge Layer M2 — persist grains for a content_item.
// Re-extraction upserts the fresh dense ordinal set before deleting any stale
// tail. A failed write therefore preserves the previous searchable grains.
// Best-effort like the rest of the canonical layer: grain enrichment must
// never break a save.

import { getServiceSupabase } from "./supabase.js";
import { extractGrains } from "./grain-extract.js";
import { embedBatch } from "./embed.js";

// pgvector wants the text literal '[a,b,c]'. Non-array embeddings → null.
function toVectorLiteral(embedding) {
  return Array.isArray(embedding) && embedding.length > 0 ? `[${embedding.join(",")}]` : null;
}

/**
 * Replace the grains for a content_item.
 *
 * @param {string} contentItemId
 * @param {Array<{ ordinal:number, kind:string, text:string, quote?:string, char_start?:number, char_end?:number }>} grains
 * @param {{ userId?: string }} [scope]
 * @returns {Promise<{ count: number }>}
 */
export async function storeGrains(contentItemId, grains, scope = {}) {
  if (!contentItemId) return { count: 0 };
  if (!scope.userId) return { count: 0 }; // grain.user_id is NOT NULL, RLS-scoped
  if (!Array.isArray(grains) || grains.length === 0) return { count: 0 };

  const sb = getServiceSupabase();

  const rows = grains.map((g) => ({
    content_item_id: contentItemId,
    user_id: scope.userId,
    ordinal: g.ordinal,
    kind: g.kind,
    text: g.text,
    quote: g.quote || null,
    char_start: Number.isInteger(g.char_start) ? g.char_start : null,
    char_end: Number.isInteger(g.char_end) ? g.char_end : null,
    embedding: toVectorLiteral(g.embedding),
  }));

  const { error: upsertError } = await sb
    .from("grain")
    .upsert(rows, { onConflict: "content_item_id,ordinal" });
  if (upsertError) throw upsertError;

  const { error: deleteError } = await sb
    .from("grain")
    .delete()
    .eq("content_item_id", contentItemId)
    .eq("user_id", scope.userId)
    .gte("ordinal", rows.length);
  if (deleteError) throw deleteError;

  return { count: rows.length };
}

/**
 * Extract grains from a body and persist them. Fail-safe: returns
 * { count: 0 } and never throws, so it is safe to fire in the background
 * after a save (like digest generation).
 *
 * @param {{ contentItemId?: string, title?: string, content?: string }} args
 * @param {{ userId?: string }} [scope]
 * @param {{ chatCompletion?: Function, maxGrains?: number }} [deps]
 * @returns {Promise<{ count: number }>}
 */
export async function extractAndStoreGrains(args = {}, scope = {}, deps = {}) {
  try {
    const { contentItemId, title, content } = args;
    if (!contentItemId) return { count: 0 };
    const grains = await extractGrains({ title, content }, { ...deps, userId: scope.userId });
    if (grains.length === 0) return { count: 0 };

    // Backfill embeddings (best-effort). embedBatch returns nulls on any
    // failure, so grains still persist (lexical-only) when embeddings are down.
    const embed = deps.embedBatch || embedBatch;
    const vectors = await embed(grains.map((g) => g.text), { ...(deps.embedOpts || {}), userId: scope.userId });
    const withEmbeddings = grains.map((g, i) => ({ ...g, embedding: Array.isArray(vectors?.[i]) ? vectors[i] : null }));

    return await storeGrains(contentItemId, withEmbeddings, scope);
  } catch (e) {
    console.error("[grain] extract/store failed:", e?.message);
    return { count: 0 };
  }
}
