// app/api/life/goals/route.js
// Phase C canonical Goal route — Supabase-backed.
// Uses the same canonical-goals service as /api/notion-goals (shim).
// Auth: ownerAdmin (lib/notion adminGate), then resolveUserOrReject for the acting user — 401 unresolved, 409 on a
// session/credential conflict, no owner fallback (P0-b2).
//
// Returns 503 until LOCAL_FIRST_CANONICAL=enabled, so the previous
// 503 contract for clients pointing here is preserved.

import { NextResponse } from "next/server";
import { adminGate, unauthorized } from "../../lib/notion";
import {
  listGoals,
  createGoal,
  updateGoal,
} from "../../lib/services/canonical-goals.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";
import { resolveUserOrReject, rejectResolution, buildScope } from "../../lib/auth/resolve-user.js";

export async function GET(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  const resolved = await resolveUserOrReject(request);
  const refused = rejectResolution(resolved, unauthorized);
  if (refused) return refused;
  const { userId } = resolved;
  try {
    return NextResponse.json(await listGoals(buildScope({ userId })));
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
    return NextResponse.json(await createGoal(body, buildScope({ userId })), { status: 201 });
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
    return NextResponse.json(await updateGoal(id, body, buildScope({ userId })));
  } catch (err) {
    return NextResponse.json(
      {
        error: err.statusCode === 404 ? "not_found"
          : err.statusCode === 409 ? "conflict"
          : err.statusCode === 400 ? "validation_error" : "internal_error",
        message: err.message,
      },
      { status: err.statusCode || 500 },
    );
  }
}

export const dynamic = "force-dynamic";
