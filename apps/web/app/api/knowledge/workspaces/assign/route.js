// app/api/knowledge/workspaces/assign/route.js — share a content_item (and its
// grains) into a workspace.
//   POST { workspaceId, contentItemId }              — direct (canonical layer)
//   POST { workspaceId, url?, title?, content? }     — from the UI: resolve or
//                                                       create the content_item
//                                                       first, then assign.
// Auth: Bearer INBOX_TOKEN. RLS ensures the caller may only touch rows it owns
// or can write.

import { NextResponse } from "next/server";
import { assignContentToWorkspace } from "../../../lib/knowledge/workspace-store.js";
import { resolveOrCreateContentItem } from "../../../lib/knowledge/canonical-store.js";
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
  const { contentItemId, workspaceId, url, title, content, savedUrlId } = body || {};
  if (!workspaceId) return withCors(NextResponse.json({ error: "workspaceId is required" }, { status: 400 }));
  if (!contentItemId && !url && !title) {
    return withCors(NextResponse.json({ error: "provide contentItemId, or url/title to resolve one" }, { status: 400 }));
  }

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });
  try {
    let ciId = contentItemId;
    if (!ciId) {
      const item = await resolveOrCreateContentItem({ title, url, content, savedUrlId }, scope);
      if (!item?.id) return withCors(NextResponse.json({ error: "could not resolve a content item for this article" }, { status: 422 }));
      ciId = item.id;
    }
    const result = await assignContentToWorkspace(ciId, workspaceId, scope);
    return withCors(NextResponse.json({ ...result, contentItemId: ciId, workspaceId }));
  } catch (err) {
    console.error("[knowledge/workspaces/assign]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}
