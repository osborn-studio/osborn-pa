// app/api/life/reviews/route.js — Phase 2 Review 模块 API（blueprint v2 §7）。
// GET  /api/life/reviews?period=day|week&from=&to=&limit=
// POST /api/life/reviews { period, periodStart, content?, generatedSummary? } (upsert)

import { NextResponse } from "next/server";
import { auth, unauthorized } from "../../lib/notion";
import { integrationBearerAuth } from "../../lib/auth/integration-auth.js";
import { resolveUserIdOrOwner } from "../../lib/auth/resolve-user.js";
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
  if (!integrationBearerAuth(request)) return unauthorized();
  try {
    const { userId } = await resolveUserIdOrOwner(request);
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
  if (!integrationBearerAuth(request)) return unauthorized();
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  try {
    const { userId } = await resolveUserIdOrOwner(request);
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
