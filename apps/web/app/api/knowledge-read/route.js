// app/api/knowledge-read/route.js — Mark article as read/unread/archived
// PATCH /api/knowledge-read  { id: "uuid", status: "read"|"unread"|"archive"|"unarchive" }
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { getSupabase, applyReadScope } from "../lib/knowledge/supabase.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

export async function PATCH(request) {
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { id, status } = body;
  if (!id || !["read", "unread", "archive", "unarchive", "star", "unstar"].includes(status)) {
    return NextResponse.json({ error: "id and status required" }, { status: 400 });
  }
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRe.test(id)) {
    return NextResponse.json({ error: "id must be a valid UUID" }, { status: 400 });
  }

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });

  try {
    const sb = getSupabase();
    let update = {};

    if (status === "read") {
      update = { read_at: new Date().toISOString() };
    } else if (status === "unread") {
      update = { read_at: null };
    } else if (status === "archive") {
      update = { archived_at: new Date().toISOString(), read_at: new Date().toISOString() };
    } else if (status === "unarchive") {
      update = { archived_at: null };
    } else if (status === "star") {
      update = { starred_at: new Date().toISOString() };
    } else if (status === "unstar") {
      update = { starred_at: null };
    }

    const { error } = await applyReadScope(sb.from("saved_urls").update(update).eq("id", id), scope);
    if (error) throw error;

    return NextResponse.json({ ok: true, id, status });
  } catch (err) {
    console.error("[knowledge-read]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
