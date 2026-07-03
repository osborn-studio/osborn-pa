// app/api/knowledge-content/route.js — Fetch full article content
// GET /api/knowledge-content?id=<uuid>
// Reads from Supabase saved_urls.content column (stored at save time)
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { getSupabase, applyReadScope } from "../lib/knowledge/supabase.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

export async function GET(request) {
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "id parameter required" }, { status: 400 });
  }
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRe.test(id)) {
    return NextResponse.json({ error: "id must be a valid UUID" }, { status: 400 });
  }

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });

  try {
    const sb = getSupabase();
    const { data: article, error } = await applyReadScope(
      sb.from("saved_urls").select("*").eq("id", id),
      scope
    ).single();

    if (error || !article) {
      return NextResponse.json({ error: "Article not found" }, { status: 404 });
    }

    return NextResponse.json({
      id: article.id,
      title: article.title,
      summary: article.summary || null,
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
    console.error("[knowledge-content]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
