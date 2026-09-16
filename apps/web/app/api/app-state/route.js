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
const PRINCIPAL_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXPECTED_PRINCIPAL = "X-PA-Expected-Principal";

// Preserve existing bearer CORS support without enabling cross-origin cookies.
const RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
  "Access-Control-Allow-Headers": `Content-Type, Authorization, ${EXPECTED_PRINCIPAL}`,
  "Access-Control-Expose-Headers": "X-PA-Principal",
  "Access-Control-Max-Age": "86400",
};
function withCors(res) {
  for (const [k, v] of Object.entries(RESPONSE_HEADERS)) res.headers.set(k, v);
  return res;
}

export async function OPTIONS(request) {
  const headers = { ...RESPONSE_HEADERS, Vary: "Access-Control-Request-Headers" };
  // Keep legacy preflights unchanged; advertise the extension when requested.
  const requested = request?.headers.get("Access-Control-Request-Headers") || "";
  if (!requested.split(",").some(h => h.trim().toLowerCase() === EXPECTED_PRINCIPAL.toLowerCase())) {
    headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
  }
  return new NextResponse(null, { status: 204, headers });
}

// Static allowlist only: never pass native errors or request/database data.
const DIAGNOSTICS = {
  auth: { stage: "auth", code: "auth_resolver_rejected" },
  get: { stage: "get", code: "database_error" },
  put: { stage: "put", code: "database_error" },
};
function diagnose(stage) {
  try { console.error("app-state", DIAGNOSTICS[stage]); } catch {
    // Diagnostics must not change the fixed error response.
  }
}

async function authorizedUserId(request) {
  try {
    const integrationToken = process.env.INTEGRATION_TOKEN;
    const isPublicToken = [process.env.INBOX_TOKEN, process.env.NEXT_PUBLIC_INBOX_TOKEN]
      .some((token) => token && token === integrationToken);
    // Blank configuration disables bearer auth. Preserve nonblank secrets exactly.
    // Explicit null avoids the resolver's environment default for undefined.
    const { userId } = await resolveAuthorizedUser(request, {
      integrationToken: !integrationToken?.trim() || isPublicToken ? null : integrationToken,
    });
    return userId || null;
  } catch {
    // Session lookup errors are swallowed inside the shared resolver; this
    // diagnostic covers only an unexpected rejection escaping that resolver.
    diagnose("auth");
    return null;
  }
}

function getKey(request) {
  const k = new URL(request.url).searchParams.get("key");
  return k && ALLOWED_KEYS.has(k) ? k : null;
}

// A consistency precondition, never a credential. Call only after authentication.
function principalError(request, userId) {
  const expected = request.headers.get(EXPECTED_PRINCIPAL);
  if (expected === null) return null;
  // The length check also rejects a final newline ($ may match before it).
  if (expected.length !== 36 || !PRINCIPAL_SHAPE.test(expected)) {
    return withCors(NextResponse.json({ error: "invalid_principal" }, { status: 400 }));
  }
  if (expected !== userId) {
    return withCors(NextResponse.json({ error: "principal_changed" }, { status: 409 }));
  }
  return null;
}

function success(data, userId) {
  const res = withCors(NextResponse.json(data));
  res.headers.set("X-PA-Principal", userId);
  return res;
}

export async function GET(request) {
  const userId = await authorizedUserId(request);
  if (!userId) return withCors(NextResponse.json({ error: "unauthorized" }, { status: 401 }));
  const bindingError = principalError(request, userId);
  if (bindingError) return bindingError;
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
    return success(data || { key, value: null, updated_at: null }, userId);
  } catch {
    diagnose("get");
    return withCors(NextResponse.json({ error: "internal_error" }, { status: 500 }));
  }
}

export async function PUT(request) {
  const userId = await authorizedUserId(request);
  if (!userId) return withCors(NextResponse.json({ error: "unauthorized" }, { status: 401 }));
  const bindingError = principalError(request, userId);
  if (bindingError) return bindingError;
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
    return success(data, userId);
  } catch {
    diagnose("put");
    return withCors(NextResponse.json({ error: "internal_error" }, { status: 500 }));
  }
}

export const dynamic = "force-dynamic";
