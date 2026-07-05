// app/api/knowledge/workspaces/members/route.js — add/update a workspace member.
// POST { workspaceId, userId, role } — RLS restricts this to the workspace owner.
// Auth: Bearer INBOX_TOKEN.

import { NextResponse } from "next/server";
import { addMember, ROLES } from "../../../lib/knowledge/workspace-store.js";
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
  const { workspaceId, userId: memberId, role } = body || {};
  if (!workspaceId || !memberId) return withCors(NextResponse.json({ error: "workspaceId and userId are required" }, { status: 400 }));
  if (!ROLES.includes(role)) return withCors(NextResponse.json({ error: `role must be one of ${ROLES.join(", ")}` }, { status: 400 }));

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });
  try {
    const member = await addMember(workspaceId, memberId, role, scope);
    return withCors(NextResponse.json({ member }, { status: 201 }));
  } catch (err) {
    console.error("[knowledge/workspaces/members]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}
