// app/api/lib/services/canonical-schedule.js
// Phase C — Supabase-backed Schedule service. Used by both:
//   * /api/life/calendar (canonical entry point)
//   * /api/notion-schedule (legacy compatibility shim, when LOCAL_FIRST_CANONICAL=enabled)

import { getSupabase } from "../knowledge/supabase.js";

function getSupabaseClient() {
  return getSupabase();
}

/** "2026-05-10T09:00:00+08:00" → "09:00" so the UI sees the existing { timeStart } shape. */
function toClockTime(iso) {
  if (!iso) return null;
  const m = String(iso).match(/T(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : null;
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

/** GET — list events; supports `date=YYYY-MM-DD` or `from=...&to=...` range. */
export async function listScheduleItems({ date, from, to } = {}) {
  const sb = getSupabaseClient();
  let q = sb.from("calendar_events").select("*");
  if (date) {
    q = q.eq("date", date);
  } else if (from && to) {
    q = q.gte("date", from).lte("date", to);
  }
  q = q.order("date", { ascending: true }).order("start_at", { ascending: true });
  const { data, error } = await q;
  if (error) throw new Error(`supabase: ${error.message}`);
  return (data || []).map(rowToWireFormat);
}

export async function createScheduleItem(payload) {
  if (!payload?.title || !payload?.date) {
    const err = new Error("title and date are required");
    err.statusCode = 400;
    throw err;
  }
  const sb = getSupabaseClient();
  const { data, error } = await sb
    .from("calendar_events")
    .insert({
      title: payload.title,
      date: payload.date,
      start_at: composeIso(payload.date, payload.timeStart),
      end_at: composeIso(payload.date, payload.timeEnd),
      category: payload.category || null,
      notes: payload.notes || null,
      timezone: payload.timezone || "Asia/Shanghai",
      source_channel: payload.source || "web",
    })
    .select("*")
    .single();
  if (error) throw new Error(`supabase: ${error.message}`);
  return rowToWireFormat(data);
}

export async function updateScheduleItem(id, patch) {
  if (!id) {
    const err = new Error("id required");
    err.statusCode = 400;
    throw err;
  }
  const sb = getSupabaseClient();
  const row = {};
  let baseDate = null;
  if (patch.title !== undefined) row.title = patch.title;
  if (patch.date !== undefined) row.date = patch.date;
  if (patch.timeStart !== undefined || patch.timeEnd !== undefined) {
    baseDate = patch.date;
    if (!baseDate) {
      const { data } = await sb.from("calendar_events").select("date").eq("id", id).single();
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

  const { data, error } = await sb
    .from("calendar_events")
    .update(row)
    .eq("id", id)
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
