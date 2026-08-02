// app/api/knowledge/workspaces/assign/route.js — share a content_item (and its
// grains) into a workspace. POST { contentItemId, workspaceId }.
// Auth: owner session or private integration bearer. The store also applies
// explicit owner filters because it uses a server-side service client.

import { NextResponse } from "next/server";
import { assignContentToWorkspace } from "../../../lib/knowledge/workspace-store.js";
import { privilegedAuth } from "../../../lib/auth/integration-auth.js";
import { resolveAuthorizedUser, buildScope } from "../../../lib/auth/resolve-user.js";

export async function POST(request) {
  if (!(await privilegedAuth(request))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const { contentItemId, workspaceId } = body || {};
  if (!contentItemId || !workspaceId) return NextResponse.json({ error: "contentItemId and workspaceId are required" }, { status: 400 });

  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const scope = buildScope({ userId });
  try {
    const result = await assignContentToWorkspace(contentItemId, workspaceId, scope);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[knowledge/workspaces/assign]", { code: err?.code || "unavailable" });
    const status = err?.message === "Workspace access denied" ? 403 : 500;
    return NextResponse.json({ error: status === 403 ? "Forbidden" : "Workspace service unavailable" }, { status });
  }
}
