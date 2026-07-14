// app/api/life-horizon/feedback/route.js — Life Horizon feedback ingest
// (plan §Task 8; design doc §7.2, §9.2). Browser route: session-only via
// resolveUserId with the shared-token/cron branches disabled. Feedback is
// intentionally minimal — decisionId, category, verdict, and an optional
// short note — so the shape is safe to store in PA Cloud (§9.2). Raw health
// signals are never included.

import { NextResponse } from "next/server";
import { resolveUserId } from "../../lib/auth/resolve-user.js";

const ALLOWED_VERDICTS = new Set(["helpful", "not_helpful", "executed", "skipped"]);
const ALLOWED_CATEGORIES = new Set([
  "work_focus",
  "training_recovery",
  "nutrition_metabolic",
  "sleep_evening",
]);

async function sessionUserId(request) {
  const { userId } = await resolveUserId(request, {
    checkSession: true,
    inboxToken: null,
    cronSecret: null,
  });
  return userId || null;
}

function coerceString(value, max = 500) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

export async function POST(request) {
  const userId = await sessionUserId(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body = null;
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const decisionId = coerceString(body?.decisionId, 128);
  const category = coerceString(body?.category, 64);
  const verdict = coerceString(body?.verdict, 32);
  const note = coerceString(body?.note, 500);

  if (!decisionId || !category || !verdict) {
    return NextResponse.json(
      { error: "invalid_feedback", message: "decisionId, category and verdict are required" },
      { status: 400 },
    );
  }
  if (!ALLOWED_CATEGORIES.has(category)) {
    return NextResponse.json(
      { error: "invalid_category", message: `category must be one of ${[...ALLOWED_CATEGORIES].join(", ")}` },
      { status: 400 },
    );
  }
  if (!ALLOWED_VERDICTS.has(verdict)) {
    return NextResponse.json(
      { error: "invalid_verdict", message: `verdict must be one of ${[...ALLOWED_VERDICTS].join(", ")}` },
      { status: 400 },
    );
  }

  const record = {
    userId,
    decisionId,
    category,
    verdict,
    note: note || null,
    receivedAt: new Date().toISOString(),
  };

  return NextResponse.json({ ok: true, record });
}
