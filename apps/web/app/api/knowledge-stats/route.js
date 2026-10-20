// app/api/knowledge-stats/route.js — Unread stats for /unread command
// GET /api/knowledge-stats
// Auth: authenticatedUser + the knowledge_reader grant (second-user design §3.2): a session, the
// private integration bearer or service_principal:owner_integration; 401/403/409, scoped by user.

import { NextResponse } from "next/server";
import { getUnreadStats } from "../lib/knowledge/supabase.js";
import { authenticatedUser, authFailure } from "../lib/auth/route-auth.js";
import { buildScope } from "../lib/auth/resolve-user.js";

export async function GET(request) {
  const auth = await authenticatedUser(request, { feature: "knowledge_reader" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;

  try {
    const stats = await getUnreadStats(buildScope({ userId }));
    return NextResponse.json(stats);
  } catch (err) {
    console.error("[knowledge-stats]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
