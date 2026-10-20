// app/api/life/calendar/route.js
// Phase C canonical Schedule route — Supabase-backed.
// Uses the same canonical-schedule service as /api/notion-schedule (shim).
// Auth: ownerAdmin (lib/notion adminGate), then resolveUserOrReject for the acting user — 401 unresolved, 409 on a
// session/credential conflict, no owner fallback (P0-b2).

import { NextResponse } from "next/server";
import { adminGate, unauthorized } from "../../lib/notion";
import {
  listScheduleItems,
  createScheduleItem,
  updateScheduleItem,
} from "../../lib/services/canonical-schedule.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";
import { resolveUserOrReject, rejectResolution, buildScope } from "../../lib/auth/resolve-user.js";

export async function GET(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  const url = new URL(request.url);
  const date = url.searchParams.get("date");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const resolved = await resolveUserOrReject(request);
  const refused = rejectResolution(resolved, unauthorized);
  if (refused) return refused;
  const { userId } = resolved;
  try {
    return NextResponse.json(await listScheduleItems({ date, from, to }, buildScope({ userId })));
  } catch (err) {
    return NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const resolved = await resolveUserOrReject(request);
  const refused = rejectResolution(resolved, unauthorized);
  if (refused) return refused;
  const { userId } = resolved;
  try {
    return NextResponse.json(await createScheduleItem(body, buildScope({ userId })), { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err.statusCode === 400 ? "validation_error" : "internal_error", message: err.message },
      { status: err.statusCode || 500 },
    );
  }
}

export async function PATCH(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "validation_error", message: "id query parameter is required" }, { status: 400 });
  }
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const resolved = await resolveUserOrReject(request);
  const refused = rejectResolution(resolved, unauthorized);
  if (refused) return refused;
  const { userId } = resolved;
  try {
    return NextResponse.json(await updateScheduleItem(id, body, buildScope({ userId })));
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
