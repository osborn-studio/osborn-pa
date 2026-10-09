// app/api/knowledge-save/route.js — Knowledge Pipeline main endpoint
// POST /api/knowledge-save
// Input: { type: "url"|"text", content: string, channel: "telegram"|"wechat" }
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { createKnowledgeSavePayload } from "@osborn-pa/sdk";
import { createKnowledgeService } from "../lib/runtime/composition.js";
import { resolveUserIdOrOwner, buildScope, getOwnerUserId } from "../lib/auth/resolve-user.js";
import {
  imaConnectorBearer,
  imaConnectorScopeError,
  integrationBearerAuth,
} from "../lib/auth/integration-auth.js";

import { createCaptureEntryHandler, captureError } from "../lib/knowledge/capture-entry.js";
import { importImaArticle } from "../lib/knowledge/ima-import.js";
import { autoAnalysisEnabled, autoAnalyzeSaved } from "../lib/brain-cloud/auto-analysis.js";
import { observePrincipal } from "../lib/auth/principal-observation.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";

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

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request) {
  return withCors(await captureEntry(request));
}

export async function POST(request) {
  // Dispatch before legacy auth/SDK normalization. Never downgrade a protocol.
  if (request.headers.has("X-PA-Capture-Protocol")) {
    return withCors(await captureEntry(request));
  }
  // Auth: the IMA connector's scoped token, or the capture tokens.
  const imaConnector = imaConnectorBearer(request);
  // The scoped IMA credential never enters the resolver, so its retirement statistics are emitted here.
  if (imaConnector) observePrincipal(request, "legacy_ima");
  if (!imaConnector && !auth(request)) {
    return withCors(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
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

  let payload;
  try {
    payload = createKnowledgeSavePayload(body);
  } catch (err) {
    return withCors(NextResponse.json({ error: err.message }, { status: 400 }));
  }

  // Phase 3 scoping：解析请求身份 → 写入 stamp user_id；
  // MULTI_TENANT_READS 打开前读仍全局（buildScope.scopeReads=false）
  // The scoped connector token always acts as the owner and fails closed without one.
  const { userId } = imaConnector ? { userId: getOwnerUserId() } : await resolveUserIdOrOwner(request);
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
    if (imaConnector && result?.status === "queued" && (await autoAnalysisEnabled(userId))) {
      result.analysis = await autoAnalyzeSaved({ db, userId, savedId: result.id });
    }
    return withCors(NextResponse.json(result));
  } catch (err) {
    console.error("[knowledge-save]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}
