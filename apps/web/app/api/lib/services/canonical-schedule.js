// app/api/lib/services/canonical-schedule.js
// Phase C — Supabase-backed Schedule service. Used by both:
//   * /api/life/calendar (canonical entry point)
//   * /api/notion-schedule (legacy compatibility shim, when LOCAL_FIRST_CANONICAL=enabled)

import { getSupabase } from "../knowledge/supabase.js";
import { requireUserId } from "../auth/require-user-id.js";
import { DEFAULT_TIMEZONE, localHHMM, composeISO } from "../../../../lib/i18n/timezone.js";
import { syncLinkedCompletionInSupabase } from "./completion-sync.js";

function getSupabaseClient() {
  return getSupabase();
}

/**
 * Convert any ISO timestamp (Postgres returns UTC: "...T05:00:00+00:00")
 * into the event's own wall clock string "HH:MM".
 *
 * Bug fixed 2026-05-10: the original regex pulled HH:MM from whatever
 * offset the string had, which for Supabase-stored timestamptz is always
 * +00:00 / UTC. The UI then rendered events 8 hours earlier than reality
 * and drag-to-reschedule could not round-trip correctly.
 */
function toClockTime(iso, tz = DEFAULT_TIMEZONE) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return localHHMM(tz, d);
}

export function rowToWireFormat(row) {
  const tz = row.timezone || DEFAULT_TIMEZONE;
  return {
    id: row.id,
    title: row.title,
    date: row.date,
    timeStart: toClockTime(row.start_at, tz),
    timeEnd: toClockTime(row.end_at, tz),
    category: row.category || null,
    done: !!row.done,
    notes: row.notes || null,
    status: row.status,
    timezone: tz,
    notionPageId: row.notion_page_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Phase 3 (design doc 37)：与 canonical-goals.js 相同的 scope 约定 —
//   { userId, scopeReads }
// - userId     → 写入 stamp user_id（flag OFF 时也无害）
// - scopeReads → true 时读/定点更新/删除追加 .eq('user_id')

/** GET — list events; supports `date=YYYY-MM-DD` or `from=...&to=...` range. */
export async function listScheduleItems({ date, from, to } = {}, scope = {}, { meter, limit } = {}) {
  if (meter) {
    const rows = await meter({ from: date ?? from, to: date ?? to, limit });
    return rows.filter(row => row.user_id === scope.userId)
      .map(row => ({ ...rowToWireFormat(row), scheduledGoalId: row.scheduled_goal_id }));
  }
  const sb = getSupabaseClient();
  let q = sb.from("calendar_events").select("*");
  if (date) {
    q = q.eq("date", date);
  } else if (from && to) {
    q = q.gte("date", from).lte("date", to);
  }
  if (scope.scopeReads && scope.userId) q = q.eq("user_id", scope.userId);
  q = q.order("date", { ascending: true }).order("start_at", { ascending: true });
  const { data, error } = await q;
  if (error) throw new Error(`supabase: ${error.message}`);
  return (data || []).map(rowToWireFormat);
}

export async function createScheduleItem(payload, scope = {}) {
  if (!payload?.title || !payload?.date) {
    const err = new Error("title and date are required");
    err.statusCode = 400;
    throw err;
  }
  const sb = getSupabaseClient();
  const tz = payload.timezone || DEFAULT_TIMEZONE;
  const insert = {
    title: payload.title,
    date: payload.date,
    start_at: composeISO(payload.date, payload.timeStart, tz),
    end_at: composeISO(payload.date, payload.timeEnd, tz),
    category: payload.category || null,
    notes: payload.notes || null,
    timezone: tz,
    source_channel: payload.source || "web",
    // Ownership is always explicit; the calendar_events.user_id column default is
    // instrumented (P0-a3) and scheduled for removal, so a missing user fails closed.
    user_id: requireUserId(scope.userId, "createScheduleItem"),
  };
  const { data, error } = await sb
    .from("calendar_events")
    .insert(insert)
    .select("*")
    .single();
  if (error) throw new Error(`supabase: ${error.message}`);
  return rowToWireFormat(data);
}

export async function updateScheduleItem(id, patch, scope = {}) {
  if (!id) {
    const err = new Error("id required");
    err.statusCode = 400;
    throw err;
  }
  const sb = getSupabaseClient();
  const scoped = (q) => (scope.scopeReads && scope.userId ? q.eq("user_id", scope.userId) : q);
  const row = {};
  let baseDate = null;
  let baseTz = patch.timezone || null;
  if (patch.title !== undefined) row.title = patch.title;
  if (patch.date !== undefined) row.date = patch.date;
  if (patch.timeStart !== undefined || patch.timeEnd !== undefined) {
    baseDate = patch.date;
    if (!baseDate || !baseTz) {
      const { data } = await scoped(sb.from("calendar_events").select("date, timezone").eq("id", id)).single();
      baseDate = baseDate || data?.date || null;
      baseTz = baseTz || data?.timezone || null;
    }
  }
  const tz = baseTz || DEFAULT_TIMEZONE;
  if (patch.timeStart !== undefined) row.start_at = composeISO(baseDate, patch.timeStart, tz);
  if (patch.timeEnd !== undefined) row.end_at = composeISO(baseDate, patch.timeEnd, tz);
  if (patch.category !== undefined) row.category = patch.category;
  if (patch.done !== undefined && scope.userId) {
    row.done = !!patch.done;
    row.status = patch.done ? "done" : "scheduled";
  }
  if (patch.status !== undefined) row.status = patch.status;
  if (patch.notes !== undefined) row.notes = patch.notes;

  if (Object.keys(row).length === 0) {
    const err = new Error("no recognized fields to update");
    err.statusCode = 400;
    throw err;
  }

  const { data, error } = await scoped(
    sb.from("calendar_events").update(row).eq("id", id),
  )
    .select("*")
    .single();
  if (error) throw new Error(`supabase: ${error.message}`);
  if (!data) {
    const err = new Error("not found");
    err.statusCode = 404;
    throw err;
  }
  if (patch.done !== undefined) {
    await syncLinkedCompletionInSupabase({ source: "event", sourceId: id, done: !!patch.done, userId: scope.userId }, sb);
  }
  return rowToWireFormat(data);
}

/**
 * Bug fix 2026-05-13 — hard-delete a schedule event from the Supabase
 * canonical table. Returns { ok: true } on success; throws with
 * err.statusCode = 404 when no row matched. The caller is responsible
 * for the Notion mirror archive (DELETE route does both).
 */
export async function deleteScheduleItem(id, scope = {}) {
  if (!id) {
    const err = new Error("id required");
    err.statusCode = 400;
    throw err;
  }
  const sb = getSupabaseClient();
  let del = sb.from("calendar_events").delete().eq("id", id);
  if (scope.scopeReads && scope.userId) del = del.eq("user_id", scope.userId);
  const { data, error } = await del.select("id").maybeSingle();
  if (error) throw new Error(`supabase: ${error.message}`);
  if (!data) {
    const err = new Error("not found");
    err.statusCode = 404;
    throw err;
  }
  return { ok: true };
}

export async function getScheduleNotionPageId(id) {
  if (!id) return null;
  try {
    const sb = getSupabaseClient();
    const { data } = await sb.from("calendar_events").select("notion_page_id").eq("id", id).single();
    return data?.notion_page_id || null;
  } catch { return null; }
}

export async function setScheduleNotionPageId(id, notionPageId) {
  if (!id || !notionPageId) return;
  try {
    const sb = getSupabaseClient();
    await sb.from("calendar_events").update({ notion_page_id: notionPageId }).eq("id", id);
  } catch { /* best-effort */ }
}
