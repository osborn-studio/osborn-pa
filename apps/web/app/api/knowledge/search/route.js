// app/api/knowledge/search/route.js — OSBORN Knowledge API: grain search.
// GET /api/knowledge/search?q=...&limit=...
// Auth: authenticatedUser + the knowledge_reader grant (second-user design §3.2; session, private
// integration bearer or service_principal:owner_integration). Vector retrieval additionally needs the
// semantic_search grant: mode=vector without it is 403, the default hybrid mode degrades to lexical.
// Returns citation-ready grain hits with source provenance (stable canonical_id + grain id), scoped
// to the resolved user.

import { NextResponse } from "next/server";
import { searchGrains, searchGrainsVector, searchGrainsHybrid } from "../../lib/knowledge/search.js";
import { authenticatedUser, authFailure, userHasFeature } from "../../lib/auth/route-auth.js";
import { buildScope } from "../../lib/auth/resolve-user.js";

export async function GET(request) {
  const auth = await authenticatedUser(request, { feature: "knowledge_reader" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") || searchParams.get("query") || "";
  if (q.length > 500) {
    return NextResponse.json({ error: "Query too long" }, { status: 400 });
  }
  const limitRaw = parseInt(searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 10;
  // hybrid (default) fuses lexical + vector, degrading to lexical when no
  // embedding key is configured. lexical / vector force one retriever.
  const requested = ["lexical", "vector", "hybrid"].includes(searchParams.get("mode")) ? searchParams.get("mode") : "hybrid";
  const semantic = requested === "lexical" ? false : await userHasFeature(userId, "semantic_search");
  if (requested === "vector" && !semantic) {
    return NextResponse.json({ error: "Forbidden", code: "FEATURE_NOT_GRANTED" }, { status: 403 });
  }
  const mode = semantic ? requested : "lexical";

  const scope = buildScope({ userId });

  try {
    const result =
      mode === "lexical"
        ? { ...(await searchGrains(q, scope, { limit })), mode: "lexical" }
        : mode === "vector"
          ? { ...(await searchGrainsVector(q, scope, { limit })), mode: "vector" }
          : await searchGrainsHybrid(q, scope, { limit });
    return NextResponse.json({ query: result.query, mode: result.mode, count: result.hits.length, hits: result.hits });
  } catch (err) {
    // Quota exhausted (or no limit row) is the user's state, not an outage (design §3.5).
    if (err?.spend) return NextResponse.json({ error: err.code === "SPEND_LIMIT" ? "今日额度已用完" : "额度不可用", code: err.code }, { status: err.status });
    console.error("[knowledge/search]", { code: err?.code || "unavailable" });
    return NextResponse.json({ error: "Knowledge search unavailable" }, { status: 500 });
  }
}
