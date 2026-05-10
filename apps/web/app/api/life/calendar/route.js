// app/api/life/calendar/route.js
// Phase C canonical Schedule route — reads from Supabase `calendar_events`.
//
// Same feature-flag gating as /api/life/goals: returns 503 until
// LOCAL_FIRST_CANONICAL=enabled. Until the flag flips, /api/notion-schedule
// remains the only Schedule route the web UI calls.

import { NextResponse } from "next/server";
import { auth, unauthorized } from "../../lib/notion";
import { getSupabase } from "../../lib/knowledge/supabase.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";

function rowToWireFormat(row) {
  return {
    id: row.id,
    title: row.title,
    date: row.date,
    timeStart: row.start_at ? toClockTimeISO(row.start_at) : null,
    timeEnd: row.end_at ? toClockTimeISO(row.end_at) : null,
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

// Convert ISO "2026-05-10T09:00:00+08:00" → "09:00"; we want the UI's
// existing { timeStart, timeEnd } shape.
function toClockTimeISO(iso) {
  const m = String(iso).match(/T(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : null;
}

export async function GET(request) {
  if (!auth(request)) return unauthorized();
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();

  const url = new URL(request.url);
  const date = url.searchParams.get("date");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  try {
    const sb = getSupabase();
    let query = sb.from("calendar_events").select("*");
    if (date) {
      query = query.eq("date", date);
    } else if (from && to) {
      query = query.gte("date", from).lte("date", to);
    }
    query = query.order("date", { ascending: true }).order("start_at", { ascending: true });
    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ error: "supabase_error", message: error.message }, { status: 500 });
    }
    return NextResponse.json((data || []).map(rowToWireFormat));
  } catch (err) {
    return NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  if (!auth(request)) return unauthorized();
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();

  let payload;
  try { payload = await request.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  if (!payload?.title || !payload?.date) {
    return NextResponse.json({ error: "validation_error", message: "title and date are required" }, { status: 400 });
  }

  const row = {
    title: payload.title,
    date: payload.date,
    start_at: composeIso(payload.date, payload.timeStart),
    end_at: composeIso(payload.date, payload.timeEnd),
    category: payload.category || null,
    notes: payload.notes || null,
    timezone: payload.timezone || "Asia/Shanghai",
    source_channel: payload.source || "web",
  };

  try {
    const sb = getSupabase();
    const { data, error } = await sb.from("calendar_events").insert(row).select("*").single();
    if (error) return NextResponse.json({ error: "supabase_error", message: error.message }, { status: 500 });
    return NextResponse.json(rowToWireFormat(data), { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 });
  }
}

export async function PATCH(request) {
  if (!auth(request)) return unauthorized();
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();

  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "validation_error", message: "id query parameter is required" }, { status: 400 });

  let patch;
  try { patch = await request.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const row = {};
  if (patch.title !== undefined) row.title = patch.title;
  if (patch.date !== undefined) row.date = patch.date;
  if (patch.timeStart !== undefined) {
    const date = patch.date || (await readDate(id));
    row.start_at = composeIso(date, patch.timeStart);
  }
  if (patch.timeEnd !== undefined) {
    const date = patch.date || (await readDate(id));
    row.end_at = composeIso(date, patch.timeEnd);
  }
  if (patch.category !== undefined) row.category = patch.category;
  if (patch.done !== undefined) row.done = !!patch.done;
  if (patch.notes !== undefined) row.notes = patch.notes;

  if (Object.keys(row).length === 0) {
    return NextResponse.json({ error: "validation_error", message: "no recognized fields to update" }, { status: 400 });
  }

  try {
    const sb = getSupabase();
    const { data, error } = await sb.from("calendar_events").update(row).eq("id", id).select("*").single();
    if (error) return NextResponse.json({ error: "supabase_error", message: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(rowToWireFormat(data));
  } catch (err) {
    return NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 });
  }
}

async function readDate(id) {
  try {
    const sb = getSupabase();
    const { data } = await sb.from("calendar_events").select("date").eq("id", id).single();
    return data?.date || null;
  } catch { return null; }
}

function composeIso(date, clockTime) {
  if (!date) return null;
  if (!clockTime) return null;
  return `${date}T${clockTime}:00+08:00`;
}

export const dynamic = "force-dynamic";
