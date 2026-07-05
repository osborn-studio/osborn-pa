// app/api/knowledge-list/route.js — List saved articles with filtering/pagination
// GET /api/knowledge-list?page=1&limit=20&folder=05-knowledge&tag=AI&q=search&status=unread
//     &workspace=<id>   — restrict to articles shared into that workspace (M4)
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { getSupabase, applyReadScope } from "../lib/knowledge/supabase.js";
import { workspaceSavedUrlIds } from "../lib/knowledge/workspace-store.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";

// A uuid that never matches a real row — used so an empty workspace filter
// yields an empty list instead of an unfiltered one.
const NO_MATCH = "00000000-0000-0000-0000-000000000000";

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
    const workspace = url.searchParams.get("workspace"); // restrict to a workspace's shared articles

    const sb = getSupabase();

    // Workspace filter (M4): restrict to articles shared into `workspace`.
    // Personal view sends no `workspace` param → full library (unchanged).
    // Guarded by membership; a non-member or empty workspace → empty list.
    let workspaceIds = null;
    if (workspace) {
      const { member, savedUrlIds } = await workspaceSavedUrlIds(workspace, scope);
      workspaceIds = member && savedUrlIds.length ? savedUrlIds : [NO_MATCH];
    }
    let query = sb
      .from("saved_urls")
      .select("id, url, title, summary, tags, obsidian_path, channel, source_type, author, source_name, created_at, read_at, starred_at", { count: "exact" });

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
    if (status === "unread") {
      query = query.is("read_at", null);
    } else if (status === "read") {
      query = query.not("read_at", "is", null);
    } else if (status === "starred") {
      query = query.not("starred_at", "is", null);
    }
    if (workspaceIds) {
      query = query.in("id", workspaceIds);
    }

    // Pagination
    const from = (page - 1) * limit;
    query = query
      .order("created_at", { ascending: false })
      .range(from, from + limit - 1);

    query = applyReadScope(query, scope);

    const { data, count, error } = await query;
    if (error) throw error;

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
      articles: data || [],
      total: count || 0,
      page,
      limit,
      pages: Math.ceil((count || 0) / limit),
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
