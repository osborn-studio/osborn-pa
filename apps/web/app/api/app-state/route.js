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
import { validateOperationResult } from "../lib/app-state-operation-receipts.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";

// Only these keys may be read/written — prevents the endpoint from becoming
// an arbitrary per-user blob store.
const ALLOWED_KEYS = new Set(["project-priority-v2", "milestones"]);
const PRINCIPAL_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXPECTED_PRINCIPAL = "X-PA-Expected-Principal";
const PROTOCOL = "X-PA-State-Protocol";
const OPERATION = "X-PA-Operation-ID";
const CAS_COLUMNS = "key, value, updated_at, state_revision";
const CAS_ALLOW_HEADERS = `Content-Type, Authorization, ${EXPECTED_PRINCIPAL}, ${PROTOCOL}, If-Match, If-None-Match`;

const OPERATION_ALLOW_HEADERS = `${CAS_ALLOW_HEADERS}, ${OPERATION}`;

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
  const names = requested.split(",").map(h => h.trim().toLowerCase());
  if (names.includes(OPERATION.toLowerCase())) {
    headers["Access-Control-Allow-Headers"] = OPERATION_ALLOW_HEADERS;
  } else if (names.some(h => [PROTOCOL.toLowerCase(), "if-match", "if-none-match"].includes(h))) {
    headers["Access-Control-Allow-Headers"] = CAS_ALLOW_HEADERS;
  } else if (!names.includes(EXPECTED_PRINCIPAL.toLowerCase())) {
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

function success(data, userId, status = 200) {
  const res = withCors(NextResponse.json(data, { status }));
  res.headers.set("X-PA-Principal", userId);
  return res;
}

function failure(error, status) {
  return withCors(NextResponse.json({ error }, { status }));
}

// Run only after auth and the existing principal validation. Never downgrade
// a caller that sent any protocol or condition header to an unconditional write.
function protocolError(request) {
  const protocol = request.headers.get(PROTOCOL);
  if (protocol !== null && !["cas-v1", "cas-v2"].includes(protocol)) return failure("invalid_protocol", 400);
  if (request.headers.get(OPERATION) !== null && protocol !== "cas-v2") return failure("operation_protocol_required", 400);
  if (protocol === null) {
    return request.headers.get("If-Match") !== null || request.headers.get("If-None-Match") !== null
      ? failure("protocol_required", 400) : null;
  }
  if (process.env.APP_STATE_CAS_PROTOCOL !== "on") return failure("protocol_unavailable", 503);
  if (protocol === "cas-v2" && process.env.APP_STATE_OPERATION_RECEIPTS !== "on") return failure("protocol_unavailable", 503);
  if (request.headers.get(EXPECTED_PRINCIPAL) === null) return failure("principal_required", 400);
  return null;
}

function validRevision(revision) {
  return typeof revision === "string" && revision.length === 36 && PRINCIPAL_SHAPE.test(revision);
}

function writeCondition(request) {
  const match = request.headers.get("If-Match");
  const none = request.headers.get("If-None-Match");
  if (match === null && none === null) return { error: failure("precondition_required", 428) };
  if (match === null && none === "*") return { create: true };
  if (none === null && match?.length === 38 && match.startsWith('"') && match.endsWith('"') && validRevision(match.slice(1, -1))) {
    return { revision: match.slice(1, -1) };
  }
  return { error: failure("invalid_precondition", 400) };
}

function casSuccess(data, key, userId, protocol = "cas-v1", receipt = null) {
  // Missing rows alone are absence; a malformed existing revision fails closed.
  if (data !== null && !validRevision(data.state_revision)) throw new Error("Invalid state revision");
  const dto = data === null
    ? { key, value: null, updated_at: null, state_revision: null }
    : { key: data.key, value: data.value, updated_at: data.updated_at, state_revision: data.state_revision };
  const res = success(receipt ? { ...dto, ...receipt } : dto, userId);
  res.headers.set(PROTOCOL, protocol);
  res.headers.set("Access-Control-Allow-Headers", CAS_ALLOW_HEADERS);
  res.headers.set("Access-Control-Expose-Headers", `X-PA-Principal, ETag, ${PROTOCOL}`);
  if (receipt) {
    res.headers.set(OPERATION, receipt.operation_id);
    res.headers.set("Access-Control-Allow-Headers", OPERATION_ALLOW_HEADERS);
    res.headers.set("Access-Control-Expose-Headers", `X-PA-Principal, ETag, ${PROTOCOL}, ${OPERATION}`);
  }
  if (data !== null) res.headers.set("ETag", `"${data.state_revision}"`);
  return res;
}

export async function GET(request) {
  const userId = await authorizedUserId(request);
  if (!userId) return withCors(NextResponse.json({ error: "unauthorized" }, { status: 401 }));
  const bindingError = principalError(request, userId);
  if (bindingError) return bindingError;
  const extensionError = protocolError(request);
  if (extensionError) return extensionError;
  const protocol = request.headers.get(PROTOCOL);
  const cas = protocol !== null;
  const key = getKey(request);
  if (!key) return withCors(NextResponse.json({ error: "invalid_key" }, { status: 400 }));
  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("app_state")
      .select(cas ? CAS_COLUMNS : "key, value, updated_at")
      .eq("user_id", userId)
      .eq("key", key)
      .maybeSingle();
    if (error) throw error;
    if (cas) return casSuccess(data, key, userId, protocol);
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
  const extensionError = protocolError(request);
  if (extensionError) return extensionError;
  const protocol = request.headers.get(PROTOCOL);
  const cas = protocol !== null;
  const key = getKey(request);
  if (!key) return withCors(NextResponse.json({ error: "invalid_key" }, { status: 400 }));
  const operationId = request.headers.get(OPERATION);
  if (protocol === "cas-v2") {
    if (operationId === null) return failure("operation_id_required", 400);
    if (!validRevision(operationId)) return failure("invalid_operation_id", 400);
  }
  const condition = cas ? writeCondition(request) : null;
  if (condition?.error) return condition.error;
  let body;
  try { body = await request.json(); } catch {
    return withCors(NextResponse.json({ error: "invalid_json" }, { status: 400 }));
  }
  if (body === null || typeof body !== "object" || Array.isArray(body) || !Object.prototype.hasOwnProperty.call(body, "value")) {
    return withCors(NextResponse.json({ error: "validation_error", message: "value is required" }, { status: 400 }));
  }
  try {
    const sb = getSupabase();
    if (protocol === "cas-v2") {
      const { data, error } = await sb.rpc("app_state_apply_operation", {
        p_user_id: userId, p_key: key, p_operation_id: operationId,
        p_expected_revision: condition.create ? null : condition.revision,
        p_create_only: Boolean(condition.create), p_value: body.value,
      });
      if (error) throw error;
      const result = validateOperationResult(data, key, condition.revision);
      if (result.outcome === "operation_conflict") return failure("operation_changed", 409);
      if (result.outcome === "state_conflict") {
        return withCors(NextResponse.json({ error: "state_conflict", operation_id: operationId, replayed: result.replayed }, { status: 412 }));
      }
      return casSuccess(result.state, key, userId, protocol, { operation_id: operationId, replayed: result.replayed });
    }
    if (cas) {
      const change = { value: body.value, updated_at: new Date().toISOString() };
      const table = sb.from("app_state");
      const query = condition.create
        ? table.insert({ user_id: userId, key, ...change })
        : table.update(change).eq("user_id", userId).eq("key", key).eq("state_revision", condition.revision);
      const { data, error } = await query.select(CAS_COLUMNS).maybeSingle();
      if (condition.create && error?.code === "23505") return failure("state_conflict", 412);
      if (error) throw error;
      if (!condition.create && data === null) return failure("state_conflict", 412);
      if (data === null) throw new Error("Missing inserted state");
      return casSuccess(data, key, userId);
    }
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
  } catch (error) {
    // The database enforces this at the actual write, including old servers.
    // No policy preflight: a no-match CAS update can still return 412 above.
    if (error?.code === "PAF01") {
      return success({ error: "upgrade_required", required_protocol: "cas-v2" }, userId, 409);
    }
    diagnose("put");
    return withCors(NextResponse.json({ error: "internal_error" }, { status: 500 }));
  }
}

export const dynamic = "force-dynamic";
