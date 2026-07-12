// app/api/life-horizon/actions/route.js — Task 11 (plan §Task 11; design
// doc §2, §10). Confirmed, idempotent, reversible writes for Today
// decision cards.
//
// Browser route: session-only via resolveUserId with the shared-token /
// cron branches disabled — matches the daily-decision route and prevents
// the public inbox token from gating a health-adjacent write.
//
// POST body: { decisionId, target: 'goal'|'schedule', idempotencyKey,
//              confirmed: true, payload }
//   • confirmed:false or missing → 400 (no auto-write anywhere).
//   • duplicate idempotencyKey → same actionId/canonicalId; no double
//     canonical write.
// DELETE body: { actionId, undoToken } → undoes ONLY the created row.
//
// All writes route through canonical goal/schedule services — never
// direct Notion or browser storage (AGENTS.md).

import { NextResponse } from "next/server";
import { resolveUserId } from "../../lib/auth/resolve-user.js";
import { createAction, deleteAction, VALID_TARGETS } from "../../lib/services/life-horizon-actions.js";

async function sessionUserId(request) {
  const { userId } = await resolveUserId(request, {
    checkSession: true,
    inboxToken: null,
    cronSecret: null,
  });
  return userId || null;
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export async function POST(request) {
  const userId = await sessionUserId(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await readJson(request);

  if (body?.confirmed !== true) {
    return NextResponse.json(
      { error: "unconfirmed", message: "confirmed must be true — no auto-write is allowed." },
      { status: 400 },
    );
  }

  const target = typeof body?.target === "string" ? body.target : "";
  if (!VALID_TARGETS.has(target)) {
    return NextResponse.json(
      { error: "invalid_target", message: `target must be one of ${[...VALID_TARGETS].join(", ")}` },
      { status: 400 },
    );
  }

  const decisionId = typeof body?.decisionId === "string" ? body.decisionId.trim() : "";
  const idempotencyKey = typeof body?.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  const payload = body?.payload && typeof body.payload === "object" ? body.payload : null;

  if (!decisionId) {
    return NextResponse.json({ error: "missing_decision_id" }, { status: 400 });
  }
  if (!idempotencyKey) {
    return NextResponse.json({ error: "missing_idempotency_key" }, { status: 400 });
  }
  if (!payload) {
    return NextResponse.json({ error: "missing_payload" }, { status: 400 });
  }

  const result = await createAction({
    userId,
    decisionId,
    target,
    idempotencyKey,
    payload,
  });

  if (result.status === "error") {
    return NextResponse.json(
      { status: "error", retryable: !!result.retryable, message: result.message || "canonical write failed" },
      { status: 502 },
    );
  }

  return NextResponse.json({
    status: result.status,
    actionId: result.actionId,
    undoToken: result.undoToken,
    canonicalId: result.canonicalId,
  });
}

export async function DELETE(request) {
  const userId = await sessionUserId(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = await readJson(request);

  const actionId = typeof body?.actionId === "string" ? body.actionId.trim() : "";
  const undoToken = typeof body?.undoToken === "string" ? body.undoToken.trim() : "";

  if (!actionId || !undoToken) {
    return NextResponse.json({ error: "missing_action_or_token" }, { status: 400 });
  }

  const result = await deleteAction({ userId, actionId, undoToken });
  if (result.status === "not_found") {
    return NextResponse.json({ status: "not_found" }, { status: 404 });
  }
  if (result.status === "invalid") {
    return NextResponse.json({ status: "invalid", message: result.message }, { status: 403 });
  }
  if (result.status === "error") {
    return NextResponse.json(
      { status: "error", retryable: !!result.retryable, message: result.message || "undo failed" },
      { status: 502 },
    );
  }
  return NextResponse.json({ status: "deleted" });
}
