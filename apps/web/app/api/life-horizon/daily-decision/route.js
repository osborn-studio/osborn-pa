// app/api/life-horizon/daily-decision/route.js — Life Horizon daily decision
// (plan §Task 8; design doc §7.2, §9). Browser route: session-only via
// resolveUserId with the shared-token/cron branches disabled (mirrors the
// strategic-radar sessionAuth pattern) — the inbox token ships in the public
// client bundle so it cannot gate a health-adjacent feature. Health signals
// stay local; only the cloud-summary shape from @osborn-pa/life-horizon
// crosses the wire.

import { NextResponse } from "next/server";
import { resolveUserId } from "../../lib/auth/resolve-user.js";
import { buildCloudSafeDecision } from "../../../../lib/life-horizon-adapter.js";

async function sessionUserId(request) {
  const { userId } = await resolveUserId(request, {
    checkSession: true,
    inboxToken: null,
    cronSecret: null,
  });
  return userId || null;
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

  const input = {
    date: body?.date,
    timezone: body?.timezone,
    now: body?.now || new Date().toISOString(),
    goals: body?.goals,
    schedule: body?.schedule,
    knowledge: body?.knowledge,
    weather: body?.weather,
    healthSummary: body?.healthSummary,
    lifeReason: body?.lifeReason,
    feedbackHistory: body?.feedbackHistory,
  };

  try {
    const cloudSafeDecision = buildCloudSafeDecision(input);
    return NextResponse.json(cloudSafeDecision);
  } catch (err) {
    return NextResponse.json(
      { error: "daily_decision_failed", message: err?.message || "unknown" },
      { status: 500 },
    );
  }
}
