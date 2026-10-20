// app/api/knowledge/workspaces/members/route.js — add/update a workspace member.
// POST { workspaceId, userId, role } - restricted to the workspace owner.
// Auth: authenticatedUser + the workspaces grant (second-user design §3.2). The member being enrolled
// must hold the workspaces grant too: addMember writes through the service role, which bypasses the
// database fence (20261020110000_workspace_grant_fence), so the route enforces the same invariant.
// An ungranted member (or a failed lookup: fail closed) is 403 member_not_granted.

import { NextResponse } from "next/server";
import { addMember, ROLES } from "../../../lib/knowledge/workspace-store.js";
import { authenticatedUser, authFailure, userHasFeature } from "../../../lib/auth/route-auth.js";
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

  const memberGranted = await userHasFeature(memberId, "workspaces").catch(() => false) === true;
  if (!memberGranted) return NextResponse.json({ error: "member_not_granted" }, { status: 403 });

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
