// app/api/knowledge-save/route.js — Knowledge Pipeline main endpoint
// POST /api/knowledge-save
// Input: { type: "url"|"text", content: string, channel: "telegram"|"wechat" }
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { createKnowledgeSavePayload } from "@osborn-pa/sdk";
import { createKnowledgeService } from "../lib/runtime/composition.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";
import { integrationBearerAuth } from "../lib/auth/integration-auth.js";

import { createCaptureEntryHandler, captureError } from "../lib/knowledge/capture-entry.js";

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
  // Auth
  if (!auth(request)) {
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

  let payload;
  try {
    payload = createKnowledgeSavePayload(body);
  } catch (err) {
    return withCors(NextResponse.json({ error: err.message }, { status: 400 }));
  }

  // Phase 3 scoping：解析请求身份 → 写入 stamp user_id；
  // MULTI_TENANT_READS 打开前读仍全局（buildScope.scopeReads=false）
  const { userId } = await resolveUserIdOrOwner(request);
  const service = createKnowledgeService(buildScope({ userId }));

  try {
    const { result, error, code, statusCode = 500 } = await service.save(payload, { userId });
    if (error) {
      return withCors(NextResponse.json({ error, ...(code ? { code } : {}) }, { status: statusCode }));
    }
    return withCors(NextResponse.json(result));
  } catch (err) {
    console.error("[knowledge-save]", err);
    return withCors(NextResponse.json({ error: err.message || "Internal error" }, { status: 500 }));
  }
}
