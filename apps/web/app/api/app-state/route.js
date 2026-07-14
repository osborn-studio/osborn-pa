// app/api/app-state/route.js — cloud-backed per-user key/value state.
//
// GET  /api/app-state?key=<k>   → { key, value, updated_at } | { value: null }
// PUT  /api/app-state?key=<k>   body { value } → upsert, returns stored row
//
// Auth: Bearer <INBOX_TOKEN> (same as the other data routes). The effective
// user is resolved via resolveUserIdOrOwner so token/cron callers map to the
// owner during the single-tenant transition. Reads/writes are scoped to that
// user_id.
//
// Backs the previously localStorage-only surfaces (要事矩阵 / milestones) so
// they sync across domains + devices. Design: 2026-06-20 cloud-backed matrix.

import { NextResponse } from "next/server";
import { auth, unauthorized } from "../lib/notion";
import { integrationBearerAuth } from "../lib/auth/integration-auth.js";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { resolveUserIdOrOwner } from "../lib/auth/resolve-user.js";

// Only these keys may be read/written — prevents the endpoint from becoming
// an arbitrary per-user blob store.
const ALLOWED_KEYS = new Set(["project-priority-v2", "milestones"]);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};
function withCors(res) {
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  return res;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

function getKey(request) {
  const k = new URL(request.url).searchParams.get("key");
  return k && ALLOWED_KEYS.has(k) ? k : null;
}

export async function GET(request) {
  if (!integrationBearerAuth(request)) return withCors(unauthorized());
  const key = getKey(request);
  if (!key) return withCors(NextResponse.json({ error: "invalid_key" }, { status: 400 }));
  try {
    const { userId } = await resolveUserIdOrOwner(request);
    const sb = getSupabase();
    const { data, error } = await sb
      .from("app_state")
      .select("key, value, updated_at")
      .eq("user_id", userId)
      .eq("key", key)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return withCors(NextResponse.json(data || { key, value: null, updated_at: null }));
  } catch (err) {
    return withCors(NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 }));
  }
}

export async function PUT(request) {
  if (!integrationBearerAuth(request)) return withCors(unauthorized());
  const key = getKey(request);
  if (!key) return withCors(NextResponse.json({ error: "invalid_key" }, { status: 400 }));
  let body;
  try { body = await request.json(); } catch {
    return withCors(NextResponse.json({ error: "invalid_json" }, { status: 400 }));
  }
  if (!("value" in (body || {}))) {
    return withCors(NextResponse.json({ error: "validation_error", message: "value is required" }, { status: 400 }));
  }
  try {
    const { userId } = await resolveUserIdOrOwner(request);
    const sb = getSupabase();
    const { data, error } = await sb
      .from("app_state")
      .upsert(
        { user_id: userId, key, value: body.value, updated_at: new Date().toISOString() },
        { onConflict: "user_id,key" },
      )
      .select("key, value, updated_at")
      .single();
    if (error) throw new Error(error.message);
    return withCors(NextResponse.json(data));
  } catch (err) {
    return withCors(NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 }));
  }
}

export const dynamic = "force-dynamic";
