// app/api/lib/services/canonical-goals.js
// Phase C — Supabase-backed Goal service. Used by both:
//   * /api/life/goals (canonical entry point)
//   * /api/notion-goals (legacy compatibility shim, when LOCAL_FIRST_CANONICAL=enabled)
//
// Wire format mirrors the existing /api/notion-goals output exactly so the
// web UI sees identical shapes regardless of which route serves the request.

import { getSupabase } from "../knowledge/supabase.js";

/**
 * Trim env-var pollution (trailing whitespace / `\n`) that vercel env pull
 * sometimes leaves on values. The Supabase client otherwise accepts a URL
 * with a stray newline and silently fails.
 */
function getSupabaseClient() {
  return getSupabase();
}

/** Map a goals row from Supabase to the wire format the web UI expects. */
export function rowToWireFormat(row) {
  const labelName = row.label_name || "";
  const labelColor = row.label_color || null;
  return {
    id: row.id,
    text: row.title,
    column: row.column_name || "today",
    done: !!row.done,
    doneAt: row.done_at,
    archived: !!row.archived,
    archivedAt: row.archived_at,
    status: row.status || "todo",
    note: row.notes || "",
    labelName,
    labelColor,
    color: labelColor,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    notionPageId: row.notion_page_id || null,
  };
}

export function goalPayloadToInsertRow(payload, scope = {}) {
  const insert = {
    title: payload.text,
    column_name: payload.column || "today",
    status: payload.status || "todo",
    source_channel: payload.source || "web",
    notes: payload.note || null,
  };
  if (payload.labelName) insert.label_name = payload.labelName;
  if (payload.labelColor || payload.color) insert.label_color = payload.labelColor || payload.color;
  if (scope.userId) insert.user_id = scope.userId;
  return insert;
}

// Phase 3 (design doc 37): every read/write accepts an optional scope
//   { userId, scopeReads }
// - userId      → stamped on inserts so rows carry their owner.
// - scopeReads  → when true, reads + targeted updates add `.eq('user_id')`
//                 so a caller only sees/touches their own rows. Off by
//                 default (MULTI_TENANT_READS flag), keeping behaviour
//                 identical to today during the single-tenant transition.

/** GET — list goals ordered by updated_at desc, optionally scoped to a user. */
export async function listGoals(scope = {}) {
  const sb = getSupabaseClient();
  let query = sb
    .from("goals")
    .select("*")
    .order("updated_at", { ascending: false });
  if (scope.scopeReads && scope.userId) query = query.eq("user_id", scope.userId);
  const { data, error } = await query;
  if (error) throw new Error(`supabase: ${error.message}`);
  return (data || []).map(rowToWireFormat);
}

/** POST — create a new goal. Returns the wire-format row. */
export async function createGoal(payload, scope = {}) {
  if (!payload?.text) {
    const err = new Error("text is required");
    err.statusCode = 400;
    throw err;
  }
  const insert = goalPayloadToInsertRow(payload, scope);
  const sb = getSupabaseClient();
  const { data, error } = await sb
    .from("goals")
    .insert(insert)
    .select("*")
    .single();
  if (error) throw new Error(`supabase: ${error.message}`);
  return rowToWireFormat(data);
}

/** PATCH — update a goal by id. Returns the wire-format row. */
export async function updateGoal(id, patch, scope = {}) {
  if (!id) {
    const err = new Error("id required");
    err.statusCode = 400;
    throw err;
  }
  const row = {};
  if (patch.text !== undefined) row.title = patch.text;
  if (patch.column !== undefined) row.column_name = patch.column;
  if (patch.done !== undefined) {
    row.done = !!patch.done;
    // Mirror the Notion behavior — auto-stamp done_at when toggling.
    if (patch.done && patch.doneAt === undefined) {
      row.done_at = new Date().toISOString().slice(0, 10);
    }
    if (!patch.done && patch.doneAt === undefined) {
      row.done_at = null;
    }
  }
  if (patch.doneAt !== undefined) row.done_at = patch.doneAt;
  if (patch.archived !== undefined) {
    row.archived = !!patch.archived;
    if (patch.archived && patch.archivedAt === undefined) {
      row.archived_at = new Date().toISOString().slice(0, 10);
    }
    if (!patch.archived && patch.archivedAt === undefined) {
      row.archived_at = null;
    }
  }
  if (patch.archivedAt !== undefined) row.archived_at = patch.archivedAt;
  if (patch.status !== undefined) row.status = patch.status;
  if (patch.note !== undefined) row.notes = patch.note;
  if (patch.labelName !== undefined) row.label_name = patch.labelName || null;
  if (patch.labelColor !== undefined) row.label_color = patch.labelColor || null;
  if (patch.color !== undefined && patch.labelColor === undefined) row.label_color = patch.color || null;

  if (Object.keys(row).length === 0) {
    const err = new Error("no recognized fields to update");
    err.statusCode = 400;
    throw err;
  }

  const sb = getSupabaseClient();
  let query = sb.from("goals").update(row).eq("id", id);
  // When scoping is active, a user can only patch rows they own.
  if (scope.scopeReads && scope.userId) query = query.eq("user_id", scope.userId);
  const { data, error } = await query.select("*").single();
  if (error) throw new Error(`supabase: ${error.message}`);
  if (!data) {
    const err = new Error("not found");
    err.statusCode = 404;
    throw err;
  }
  return rowToWireFormat(data);
}

/** Read the notion_page_id for a goal (used by the Notion mirror worker). */
export async function getGoalNotionPageId(id) {
  if (!id) return null;
  try {
    const sb = getSupabaseClient();
    const { data } = await sb.from("goals").select("notion_page_id").eq("id", id).single();
    return data?.notion_page_id || null;
  } catch { return null; }
}

/** Update only the notion_page_id field — used after a Notion-side create. */
export async function setGoalNotionPageId(id, notionPageId) {
  if (!id || !notionPageId) return;
  try {
    const sb = getSupabaseClient();
    await sb.from("goals").update({ notion_page_id: notionPageId }).eq("id", id);
  } catch { /* best-effort */ }
}
