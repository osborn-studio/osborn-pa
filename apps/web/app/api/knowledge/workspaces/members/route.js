// app/api/knowledge/workspaces/members/route.js — add/update a workspace member.
// POST { workspaceId, userId, role } - restricted to the workspace owner.
// Auth: authenticatedUser + the workspaces grant (second-user design §3.2).

import { NextResponse } from "next/server";
import { addMember, ROLES } from "../../../lib/knowledge/workspace-store.js";
import { authenticatedUser, authFailure } from "../../../lib/auth/route-auth.js";
import { buildScope } from "../../../lib/auth/resolve-user.js";

export async function POST(request) {
  const auth = await authenticatedUser(request, { feature: "workspaces" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const { workspaceId, userId: memberId, role } = body || {};
  if (!workspaceId || !memberId) return NextResponse.json({ error: "workspaceId and userId are required" }, { status: 400 });
  if (!ROLES.includes(role)) return NextResponse.json({ error: `role must be one of ${ROLES.join(", ")}` }, { status: 400 });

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
