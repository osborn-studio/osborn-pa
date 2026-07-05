// app/api/knowledge/search/route.js — OSBORN Knowledge API: grain search.
// GET /api/knowledge/search?q=...&limit=...
// Auth: owner session or private integration bearer. Returns citation-ready grain hits with source
// provenance (stable canonical_id + grain id).

import { NextResponse } from "next/server";
import { searchGrains } from "../../lib/knowledge/search.js";
import { privilegedAuth } from "../../lib/auth/integration-auth.js";
import { resolveUserIdOrOwner, buildScope } from "../../lib/auth/resolve-user.js";

export async function GET(request) {
  if (!(await privilegedAuth(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") || searchParams.get("query") || "";
  const limitRaw = parseInt(searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 10;

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });

  try {
    const { query, hits } = await searchGrains(q, scope, { limit });
    return NextResponse.json({ query, count: hits.length, hits });
  } catch (err) {
    console.error("[knowledge/search]", { code: err?.code || "unavailable" });
    return NextResponse.json({ error: "Knowledge search unavailable" }, { status: 500 });
  }
}
