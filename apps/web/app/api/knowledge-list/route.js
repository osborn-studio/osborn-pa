// app/api/knowledge-list/route.js — List saved articles with filtering/pagination
// GET /api/knowledge-list?page=1&limit=20&folder=05-knowledge&tag=AI&q=search&status=unread
//     &workspace=<id> - restrict to articles shared into that workspace (M4)
// Auth: authenticatedUser + the knowledge_reader grant (second-user design §3.2; session, private
// integration bearer or service_principal:owner_integration). The workspace view additionally needs
// the workspaces grant; without it the view is empty. The semantic half of `q` search additionally
// needs semantic_search; without it the search is keyword-only.

import { createHash } from "node:crypto";
import { createReadCache } from "../lib/knowledge/read-cache.js";
import { bridgeEnabled, requireBridge } from "../lib/bridge/service.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { NextResponse } from "next/server";
import { getSupabase, applyReadScope } from "../lib/knowledge/supabase.js";
import { authenticatedUser, authFailure, userHasFeature } from "../lib/auth/route-auth.js";
import { workspaceSavedUrlIds } from "../lib/knowledge/workspace-store.js";
import { buildScope } from "../lib/auth/resolve-user.js";
import { attachMachineBadges } from "../lib/brain-cloud/list-badges.js";
import { featureEnabled } from "../lib/auth/feature-flag.js";
import { orderSearchPage, searchKnowledge, semanticHits } from "../lib/knowledge/text-search.js";

// A uuid that never matches a real row. An empty workspace must yield an
// empty list, never fall back to an unfiltered query.
const countCache = createReadCache();
const metadataCache = createReadCache();
const cacheKey = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const boundedRead = query => query.abortSignal(AbortSignal.timeout(8000));
const privateHeaders = { "Cache-Control": "private, no-store" };

const NO_MATCH = "00000000-0000-0000-0000-000000000000";

// Pre-0012 fail-soft: the knowledge-action-loop migration adds the lifecycle
// columns. Until it is applied in an environment, this route must still list
// articles. Probe once (cached) whether the columns exist so the candidate
// can deploy before the production migration without breaking the reader.
let _hasLifecycleColumns = null;
async function hasLifecycleColumns(sb) {
  if (_hasLifecycleColumns !== null) return _hasLifecycleColumns;
  const { error } = await boundedRead(sb.from("saved_urls").select("corpus_state").limit(1));
  if (error && !/column .*corpus_state.* does not exist/i.test(error.message || "")) throw error;
  _hasLifecycleColumns = !(error && /column .*corpus_state.* does not exist/i.test(error.message || ""));
  return _hasLifecycleColumns;
}
const LIFECYCLE_DEFAULTS = { corpus_state: "pending", action_state: "pending", review_after: null };

