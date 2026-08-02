// app/api/knowledge/workspaces/route.js — OSBORN Knowledge API: workspaces.
// GET  /api/knowledge/workspaces         → list my workspaces (ensures personal exists)
// POST /api/knowledge/workspaces {name}  → create an org workspace
// Auth: owner session or private integration bearer, user-scoped.

import { NextResponse } from "next/server";
import { ensurePersonalWorkspace, createWorkspace, listWorkspaces } from "../../lib/knowledge/workspace-store.js";
import { privilegedAuth } from "../../lib/auth/integration-auth.js";
import { resolveAuthorizedUser, buildScope } from "../../lib/auth/resolve-user.js";

export async function GET(request) {
  if (!(await privilegedAuth(request))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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
  if (!(await privilegedAuth(request))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
  if (name.length > 120) return NextResponse.json({ error: "name is too long" }, { status: 400 });

  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const scope = buildScope({ userId });
  try {
    const workspace = await createWorkspace({ name, kind: "org" }, scope);
    return NextResponse.json({ workspace }, { status: 201 });
  } catch (err) {
    console.error("[knowledge/workspaces POST]", { code: err?.code || "unavailable" });
    return NextResponse.json({ error: "Workspace service unavailable" }, { status: 500 });
  }
}
