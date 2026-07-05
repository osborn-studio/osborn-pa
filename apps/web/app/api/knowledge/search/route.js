// app/api/knowledge/search/route.js — OSBORN Knowledge API: grain search.
// GET /api/knowledge/search?q=...&limit=...
// Auth: Bearer INBOX_TOKEN. Returns citation-ready grain hits with source
// provenance (stable canonical_id + grain id).

import { NextResponse } from "next/server";
import { searchGrains } from "../../lib/knowledge/search.js";
import { resolveUserIdOrOwner, buildScope } from "../../lib/auth/resolve-user.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function withCors(response) {
  for (const [k, v] of Object.entries(CORS_HEADERS)) response.headers.set(k, v);
  return response;
}

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request) {
  if (!auth(request)) {
    return withCors(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
  }

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") || searchParams.get("query") || "";
  const limitRaw = parseInt(searchParams.get("limit") || "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 10;

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });

  try {
    const { query, hits } = await searchGrains(q, scope, { limit });
    return withCors(NextResponse.json({ query, count: hits.length, hits }));
  } catch (err) {
    console.error("[knowledge/search]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}
