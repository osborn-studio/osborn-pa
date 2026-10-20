// app/api/knowledge/workspaces/route.js — OSBORN Knowledge API: workspaces.
// GET  /api/knowledge/workspaces         → list my workspaces (ensures personal exists)
// POST /api/knowledge/workspaces {name}  → create an org workspace
// Auth: authenticatedUser + the workspaces grant (second-user design §3.2), user-scoped. The second
// user is not granted workspaces in this project; the database boundary enforces the same grant.

import { NextResponse } from "next/server";
import { ensurePersonalWorkspace, createWorkspace, listWorkspaces } from "../../lib/knowledge/workspace-store.js";
import { authenticatedUser, authFailure } from "../../lib/auth/route-auth.js";
import { buildScope } from "../../lib/auth/resolve-user.js";

export async function GET(request) {
  const auth = await authenticatedUser(request, { feature: "workspaces" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;
  const scope = buildScope({ userId });
  try {
    await ensurePersonalWorkspace(scope); // provision on first use
    const workspaces = await listWorkspaces(scope);
    return NextResponse.json({ workspaces });
  } catch (err) {
    console.error("[knowledge/workspaces GET]", { code: err?.code || "unavailable" });
    return NextResponse.json({ error: "Workspace service unavailable" }, { status: 500 });
  }
}

export async function POST(request) {
  const auth = await authenticatedUser(request, { feature: "workspaces" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
  if (name.length > 120) return NextResponse.json({ error: "name is too long" }, { status: 400 });

  const scope = buildScope({ userId });
  try {
    const workspace = await createWorkspace({ name, kind: "org" }, scope);
    return NextResponse.json({ workspace }, { status: 201 });
  } catch (err) {
    console.error("[knowledge/workspaces POST]", { code: err?.code || "unavailable" });
    return NextResponse.json({ error: "Workspace service unavailable" }, { status: 500 });
  }
}
