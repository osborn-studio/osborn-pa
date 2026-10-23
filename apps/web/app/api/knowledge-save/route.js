// app/api/knowledge-save/route.js — Knowledge Pipeline main endpoint
// POST /api/knowledge-save
// Input: { type: "url"|"text", content: string, channel: "telegram"|"wechat" }
// Auth (legacy entry, second-user design §3.3 / P0-c):
//   - a personal `api_token` of kind `clipper` → the token's user (canonical-only unless owner);
//   - the registered `service_principal:owner_integration` → the owner;
//   - the legacy INTEGRATION_TOKEN / INBOX_TOKEN bearers → the owner (retired by rotation);
//   - the signed-in browser session from a same-origin page (/clip) → that user.
// The capture-v2 protocol (X-PA-Capture-Protocol) is dispatched to capture-entry.js first.

import { NextResponse } from "next/server";
import { createKnowledgeSavePayload } from "@osborn-pa/sdk";
import { createKnowledgeService } from "../lib/runtime/composition.js";
import { resolveUserId, resolveUserOrReject, buildScope, getOwnerUserId, PRINCIPAL_CONFLICT } from "../lib/auth/resolve-user.js";
import {
  imaConnectorBearer,
  imaConnectorScopeError,
  integrationBearerAuth,
} from "../lib/auth/integration-auth.js";

import { createCaptureEntryHandler, captureError } from "../lib/knowledge/capture-entry.js";
import { afterImaImport, importImaArticle } from "../lib/knowledge/ima-import.js";
import { isTokenShape, resolveApiToken } from "../lib/auth/api-token.js";
import { featureGranted } from "../lib/auth/feature-flag.js";
import { autoAnalyzeSaved, captureAutoAnalysisEnabled } from "../lib/brain-cloud/auto-analysis.js";
import { legacyCanonicalIngestEnabled } from "../lib/knowledge/legacy-capture-adapter.js";
import { isNonOwnerUser } from "../lib/auth/owner-integration.js";
import { observePrincipal } from "../lib/auth/principal-observation.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { attachReceipt, resolveReceiptOrigin } from "../lib/knowledge/save-receipt.js";

const captureEntry = createCaptureEntryHandler();

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-PA-Capture-Protocol, X-PA-Expected-Principal",
  "Access-Control-Expose-Headers": "X-PA-Principal",
  "Access-Control-Max-Age": "86400",
};

