// app/api/knowledge/workspaces/assign/route.js — share a content_item (and its
// grains) into a workspace. POST { contentItemId, workspaceId }.
// Auth: Bearer INBOX_TOKEN. RLS ensures the caller may only touch rows it owns
// or can write.

import { NextResponse } from "next/server";
import { assignContentToWorkspace } from "../../../lib/knowledge/workspace-store.js";
import { resolveUserIdOrOwner, buildScope } from "../../../lib/auth/resolve-user.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};
const withCors = (r) => { for (const [k, v] of Object.entries(CORS_HEADERS)) r.headers.set(k, v); return r; };
const auth = (request) => {
  const token = process.env.INBOX_TOKEN;
  return !!token && (request.headers.get("authorization") || "") === `Bearer ${token}`;
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(request) {
  if (!auth(request)) return withCors(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
  let body;
  try { body = await request.json(); } catch { return withCors(NextResponse.json({ error: "Invalid JSON" }, { status: 400 })); }
  const { contentItemId, workspaceId } = body || {};
  if (!contentItemId || !workspaceId) return withCors(NextResponse.json({ error: "contentItemId and workspaceId are required" }, { status: 400 }));

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });
  try {
    const result = await assignContentToWorkspace(contentItemId, workspaceId, scope);
    return withCors(NextResponse.json(result));
  } catch (err) {
    console.error("[knowledge/workspaces/assign]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}
