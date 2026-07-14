// app/api/life/calendar/route.js
// Phase C canonical Schedule route — Supabase-backed.
// Uses the same canonical-schedule service as /api/notion-schedule (shim).

import { NextResponse } from "next/server";
import { auth, unauthorized } from "../../lib/notion";
import {
  listScheduleItems,
  createScheduleItem,
  updateScheduleItem,
} from "../../lib/services/canonical-schedule.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";

export async function GET(request) {
  if (!(await auth(request))) return unauthorized();
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  const url = new URL(request.url);
  const date = url.searchParams.get("date");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  try {
    return NextResponse.json(await listScheduleItems({ date, from, to }));
  } catch (err) {
    return NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  if (!(await auth(request))) return unauthorized();
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  try {
    return NextResponse.json(await createScheduleItem(body), { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err.statusCode === 400 ? "validation_error" : "internal_error", message: err.message },
      { status: err.statusCode || 500 },
    );
  }
}

export async function PATCH(request) {
  if (!(await auth(request))) return unauthorized();
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "validation_error", message: "id query parameter is required" }, { status: 400 });
  }
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  try {
    return NextResponse.json(await updateScheduleItem(id, body));
  } catch (err) {
    return NextResponse.json(
      {
        error: err.statusCode === 404 ? "not_found"
          : err.statusCode === 400 ? "validation_error" : "internal_error",
        message: err.message,
      },
      { status: err.statusCode || 500 },
    );
  }
}

export const dynamic = "force-dynamic";