function withCors(response) {
  for (const [k, v] of Object.entries(CORS_HEADERS)) response.headers.set(k, v);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function auth(request) {
  return integrationBearerAuth(request);
}

// The native principals the legacy entry admits (resolve-user.js deps.principals). Personal
// `bot` tokens and the other service principals keep using the capture-v2 entry.
export const LEGACY_ENTRY_PRINCIPALS = Object.freeze({
  api_token: Object.freeze(["clipper"]), service_principal: Object.freeze(["owner_integration"]),
});

function hasBearer(request) {
  return /^Bearer\s+\S/i.test(request.headers.get("authorization") || "");
}

function sameOrigin(request) {
  try { return request.headers.get("Origin") === new URL(request.url).origin; } catch { return false; }
}

/**
 * Who is calling the legacy entry: `{ caller }`, `{ caller: null }` when nobody acceptable is (401),
 * or `{ conflict: true }` when a session and a bearer name different users (409, I9). A bearer request
 * resolves through the credential tables (personal clipper token, owner_integration principal) and
 * then the legacy env bearers; a request without a bearer is a browser page (/clip) and must carry a
 * same-origin Origin header with a signed-in session — cookies alone never authorize a write. There is
 * no owner fallback (P0-b2).
 */
async function resolveLegacyCaller(request) {
  if (!hasBearer(request)) {
    // Browser page: session only (no legacy env credential, no cron secret), and same-origin.
    const session = await resolveUserId(request, { checkSession: true, inboxToken: null, integrationToken: null, cronSecret: null });
    if (session.error?.code === PRINCIPAL_CONFLICT) return { conflict: true };
    return { caller: session.source === "session" && sameOrigin(request) ? session : null };
  }
  // The session is always checked beside a bearer (I9): an old bookmarklet on the app's own origin
  // sends both, and they must name the same user.
  const resolved = await resolveUserOrReject(request, { principals: LEGACY_ENTRY_PRINCIPALS, checkSession: true });
  if (resolved.error?.code === PRINCIPAL_CONFLICT) return { conflict: true };
  if (resolved.error) return { caller: null };
  if (resolved.source === "api_token" || resolved.source === "service_principal") return { caller: resolved };
  // Session first (resolver step 1) with an accepted legacy bearer on the same request: unchanged.
  if (resolved.source === "session") return { caller: auth(request) || sameOrigin(request) ? resolved : null };
  return { caller: auth(request) ? resolved : null };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request) {
  return withCors(await captureEntry(request));
}

function bearerValue(request) {
  const m = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

const refuse = (error, code, status) => withCors(NextResponse.json({ error, code }, { status }));

/**
 * Second-user phase 2 §3.1: a personal `ima_connector` token is dispatched FIRST, before any protocol
 * or session logic. Its kind (not the session merge in resolveUserId) decides the handler, so a
 * same-user cookie never downgrades it, and it never enters capture-v2 or the legacy save path.
 * Returns a Response, or null when the bearer is not a live ima_connector token.
 */
async function personalImaConnector(request) {
  const tok = bearerValue(request);
  if (!isTokenShape(tok)) return null;
  let db;
  try { db = getServiceSupabase(); } catch { return null; }
  const token = await resolveApiToken(db, tok);
  if (!token.ok || token.kind !== "ima_connector") return null;
  const userId = token.userId;

  const session = await resolveUserId(request, { checkSession: true, principals: null, inboxToken: null, integrationToken: null, cronSecret: null });
  if (session.error?.code === PRINCIPAL_CONFLICT
      || (session.userId && session.userId.toLowerCase() !== userId.toLowerCase())) {
    return withCors(NextResponse.json({ error: "Principal conflict", code: PRINCIPAL_CONFLICT }, { status: 409 }));
  }
  if (request.headers.has("X-PA-Capture-Protocol")) {
    return refuse("ima_connector tokens use the legacy IMA import only", "IMA_LEGACY_ONLY", 400);
  }
  let body;
  try { body = await request.json(); } catch { return withCors(NextResponse.json({ error: "Invalid JSON" }, { status: 400 })); }
  const externalId = body?.external?.id;
  if (!body || typeof body !== "object" || body.channel !== "ima" || typeof externalId !== "string" || !externalId.trim()) {
    return refuse("IMA payload required", "IMA_PAYLOAD_REQUIRED", 400);
  }
  if (!(await featureGranted("knowledge_capture", userId))) return refuse("Forbidden", "FORBIDDEN", 403);
  const scopeError = imaConnectorScopeError(body);
  if (scopeError) return refuse(scopeError, "IMA_CONNECTOR_SCOPE", 403);

  let payload;
  try { payload = createKnowledgeSavePayload(body); } catch (err) {
    return withCors(NextResponse.json({ error: err.message }, { status: 400 }));
  }
  try {
    const { result, error, code, statusCode = 500 } = await importImaArticle(payload, { db, userId });
    if (error) return withCors(NextResponse.json({ error, ...(code ? { code } : {}) }, { status: statusCode }));
    await afterImaImport(result, { db, userId });
    return withCors(NextResponse.json(attachReceipt(result, { origin: resolveReceiptOrigin() })));
  } catch (err) {
    console.error("[knowledge-save]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}

export async function POST(request) {
  const personalIma = await personalImaConnector(request);
  if (personalIma) return personalIma;
  // Dispatch before legacy auth/SDK normalization. Never downgrade a protocol.
  if (request.headers.has("X-PA-Capture-Protocol")) {
    return withCors(await captureEntry(request));
  }
  // Auth: the IMA connector's scoped token, or one of the legacy-entry principals above.
  const imaConnector = imaConnectorBearer(request);
  // The scoped IMA credential never enters the resolver, so its retirement statistics are emitted here.
  if (imaConnector) observePrincipal(request, "legacy_ima");
  let caller = null;
  if (!imaConnector) {
    const legacy = await resolveLegacyCaller(request);
    if (legacy.conflict) {
      return withCors(NextResponse.json({ error: "Principal conflict", code: PRINCIPAL_CONFLICT }, { status: 409 }));
    }
    caller = legacy.caller;
    if (!caller) return withCors(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
  }

  // Parse body
  let body;
  try {
    body = await request.json();
  } catch {
    return withCors(NextResponse.json({ error: "Invalid JSON" }, { status: 400 }));
  }

  if (body && typeof body === "object" && Object.hasOwn(body, "capture")) {
    return withCors(captureError("CAPTURE_PROTOCOL_REQUIRED", 400));
  }

  if (imaConnector) {
    const scopeError = imaConnectorScopeError(body);
    if (scopeError) {
      return withCors(NextResponse.json({ error: scopeError, code: "IMA_CONNECTOR_SCOPE" }, { status: 403 }));
    }
  }

  // IMA imports accept only the ima_connector kind (the env connector token is handled above).
  if (caller?.source === "api_token" && body?.channel === "ima") {
    return refuse("IMA import needs an ima_connector token", "IMA_TOKEN_REQUIRED", 400);
  }

  let payload;
  try {
    payload = createKnowledgeSavePayload(body);
  } catch (err) {
    return withCors(NextResponse.json({ error: err.message }, { status: 400 }));
  }

  // Phase 3 scoping：解析请求身份 → 写入 stamp user_id，读按该用户过滤（buildScope）。
  // The scoped connector token always acts as the owner and fails closed without one. Every other
  // caller was resolved above; a non-owner user is forced onto the canonical path by the service.
  const { userId } = imaConnector ? { userId: getOwnerUserId() } : caller;
  if (imaConnector && !userId) {
    return withCors(NextResponse.json({ error: "Owner not configured", code: "OWNER_UNCONFIGURED" }, { status: 503 }));
  }

  try {
    // The connector's articles take the canonical IMA import (legacy row + canonical identity and
    // revision in one transaction); the legacy save path would leave them unusable by Brain.
    const db = imaConnector ? getServiceSupabase() : null;
    const { result, error, code, statusCode = 500 } = imaConnector
      ? await importImaArticle(payload, { db, userId })
      : await createKnowledgeService(buildScope({ userId })).save(payload, { userId, signal: request.signal });
    if (error) {
      return withCors(NextResponse.json({ error, ...(code ? { code } : {}) }, { status: statusCode }));
    }
    // Standing owner authorization: a newly imported IMA article is analyzed without a Reader
    // click. The import has committed; the enqueue outcome is additive and never changes it.
    if (imaConnector) await afterImaImport(result, { db, userId });
    // The owner's deliberate captures (Telegram, bookmarklet, clippers): same standing analysis for a
    // new save, never for a duplicate. The save has committed; the outcome is additive. Captures taking
    // the canonical ingest (knowledge_capture_legacy) only get their verified body from background
    // extraction later, so they are reported as skipped (BODY_PENDING) and left to the Reader authorization.
    const capturedId = result?.canonical?.id;
    if (!imaConnector && result?.ok && (result.status === "saved" || result.status === "queued") && capturedId
        && (await captureAutoAnalysisEnabled(userId, payload.channel))) {
      const bodyPending = isNonOwnerUser(userId) || legacyCanonicalIngestEnabled(userId);
      result.analysis = bodyPending
        ? { state: "skipped", code: "BODY_PENDING" }
        : await autoAnalyzeSaved({ db: getServiceSupabase(), userId, savedId: capturedId });
    }
    return withCors(NextResponse.json(attachReceipt(result, { origin: resolveReceiptOrigin() })));
  } catch (err) {
    console.error("[knowledge-save]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}
