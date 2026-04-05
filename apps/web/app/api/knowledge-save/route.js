// app/api/knowledge-save/route.js — Knowledge Pipeline main endpoint
// POST /api/knowledge-save
// Input: { type: "url"|"text", content: string, channel: "telegram"|"wechat" }
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { createKnowledgeSavePayload } from "@osborn-pa/sdk";
import { createKnowledgeService } from "../lib/runtime/composition.js";

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

export async function POST(request) {
  // Auth
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Parse body
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  let payload;
  try {
    payload = createKnowledgeSavePayload(body);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }

  const service = createKnowledgeService();

  try {
    const { result, error, statusCode = 500 } = await service.save(payload);
    if (error) {
      return NextResponse.json({ error }, { status: statusCode });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[knowledge-save]", err);
    return NextResponse.json({ error: err.message || "Internal error" }, { status: 500 });
  }
}
