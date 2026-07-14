// app/api/knowledge-stats/route.js — Unread stats for /unread command
// GET /api/knowledge-stats  (Authorization: Bearer INBOX_TOKEN)

import { NextResponse } from "next/server";
import { getUnreadStats } from "../lib/knowledge/supabase.js";
import { integrationBearerAuth } from "../lib/auth/integration-auth.js";

function auth(request) {
  return integrationBearerAuth(request);
}

export async function GET(request) {
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const stats = await getUnreadStats();
    return NextResponse.json(stats);
  } catch (err) {
    console.error("[knowledge-stats]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
