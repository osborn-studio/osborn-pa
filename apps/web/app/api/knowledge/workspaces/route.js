// app/api/knowledge/workspaces/route.js — OSBORN Knowledge API: workspaces.
// GET  /api/knowledge/workspaces         → list my workspaces (ensures personal exists)
// POST /api/knowledge/workspaces {name}  → create an org workspace
// Auth: Bearer INBOX_TOKEN, user-scoped.

import { NextResponse } from "next/server";
import { ensurePersonalWorkspace, createWorkspace, listWorkspaces } from "../../lib/knowledge/workspace-store.js";
import { resolveUserIdOrOwner, buildScope } from "../../lib/auth/resolve-user.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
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

export async function GET(request) {
  if (!auth(request)) return withCors(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });
  try {
    await ensurePersonalWorkspace(scope); // provision on first use
    const workspaces = await listWorkspaces(scope);
    return withCors(NextResponse.json({ workspaces }));
  } catch (err) {
    console.error("[knowledge/workspaces GET]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}

export async function POST(request) {
  if (!auth(request)) return withCors(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
  let body;
  try { body = await request.json(); } catch { return withCors(NextResponse.json({ error: "Invalid JSON" }, { status: 400 })); }
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return withCors(NextResponse.json({ error: "name is required" }, { status: 400 }));

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });
  try {
    const workspace = await createWorkspace({ name, kind: body.kind === "personal" ? "personal" : "org" }, scope);
    return withCors(NextResponse.json({ workspace }, { status: 201 }));
  } catch (err) {
    console.error("[knowledge/workspaces POST]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}
