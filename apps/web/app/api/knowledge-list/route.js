// app/api/knowledge-list/route.js — List saved articles with filtering/pagination
// GET /api/knowledge-list?page=1&limit=20&folder=05-knowledge&tag=AI&q=search&status=unread
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { getSupabase, applyReadScope } from "../lib/knowledge/supabase.js";
import { privilegedAuth } from "../lib/auth/integration-auth.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";

async function auth(request) {
  return privilegedAuth(request);
}

// Pre-0012 fail-soft: the knowledge-action-loop migration adds the lifecycle
// columns. Until it is applied in an environment, this route must still list
// articles. Probe once (cached) whether the columns exist so the candidate
// can deploy before the production migration without breaking the reader.
let _hasLifecycleColumns = null;
async function hasLifecycleColumns(sb) {
  if (_hasLifecycleColumns !== null) return _hasLifecycleColumns;
  const { error } = await sb.from("saved_urls").select("corpus_state").limit(1);
  _hasLifecycleColumns = !(error && /column .*corpus_state.* does not exist/i.test(error.message || ""));
  return _hasLifecycleColumns;
}
const LIFECYCLE_DEFAULTS = { corpus_state: "pending", action_state: "pending", review_after: null };

export async function GET(request) {
  if (!(await auth(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });

  try {
    const url = new URL(request.url);
    const page = Math.max(1, parseInt(url.searchParams.get("page") || "1"));
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get("limit") || "20")));
    const folder = url.searchParams.get("folder");
    const tag = url.searchParams.get("tag");
    const q = url.searchParams.get("q");
    const status = url.searchParams.get("status"); // "read" or "unread"
    const corpusState = url.searchParams.get("corpus_state");
    const actionState = url.searchParams.get("action_state");

    const sb = getSupabase();
    const lifecycleReady = await hasLifecycleColumns(sb);
    const baseCols = "id, url, title, summary, tags, obsidian_path, channel, source_type, author, source_name, created_at, read_at, starred_at";
    let query = sb
      .from("saved_urls")
      .select(lifecycleReady ? `${baseCols}, corpus_state, action_state, review_after` : baseCols, { count: "exact" });

    // Archive filter: show archived only when explicitly requested
    if (status === "archived") {
      query = query.not("archived_at", "is", null);
    } else {
      query = query.is("archived_at", null);
    }

    // Filters
    if (folder) {
      query = query.like("obsidian_path", `${folder}/%`);
    }
    if (tag) {
      query = query.contains("tags", [tag]);
    }
    if (q) {
      query = query.ilike("title", `%${q}%`);
    }
    if (lifecycleReady && corpusState) query = query.eq("corpus_state", corpusState);
    if (lifecycleReady && actionState) query = query.eq("action_state", actionState);
    if (status === "unread") {
      query = query.is("read_at", null);
    } else if (status === "read") {
      query = query.not("read_at", "is", null);
    } else if (status === "starred") {
      query = query.not("starred_at", "is", null);
    }

    // Pagination
    const from = (page - 1) * limit;
    query = query
      .order("created_at", { ascending: false })
      .range(from, from + limit - 1);

    query = applyReadScope(query, scope);

    const { data, count, error } = await query;
    if (error) throw error;

    // Backfill lifecycle defaults so clients see a stable shape pre-0012.
    const articles = lifecycleReady
      ? (data || [])
      : (data || []).map((row) => ({ ...row, ...LIFECYCLE_DEFAULTS }));

    const pendingReviewCount = lifecycleReady
      ? (await sb
          .from("saved_urls")
          .select("*", { count: "exact", head: true })
          .eq("action_state", "pending")
          .is("archived_at", null)).count
      : 0;

    // Extract unique folders and tags for filter UI
    const { data: allTags } = await applyReadScope(
      sb.from("saved_urls").select("tags"),
      scope
    );

    const tagSet = new Set();
    const folderSet = new Set();
    (allTags || []).forEach((row) => {
      (row.tags || []).forEach((t) => tagSet.add(t));
    });

    // Get folders from obsidian_path
    (data || []).forEach((row) => {
      if (row.obsidian_path) {
        const f = row.obsidian_path.split("/")[0];
        if (f) folderSet.add(f);
      }
    });

    // Get all folders (separate query for full list)
    const { data: allPaths } = await applyReadScope(
      sb.from("saved_urls").select("obsidian_path"),
      scope
    );
    (allPaths || []).forEach((row) => {
      if (row.obsidian_path) {
        const f = row.obsidian_path.split("/")[0];
        if (f) folderSet.add(f);
      }
    });

    return NextResponse.json({
      articles,
      total: count || 0,
      page,
      limit,
      pages: Math.ceil((count || 0) / limit),
      pending_review_count: pendingReviewCount || 0,
      filters: {
        tags: [...tagSet].sort(),
        folders: [...folderSet].sort(),
      },
    });
  } catch (err) {
    console.error("[knowledge-list]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
