// app/api/life/goals/route.js
// Phase C canonical Goal route — reads from the Supabase `goals` table.
//
// IMPORTANT: This route is feature-flagged OFF by default. It returns 503
// until LOCAL_FIRST_CANONICAL=enabled is set in the environment AND
// scripts/migrations/0009-local-first-canonical.sql has been applied AND
// the Notion → Supabase backfill has completed.
//
// While the flag is off, the existing /api/notion-goals route remains
// authoritative and is the only route the web UI calls. Phase C work
// (route swap, Notion → mirror worker) ships under the same flag flip.

import { NextResponse } from "next/server";
import { auth, unauthorized } from "../../lib/notion";
import { getSupabase } from "../../lib/knowledge/supabase.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";

// Goal row shape returned to the web UI. Matches the existing
// /api/notion-goals response so the frontend can be retargeted by simply
// changing the URL when the flag flips.
function rowToWireFormat(row) {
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
    color: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    notionPageId: row.notion_page_id || null,
  };
}

export async function GET(request) {
  if (!auth(request)) return unauthorized();
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();

  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("goals")
      .select("*")
      .order("updated_at", { ascending: false });
    if (error) {
      return NextResponse.json(
        { error: "supabase_error", message: error.message },
        { status: 500 },
      );
    }
    return NextResponse.json((data || []).map(rowToWireFormat));
  } catch (err) {
    return NextResponse.json(
      { error: "internal_error", message: err.message },
      { status: 500 },
    );
  }
}

export async function POST(request) {
  if (!auth(request)) return unauthorized();
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();

  let payload;
  try { payload = await request.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  if (!payload?.text) {
    return NextResponse.json({ error: "validation_error", message: "text is required" }, { status: 400 });
  }
  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("goals")
      .insert({
        title: payload.text,
        column_name: payload.column || "today",
        status: payload.status || "todo",
        source_channel: payload.source || "web",
      })
      .select("*")
      .single();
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

  // Translate wire shape → row shape. We only accept the fields the existing
  // Notion-backed UI uses, to keep the surface small and audit-friendly.
  const row = {};
  if (patch.text !== undefined) row.title = patch.text;
  if (patch.column !== undefined) row.column_name = patch.column;
  if (patch.done !== undefined) row.done = !!patch.done;
  if (patch.archived !== undefined) row.archived = !!patch.archived;
  if (patch.status !== undefined) row.status = patch.status;
  if (patch.note !== undefined) row.notes = patch.note;
  if (Object.keys(row).length === 0) {
    return NextResponse.json({ error: "validation_error", message: "no recognized fields to update" }, { status: 400 });
  }

  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("goals")
      .update(row)
      .eq("id", id)
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: "supabase_error", message: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(rowToWireFormat(data));
  } catch (err) {
    return NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 });
  }
}

export const dynamic = "force-dynamic";
