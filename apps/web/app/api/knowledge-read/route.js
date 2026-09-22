// app/api/knowledge-read/route.js — Mark article as read/unread/archived
// PATCH /api/knowledge-read  { id: "uuid", status: "read"|"unread"|"archive"|"unarchive" }
// Auth: Bearer INBOX_TOKEN

import { recordBridgeEvent, bridgeError } from "../lib/bridge/service.js";
import { NextResponse } from "next/server";
import { getServiceSupabase, getSupabase, applyReadScope } from "../lib/knowledge/supabase.js";
import { resolveUserIdOrOwner, resolveAuthorizedUser, buildScope } from "../lib/auth/resolve-user.js";
import { createActivityRepository } from "../lib/repositories/activity-supabase.js";
import { privilegedAuth } from "../lib/auth/integration-auth.js";

export const KNOWLEDGE_STATUS_EVENTS = {
  read: "knowledge.read",
  unread: "knowledge.unread",
  archive: "knowledge.archived",
  unarchive: "knowledge.unarchived",
  star: "knowledge.starred",
  unstar: "knowledge.unstarred",
};

async function auth(request) {
  return privilegedAuth(request);
}

export async function PATCH(request) {
  if (!(await auth(request))) {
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

  if (body.event_id !== undefined) {
    const { userId } = await resolveAuthorizedUser(request);
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    try {
      const result = await recordBridgeEvent(getServiceSupabase(), {
        userId, id, event_id: body.event_id, event_type: KNOWLEDGE_STATUS_EVENTS[status], expected_revision: body.expected_revision, occurred_at: body.occurred_at,
      });
      return NextResponse.json({ ...result, receipt_status: result.status, id, status });
    } catch (error) {
      const response = bridgeError(error);
      return NextResponse.json(response.body, { status: response.status });
    }
  }

  const { userId } = await resolveUserIdOrOwner(request);
  if (!userId) return NextResponse.json({ error: "user_scope_required" }, { status: 503 });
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

    const { data: updated, error } = await applyReadScope(
      sb.from("saved_urls").update(update).eq("id", id),
      scope,
    ).select("id, channel").maybeSingle();
    if (error) throw error;
    if (!updated) return NextResponse.json({ error: "knowledge_not_found" }, { status: 404 });

    // Fail-soft: activity_events arrives with migration 0012 — a status
    // update must succeed even when event recording is unavailable.
    try {
      await createActivityRepository(getServiceSupabase()).append({
        user_id: userId,
        event_type: KNOWLEDGE_STATUS_EVENTS[status],
        entity_type: "knowledge",
        entity_id: id,
        source_channel: updated.channel || null,
        metadata: {},
      });
    } catch (err) {
      console.warn("[knowledge-read] event recording skipped:", err.message);
    }

    return NextResponse.json({ ok: true, id, status, history_completeness: "unknown", delivery: "legacy_untracked" });
  } catch (err) {
    console.error("[knowledge-read]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
