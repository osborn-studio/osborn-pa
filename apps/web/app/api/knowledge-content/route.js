// app/api/knowledge-content/route.js — Fetch full article content
// GET /api/knowledge-content?id=<uuid>
// Reads from Supabase saved_urls.content column (stored at save time)
// Auth: concrete session user or private integration principal.

import { NextResponse } from "next/server";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { UUID, translationPreflight } from "../lib/knowledge/translation-artifacts.js";

export async function GET(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId || !UUID.test(userId) || !process.env.OWNER_USER_ID || userId !== process.env.OWNER_USER_ID) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.toLowerCase();
  if (!id) {
    return NextResponse.json({ error: "id parameter required" }, { status: 400 });
  }
  if (!UUID.test(id)) {
    return NextResponse.json({ error: "id must be a valid UUID" }, { status: 400 });
  }

  try {
    const sb = getServiceSupabase();
    const readOriginal = () => sb.from("saved_urls").select("*").eq("id", id).eq("user_id", userId).single();
    let { data: article, error } = await readOriginal();
    if (error || !article) return NextResponse.json({ error: "Article not found" }, { status: 404 });
    let source = null;
    let translationStatus = 'available';
    try {
      source = await translationPreflight(sb, userId, id);
      // Original and artifacts share the final locked source snapshot.
      article = source.original;
      if (!article || article.id !== id || article.user_id !== userId || article.content !== source.body) throw new Error('Invalid source snapshot');
    } catch (err) {
      source = null;
      translationStatus = err.status === 409 ? 'stale' : 'unavailable';
      if (!err.status || (err.status >= 500 && err.message !== 'TRANSLATION_SCHEMA_UNAVAILABLE'))
        console.error('[knowledge-content] translation', err.rpcCode || 'UNKNOWN');
      if (err.status === 404) return NextResponse.json({ error: "Article not found" }, { status: 404 });
      // Additive schema rollout must never prevent reading the original. Read
      // again after a conflict so the response cannot pair an old body with a new pin.
      ({ data: article, error } = await readOriginal());
      if (error || !article) return NextResponse.json({ error: "Article not found" }, { status: 404 });
    }

    return NextResponse.json({
      translation_status: translationStatus,
      translations: source?.artifacts || [],
      source_revision: source ? { item_id: source.item_id, revision_id: source.revision_id,
        body_hash: source.body_hash, capture_epoch: source.capture_epoch, target_language: source.target_language, recipe_version: source.recipe_version } : null,
      id: article.id,
      user_id: userId,
      title: article.title,
      summary: article.summary || null,
      digest: article.digest || null,
      content: article.content || null,
      source: article.url || null,
      tags: article.tags || [],
      channel: article.channel || null,
      source_type: article.source_type || null,
      saved: article.created_at,
      read_at: article.read_at,
      obsidian_path: article.obsidian_path,
    });
  } catch (err) {
    console.error("[knowledge-content]", "READ_FAILED");
    return NextResponse.json({ error: "Content unavailable" }, { status: 500 });
  }
}
