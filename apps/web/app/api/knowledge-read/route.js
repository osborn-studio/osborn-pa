// app/api/knowledge-read/route.js — Mark article as read/unread/archived
// PATCH /api/knowledge-read  { id: "uuid", status: "read"|"unread"|"archive"|"unarchive" }
// Auth: Bearer INBOX_TOKEN

import { NextResponse } from "next/server";
import { getServiceSupabase, getSupabase } from "../lib/knowledge/supabase.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";
import { createActivityRepository } from "../lib/repositories/activity-supabase.js";

export const KNOWLEDGE_STATUS_EVENTS = {
  read: "knowledge.read",
  unread: "knowledge.unread",
  archive: "knowledge.archived",
  unarchive: "knowledge.unarchived",
  star: "knowledge.starred",
  unstar: "knowledge.unstarred",
};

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

  try {
    const sb = getSupabase();
    const { userId } = await resolveUserIdOrOwner(request);
    if (!userId) return NextResponse.json({ error: "user_scope_required" }, { status: 503 });
    const { scopeReads } = buildScope({ userId });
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

    let query = sb.from("saved_urls").update(update).eq("id", id);
    if (scopeReads) query = query.eq("user_id", userId);
    const { data: updated, error } = await query.select("id, channel").maybeSingle();
    if (error) throw error;
    if (!updated) return NextResponse.json({ error: "knowledge_not_found" }, { status: 404 });

    await createActivityRepository(getServiceSupabase()).append({
      user_id: userId,
      event_type: KNOWLEDGE_STATUS_EVENTS[status],
      entity_type: "knowledge",
      entity_id: id,
      source_channel: updated.channel || null,
      metadata: {},
    });

    return NextResponse.json({ ok: true, id, status });
  } catch (err) {
    console.error("[knowledge-read]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
