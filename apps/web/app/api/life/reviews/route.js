// app/api/life/reviews/route.js — Phase 2 Review 模块 API（blueprint v2 §7）。
// GET  /api/life/reviews?period=day|week&from=&to=&limit=
// POST /api/life/reviews { period, periodStart, content?, generatedSummary? } (upsert)
// Auth: ownerAdmin (lib/notion adminGate), then resolveUserOrReject for the acting user — 401 unresolved, 409 on a
// session/credential conflict, no owner fallback (P0-b2).

import { NextResponse } from "next/server";
import { adminGate, unauthorized } from "../../lib/notion";
import { resolveUserOrReject, rejectResolution } from "../../lib/auth/resolve-user.js";
import { recordAudit } from "../../lib/audit.js";
import { listReviews, upsertReview } from "../../lib/services/reviews.js";

function errResponse(err) {
  const status = err.statusCode || 500;
  return NextResponse.json(
    { error: status === 500 ? "internal_error" : "bad_request", message: err.message },
    { status },
  );
}

export async function GET(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  const resolved = await resolveUserOrReject(request);
  const refused = rejectResolution(resolved, unauthorized);
  if (refused) return refused;
  const { userId } = resolved;
  try {
    const { searchParams } = new URL(request.url);
    const reviews = await listReviews(
      {
        period: searchParams.get("period") || undefined,
        from: searchParams.get("from") || undefined,
        to: searchParams.get("to") || undefined,
        limit: searchParams.get("limit") || undefined,
      },
      { userId },
    );
    return NextResponse.json(reviews);
  } catch (err) {
    return errResponse(err);
  }
}

export async function POST(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const resolved = await resolveUserOrReject(request);
  const refused = rejectResolution(resolved, unauthorized);
  if (refused) return refused;
  const { userId } = resolved;
  try {
    const review = await upsertReview(body, { userId });
    await recordAudit({
      userId,
      event: "review.upserted",
      payload: { id: review.id, period: review.period, periodStart: review.periodStart },
    });
    return NextResponse.json(review, { status: 201 });
  } catch (err) {
    return errResponse(err);
  }
}
