// app/api/knowledge/workspaces/members/route.js — add/update a workspace member.
// POST { workspaceId, userId, role } - restricted to the workspace owner.
// Auth: owner session or private integration bearer.

import { NextResponse } from "next/server";
import { addMember, ROLES } from "../../../lib/knowledge/workspace-store.js";
import { privilegedAuth } from "../../../lib/auth/integration-auth.js";
import { resolveAuthorizedUser, buildScope } from "../../../lib/auth/resolve-user.js";

export async function POST(request) {
  if (!(await privilegedAuth(request))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const { workspaceId, userId: memberId, role } = body || {};
  if (!workspaceId || !memberId) return NextResponse.json({ error: "workspaceId and userId are required" }, { status: 400 });
  if (!ROLES.includes(role)) return NextResponse.json({ error: `role must be one of ${ROLES.join(", ")}` }, { status: 400 });

  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const scope = buildScope({ userId });
  try {
    const member = await addMember(workspaceId, memberId, role, scope);
    return NextResponse.json({ member }, { status: 201 });
  } catch (err) {
    console.error("[knowledge/workspaces/members]", { code: err?.code || "unavailable" });
    const status = err?.message === "Workspace access denied" ? 403 : 500;
    return NextResponse.json({ error: status === 403 ? "Forbidden" : "Workspace service unavailable" }, { status });
  }
}
