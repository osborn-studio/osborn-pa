// app/api/lib/services/canonical-schedule.js
// Phase C — Supabase-backed Schedule service. Used by both:
//   * /api/life/calendar (canonical entry point)
//   * /api/notion-schedule (legacy compatibility shim, when LOCAL_FIRST_CANONICAL=enabled)

import { getSupabase } from "../knowledge/supabase.js";

function getSupabaseClient() {
  return getSupabase();
}

const SH_TZ = "Asia/Shanghai";

// Reuse a single formatter — Intl objects are expensive to construct in a
// hot path (every event row).
const SH_HHMM_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: SH_TZ,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/**
 * Convert any ISO timestamp (Postgres returns UTC: "...T05:00:00+00:00")
 * into a Beijing-time wall clock string "HH:MM".
 *
 * Bug fixed 2026-05-10: the original regex pulled HH:MM from whatever
 * offset the string had, which for Supabase-stored timestamptz is always
 * +00:00 / UTC. The UI then rendered events 8 hours earlier than reality
 * and drag-to-reschedule could not round-trip correctly.
 */
function toClockTime(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = SH_HHMM_FORMATTER.formatToParts(d);
  const hh = parts.find((p) => p.type === "hour")?.value || "00";
  const mm = parts.find((p) => p.type === "minute")?.value || "00";
  // Intl emits "24" for midnight on some runtimes — normalize to "00".
  return `${hh === "24" ? "00" : hh}:${mm}`;
}

function composeIso(date, clockTime) {
  if (!date) return null;
  if (!clockTime) return null;
  return `${date}T${clockTime}:00+08:00`;
}

export function rowToWireFormat(row) {
  return {
    id: row.id,
    title: row.title,
    date: row.date,
    timeStart: toClockTime(row.start_at),
    timeEnd: toClockTime(row.end_at),
    category: row.category || null,
    done: !!row.done,
    notes: row.notes || null,
    status: row.status,
    timezone: row.timezone || "Asia/Shanghai",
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
export async function listScheduleItems({ date, from, to } = {}, scope = {}) {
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
  const insert = {
    title: payload.title,
    date: payload.date,
    start_at: composeIso(payload.date, payload.timeStart),
    end_at: composeIso(payload.date, payload.timeEnd),
    category: payload.category || null,
    notes: payload.notes || null,
    timezone: payload.timezone || "Asia/Shanghai",
    source_channel: payload.source || "web",
  };
  if (scope.userId) insert.user_id = scope.userId;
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
  if (patch.title !== undefined) row.title = patch.title;
  if (patch.date !== undefined) row.date = patch.date;
  if (patch.timeStart !== undefined || patch.timeEnd !== undefined) {
    baseDate = patch.date;
    if (!baseDate) {
      const { data } = await scoped(sb.from("calendar_events").select("date").eq("id", id)).single();
      baseDate = data?.date || null;
    }
  }
  if (patch.timeStart !== undefined) row.start_at = composeIso(baseDate, patch.timeStart);
  if (patch.timeEnd !== undefined) row.end_at = composeIso(baseDate, patch.timeEnd);
  if (patch.category !== undefined) row.category = patch.category;
  if (patch.done !== undefined) {
    row.done = !!patch.done;
    row.status = patch.done ? "done" : "scheduled";
  }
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