export async function GET(request) {
  const auth = await authenticatedUser(request, { feature: "knowledge_reader" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;
  const scope = buildScope({ userId });

  try {
    const url = new URL(request.url);
    const page = Math.max(1, (parseInt(url.searchParams.get("page") || "1", 10) || 1));
    const limit = Math.min(50, Math.max(1, (parseInt(url.searchParams.get("limit") || "20", 10) || 20)));
    const folder = url.searchParams.get("folder");
    const tag = url.searchParams.get("tag");
    const q = url.searchParams.get("q")?.trim() || null;
    const status = url.searchParams.get("status"); // "read" or "unread"
    const corpusState = url.searchParams.get("corpus_state");
    const actionState = url.searchParams.get("action_state");
    const workspace = url.searchParams.get("workspace");
    if (q && q.length > 200) return NextResponse.json({ error: "Query too long" }, { status: 400 });

    const sb = getSupabase();
    const lifecycleReady = await hasLifecycleColumns(sb);
    let bridgeReady = false;
    if (bridgeEnabled()) {
      try { await requireBridge(getServiceSupabase()); bridgeReady = true; }
      catch { /* Reading stays available; new reliable mutations remain blocked. */ }
    }
    const baseCols = "id, url, title, summary, tags, obsidian_path, channel, source_type, author, source_name, created_at, read_at, starred_at" + (bridgeReady ? ", bridge_revision" : "");

    // Workspace filter (M4): restrict to articles shared into `workspace`.
    // Membership authorizes shared rows even when they are owned by another
    // workspace member, so the ordinary per-user read filter is disabled only
    // for this explicitly authorized set.
    let workspaceIds = null;
    // Without the workspaces grant (§3.2) a user belongs to no workspace: the view is empty.
    if (workspace) {
      const { member, savedUrlIds } = (await userHasFeature(userId, "workspaces"))
        ? await workspaceSavedUrlIds(workspace, scope) : { member: false, savedUrlIds: [] };
      workspaceIds = member && savedUrlIds.length ? savedUrlIds : [NO_MATCH];
    }
    const readScope = workspaceIds ? { ...scope, scopeReads: false } : scope;
    // Ranked search (knowledge loop item 5): title > visible Brain analysis > body, for the owner's
    // own library. Workspace views (rows of other members) and an undeployed RPC keep the title match.
    let serviceDb = null;
    if (q && !workspaceIds) {
      try { serviceDb = getServiceSupabase(); } catch { serviceDb = null; } // anon-key-only setups keep the title match
    }
    const searchFilters = { status, folder, tag,
      corpus_state: lifecycleReady ? corpusState : null, action_state: lifecycleReady ? actionState : null };
    const machine = await featureEnabled("BRAIN_MACHINE_ENABLED", userId);
    const lexicalHits = serviceDb ? await searchKnowledge(serviceDb, userId, q, searchFilters, { machine }) : null;
    // Semantically related articles (knowledge loop item 7) follow the keyword hits; the list
    // filters below apply to both. Any embedding or retrieval failure keeps keyword-only results;
    // a spend refusal (today's embedding quota used up, design §3.5) is reported alongside them so
    // the Reader can say why the semantic half is missing instead of showing silently fewer results.
    // The semantic half is a paid embedding + vector retrieval: it additionally needs the
    // semantic_search grant (second-user design §3.2), exactly like /api/knowledge/search in hybrid
    // mode. Without it (or when the lookup fails: fail closed) the list keeps the keyword hits only.
    let searchHits = lexicalHits, semanticQuota = null;
    const semanticGranted = lexicalHits
      ? await userHasFeature(userId, "semantic_search").catch(() => false) === true : false;
    if (lexicalHits && semanticGranted) {
      let semantic;
      try { semantic = await semanticHits(serviceDb, userId, q, { filters: searchFilters, machine, exclude: new Set(lexicalHits.map((hit) => hit.saved_id)) }); }
      catch (error) { semantic = []; if (error?.spend) semanticQuota = { code: error.code, message: error.code === "SPEND_LIMIT" ? "今日额度已用完" : "额度不可用" }; }
      searchHits = [...lexicalHits, ...semantic];
    }
    const searchIds = searchHits ? (searchHits.length ? searchHits.map((hit) => hit.saved_id) : [NO_MATCH]) : null;
    function filteredQuery(selectOptions = {}) {
      let query = sb
        .from("saved_urls")
        .select(lifecycleReady ? `${baseCols}, corpus_state, action_state, review_after` : baseCols, selectOptions);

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
      if (searchIds) {
        query = query.in("id", searchIds);
      } else if (q) {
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
      if (workspaceIds) {
        query = query.in("id", workspaceIds);
      }

      return applyReadScope(query, readScope);
    }
    // Membership is revalidated on every request; changed shared IDs cannot
    // reuse a previous workspace cache entry. Include scope mode and principal.
    const scopeKey = cacheKey([userId, scope.scopeReads, workspace,
      workspaceIds ? [...workspaceIds].sort() : null, lifecycleReady]);
    const totalsKey = cacheKey([scopeKey, folder, tag, q, status, corpusState, actionState]);
    const totals = searchHits ? null : await countCache.get(totalsKey, async () => {
      const result = await boundedRead(filteredQuery({ count: "exact", head: true }));
      if (result.error || !Number.isFinite(result.count)) throw result.error || Error("COUNT_UNAVAILABLE");
      return { count: result.count, asOf: new Date().toISOString() };
    });
    // Article rows stay fresh; only auxiliary counts/facets have a 30s TTL.
    let query = filteredQuery();
    let data, searchTotal = null;
    if (searchHits) {
      // At most 200 ranked ids: filter them all, then page in rank order.
      const result = await boundedRead(query);
      if (result.error) throw result.error;
      const pageResult = orderSearchPage(result.data, searchHits, { page, limit });
      data = pageResult.articles;
      searchTotal = pageResult.total;
    } else {
      // Pagination
      const from = (page - 1) * limit;
      query = query
        .order("created_at", { ascending: false })
        .range(from, from + limit - 1);
      const result = await boundedRead(query);
      if (result.error) throw result.error;
      data = result.data;
    }

    // Backfill lifecycle defaults so clients see a stable shape pre-0012.
    const listed = lifecycleReady
      ? (data || [])
      : (data || []).map((row) => ({ ...row, ...LIFECYCLE_DEFAULTS }));
    // Score and reading-verdict badges from the latest live cloud analysis (best effort).
    const articles = await attachMachineBadges(listed, { getDb: () => getServiceSupabase(), userId });

    const metadata = await metadataCache.get(scopeKey, async () => {
      let pendingReviewCount = 0;
      if (lifecycleReady) {
        let pendingQuery = sb.from("saved_urls")
          .select("id", { count: "exact", head: true })
          .eq("action_state", "pending").is("archived_at", null);
        if (workspaceIds) pendingQuery = pendingQuery.in("id", workspaceIds);
        const result = await boundedRead(applyReadScope(pendingQuery, readScope));
        if (result.error || !Number.isFinite(result.count)) throw result.error || Error("COUNT_UNAVAILABLE");
        pendingReviewCount = result.count;
      }
      // One bounded scan instead of two independent scans per page. This is
      // deliberately a sample; never claim all facets were retrieved.
      let facetsQuery = sb.from("saved_urls").select("tags, obsidian_path")
        .order("id", { ascending: true }).range(0, 999);
      if (workspaceIds) facetsQuery = facetsQuery.in("id", workspaceIds);
      const result = await boundedRead(applyReadScope(facetsQuery, readScope));
      if (result.error) throw result.error;
      const tags = new Set(); const folders = new Set();
      for (const row of result.data || []) {
        for (const tag of row.tags || []) tags.add(tag);
        if (row.obsidian_path) folders.add(row.obsidian_path.split("/")[0]);
      }
      return { pendingReviewCount, tags: [...tags].sort(), folders: [...folders].sort(),
        asOf: new Date().toISOString() };
    });
    const pageTags = new Set(metadata.tags); const pageFolders = new Set(metadata.folders);
    for (const row of data || []) {
      for (const tag of row.tags || []) pageTags.add(tag);
      if (row.obsidian_path) pageFolders.add(row.obsidian_path.split("/")[0]);
    }
    const count = searchHits ? searchTotal : totals.count;
    return NextResponse.json({
      articles,
      bridge_status: bridgeReady ? "ready" : "unavailable",
      history_completeness: "unknown",
      total: count || 0,
      page,
      limit,
      pages: Math.ceil((count || 0) / limit),
      pending_review_count: metadata.pendingReviewCount,
      counts_as_of: searchHits ? new Date().toISOString() : totals.asOf,
      search: searchHits ? { ranked: true, matched: searchHits.length, ...(semanticQuota ? { semantic_quota: semanticQuota } : {}) } : (q ? { ranked: false } : null),
      metadata_as_of: metadata.asOf,
      metadata_ttl_seconds: 30,
      filters_complete: false,
      filters: {
        tags: [...pageTags].sort(),
        folders: [...pageFolders].sort(),
      },
    }, { headers: privateHeaders });
  } catch (err) {
    console.error("[knowledge-list]", { code: err?.code || "unavailable" });
    return NextResponse.json({ error: "Knowledge list unavailable" }, { status: 500 });
  }
}
