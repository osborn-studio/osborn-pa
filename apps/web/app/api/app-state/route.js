// app/api/app-state/route.js — cloud-backed per-user key/value state.
//
// GET  /api/app-state?key=<k>   → { key, value, updated_at } | { value: null }
// PUT  /api/app-state?key=<k>   body { value } → upsert, returns stored row
//
// Auth: verified Supabase session, or private INTEGRATION_TOKEN mapped to
// the configured owner. Sessions take precedence regardless of the read flag.
// Public capture/cron credentials and unresolved callers cannot access state.
// Reads and writes always use the authorized user_id; no owner fallback.
//
// Backs the previously localStorage-only surfaces (要事矩阵 / milestones) so
// they sync across domains + devices. Design: 2026-06-20 cloud-backed matrix.

import { NextResponse } from "next/server";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";

// Only these keys may be read/written — prevents the endpoint from becoming
// an arbitrary per-user blob store.
const ALLOWED_KEYS = new Set(["project-priority-v2", "milestones"]);

// Preserve existing bearer CORS support without enabling cross-origin cookies.
const RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};
function withCors(res) {
  for (const [k, v] of Object.entries(RESPONSE_HEADERS)) res.headers.set(k, v);
  return res;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: RESPONSE_HEADERS });
}

async function authorizedUserId(request) {
  try {
    const integrationToken = process.env.INTEGRATION_TOKEN;
    const isPublicToken = [process.env.INBOX_TOKEN, process.env.NEXT_PUBLIC_INBOX_TOKEN]
      .some((token) => token && token === integrationToken);
    // Disable only bearer fallback on collision; verified sessions still resolve.
    const { userId } = await resolveAuthorizedUser(request, {
      integrationToken: isPublicToken ? null : integrationToken,
    });
    return userId || null;
  } catch {
    return null;
  }
}

function getKey(request) {
  const k = new URL(request.url).searchParams.get("key");
  return k && ALLOWED_KEYS.has(k) ? k : null;
}

export async function GET(request) {
  const userId = await authorizedUserId(request);
  if (!userId) return withCors(NextResponse.json({ error: "unauthorized" }, { status: 401 }));
  const key = getKey(request);
  if (!key) return withCors(NextResponse.json({ error: "invalid_key" }, { status: 400 }));
  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("app_state")
      .select("key, value, updated_at")
      .eq("user_id", userId)
      .eq("key", key)
      .maybeSingle();
    if (error) throw error;
    return withCors(NextResponse.json(data || { key, value: null, updated_at: null }));
  } catch {
    return withCors(NextResponse.json({ error: "internal_error" }, { status: 500 }));
  }
}

export async function PUT(request) {
  const userId = await authorizedUserId(request);
  if (!userId) return withCors(NextResponse.json({ error: "unauthorized" }, { status: 401 }));
  const key = getKey(request);
  if (!key) return withCors(NextResponse.json({ error: "invalid_key" }, { status: 400 }));
  let body;
  try { body = await request.json(); } catch {
    return withCors(NextResponse.json({ error: "invalid_json" }, { status: 400 }));
  }
  if (body === null || typeof body !== "object" || Array.isArray(body) || !Object.prototype.hasOwnProperty.call(body, "value")) {
    return withCors(NextResponse.json({ error: "validation_error", message: "value is required" }, { status: 400 }));
  }
  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("app_state")
      .upsert(
        { user_id: userId, key, value: body.value, updated_at: new Date().toISOString() },
        { onConflict: "user_id,key" },
      )
      .select("key, value, updated_at")
      .single();
    if (error) throw error;
    return withCors(NextResponse.json(data));
  } catch {
    return withCors(NextResponse.json({ error: "internal_error" }, { status: 500 }));
  }
}

export const dynamic = "force-dynamic";
