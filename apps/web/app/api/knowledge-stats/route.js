// app/api/knowledge-stats/route.js — Unread stats for /unread command
// GET /api/knowledge-stats  (Authorization: Bearer INBOX_TOKEN)

import { NextResponse } from "next/server";
import { getUnreadStats } from "../lib/knowledge/supabase.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

export async function GET(request) {
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { userId } = await resolveUserIdOrOwner(request);
    const stats = await getUnreadStats(buildScope({ userId }));
    return NextResponse.json(stats);
  } catch (err) {
    console.error("[knowledge-stats]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
