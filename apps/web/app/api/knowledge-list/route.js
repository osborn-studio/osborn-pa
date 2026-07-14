// app/api/knowledge-list/route.js — List saved articles with filtering/pagination
// GET /api/knowledge-list?page=1&limit=20&folder=05-knowledge&tag=AI&q=search&status=unread
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { getSupabase } from "../lib/knowledge/supabase.js";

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
    let query = sb
      .from("saved_urls")
      .select("id, url, title, summary, tags, obsidian_path, channel, source_type, author, source_name, created_at, read_at, starred_at, corpus_state, action_state, review_after", { count: "exact" });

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
    if (corpusState) query = query.eq("corpus_state", corpusState);
    if (actionState) query = query.eq("action_state", actionState);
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

    const { data, count, error } = await query;
    if (error) throw error;

    const { count: pendingReviewCount } = await sb
      .from("saved_urls")
      .select("*", { count: "exact", head: true })
      .eq("action_state", "pending")
      .is("archived_at", null);

    // Extract unique folders and tags for filter UI
    const { data: allTags } = await sb
      .from("saved_urls")
      .select("tags");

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
    const { data: allPaths } = await sb
      .from("saved_urls")
      .select("obsidian_path");
    (allPaths || []).forEach((row) => {
      if (row.obsidian_path) {
        const f = row.obsidian_path.split("/")[0];
        if (f) folderSet.add(f);
      }
    });

    return NextResponse.json({
      articles: data || [],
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
