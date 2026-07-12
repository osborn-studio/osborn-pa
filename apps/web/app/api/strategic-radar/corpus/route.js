// app/api/strategic-radar/corpus/route.js — baseline corpus documents
// (requirement §11 + Phase B §14).
//
//   POST — MACHINE route: Bearer STRATEGIC_RADAR_TOKEN ONLY (no shared-token
//          fallback — that value is public via NEXT_PUBLIC_INBOX_TOKEN;
//          security ruling 2026-07-11), resolved to OWNER_USER_ID. Persists a
//          content-addressed, idempotent, immutable corpus document (+links).
//   GET  — BROWSER route: SESSION-ONLY sessionAuth → 401 when no session
//          resolves. Default lists manifests (no content); ?corpus_id returns
//          a single document with content + links + superseded_by.

import { NextResponse } from "next/server";
import { machineAuth, sessionAuth } from "../../lib/strategic-radar/auth.js";
import { createRepository } from "../../lib/strategic-radar/repository.js";
import {
  saveCorpusDocument,
  getCorpusDocument,
  listCorpusManifests,
} from "../../lib/strategic-radar/corpus.js";
import { getSupabase } from "../../lib/knowledge/supabase.js";
import { recordAudit } from "../../lib/audit.js";

export async function POST(request) {
  const gate = machineAuth(request);
  if (!gate.ok) {
    return NextResponse.json(
      { error: "unauthorized", message: "需要 Bearer STRATEGIC_RADAR_TOKEN" },
      { status: 401 },
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const workspaceId = body?.workspace_id || "personal";
  try {
    const repo = createRepository(getSupabase());
    const result = await saveCorpusDocument(body, { userId: gate.userId, workspaceId }, repo);
    if (!result.duplicate) {
      await recordAudit({
        userId: gate.userId,
        event: "strategic_radar.corpus_imported",
        payload: { corpus_id: result.corpus_id, links_inserted: result.links_inserted },
      });
    }
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const status = err.statusCode || 500;
    return NextResponse.json(
      {
        error: status === 500 ? "internal_error" : "bad_request",
        message: err.message,
        details: err.details,
      },
      { status },
    );
  }
}

export async function GET(request) {
  const userId = await sessionAuth(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const workspaceId = searchParams.get("workspace_id") || "personal";
  const corpusId = searchParams.get("corpus_id");
  const docType = searchParams.get("doc_type") || undefined;

  try {
    const repo = createRepository(getSupabase());
    if (corpusId) {
      const data = await getCorpusDocument({ userId, workspaceId }, repo, { corpusId });
      if (!data.document) {
        return NextResponse.json({ error: "not_found" }, { status: 404 });
      }
      return NextResponse.json(data);
    }
    const data = await listCorpusManifests({ userId, workspaceId }, repo, { docType });
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: "internal_error", message: err.message },
      { status: err.statusCode || 500 },
    );
  }
}
