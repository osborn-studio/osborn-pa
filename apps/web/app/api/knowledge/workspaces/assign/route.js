// app/api/knowledge/workspaces/assign/route.js - share a content_item (and its
// grains) into a workspace.
//   POST { workspaceId, contentItemId }              — direct (canonical layer)
//   POST { workspaceId, url?, title?, content? }     — from the UI: resolve or
//                                                       create the content_item
//                                                       first, then assign.
// Auth: owner session or private integration bearer. The store also applies
// explicit owner filters because it uses a server-side service client.

import { NextResponse } from "next/server";
import { assignContentToWorkspace } from "../../../lib/knowledge/workspace-store.js";
import { resolveOrCreateContentItem } from "../../../lib/knowledge/canonical-store.js";
import { privilegedAuth } from "../../../lib/auth/integration-auth.js";
import { resolveAuthorizedUser, buildScope } from "../../../lib/auth/resolve-user.js";

export async function POST(request) {
  if (!(await privilegedAuth(request))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const { contentItemId, workspaceId, url, title, content, savedUrlId } = body || {};
  if (!workspaceId) return NextResponse.json({ error: "workspaceId is required" }, { status: 400 });
  if (!contentItemId && !url && !title) {
    return NextResponse.json({ error: "provide contentItemId, or url/title to resolve one" }, { status: 400 });
  }
  if (String(url || "").length > 2_048 || String(title || "").length > 500 || String(content || "").length > 100_000 || String(savedUrlId || "").length > 64) {
    return NextResponse.json({ error: "Article metadata is too large" }, { status: 400 });
  }

  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const scope = buildScope({ userId });
  try {
    let ciId = contentItemId;
    if (!ciId) {
      const item = await resolveOrCreateContentItem({ title, url, content, savedUrlId }, scope);
      if (!item?.id) return NextResponse.json({ error: "could not resolve a content item for this article" }, { status: 422 });
      ciId = item.id;
    }
    const result = await assignContentToWorkspace(ciId, workspaceId, scope);
    return NextResponse.json({ ...result, contentItemId: ciId, workspaceId });
  } catch (err) {
    console.error("[knowledge/workspaces/assign]", { code: err?.code || "unavailable" });
    const status = err?.message === "Workspace access denied" ? 403 : 500;
    return NextResponse.json({ error: status === 403 ? "Forbidden" : "Workspace service unavailable" }, { status });
  }
}
