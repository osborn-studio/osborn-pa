// app/api/lib/services/life-horizon-actions.js — Task 11.
//
// Reversible-action service for Today decision cards. Every write goes
// through the canonical goal/schedule services (Supabase-backed) so we
// NEVER write directly to Notion or browser storage (AGENTS.md guardrail;
// design doc §2 — AI 建议必须说明依据, 用户可一键加入今日目标或日程,
// 但系统不得默认自动写入).
//
// Contract:
//   • createAction({ userId, decisionId, target, idempotencyKey, payload })
//     returns { status: 'created' | 'duplicate' | 'error',
//               actionId?, undoToken?, canonicalId?, retryable? }.
//   • deleteAction({ userId, actionId, undoToken })
//     returns { status: 'deleted' | 'not_found' | 'invalid' }.
//
// Idempotency: keyed by `${userId}::${idempotencyKey}`. The store is
// in-process (Map) — the Today UI needs guaranteed same-tab reuse, and
// the DecisionCard generates a deterministic key per (date × category ×
// target) so a duplicate click is a no-op. This is sufficient for the
// single-node Vercel deployment; a cross-node cache would need Redis and
// is out of scope for Task 11.
//
// Undo:
//   • goal target        → updateGoal(id, { archived: true })
//   • schedule target    → deleteScheduleItem(id)
// Both remove the SPECIFIC canonical row we created — no fuzzy match, no
// blanket sweep.

import {
  createGoal as canonicalCreateGoal,
  updateGoal as canonicalUpdateGoal,
} from "./canonical-goals.js";
import {
  createScheduleItem as canonicalCreateScheduleItem,
  deleteScheduleItem as canonicalDeleteScheduleItem,
} from "./canonical-schedule.js";

export const VALID_TARGETS = new Set(["goal", "schedule"]);

// Two module-level maps: one is idempotency by (userId, idempotencyKey) →
// action; the other lets DELETE look an action up by actionId.
const IDEMPOTENCY_STORE = new Map();
const ACTIONS_BY_ID = new Map();

// Exported for tests. Never call from production paths.
export function __resetIdempotencyStore() {
  IDEMPOTENCY_STORE.clear();
  ACTIONS_BY_ID.clear();
}

function idempotencyStoreKey(userId, idempotencyKey) {
  return `${userId}::${idempotencyKey}`;
}

function newId(prefix) {
  // Route runs in Node; crypto.randomUUID is available on Node ≥ 14.17.
  // Fall back to a Math.random id so tests without crypto still work.
  try {
    // eslint-disable-next-line global-require
    const { randomUUID } = require("node:crypto");
    return `${prefix}_${randomUUID()}`;
  } catch {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function buildScope(userId) {
  return { userId: userId || null, scopeReads: false };
}

async function performCreate({ target, payload, userId, deps }) {
  const scope = buildScope(userId);
  if (target === "goal") {
    const createGoal = deps.createGoal || canonicalCreateGoal;
    const row = await createGoal(payload, scope);
    return { canonicalId: row?.id, canonicalRow: row };
  }
  const createScheduleItem = deps.createScheduleItem || canonicalCreateScheduleItem;
  const row = await createScheduleItem(payload, scope);
  return { canonicalId: row?.id, canonicalRow: row };
}

async function performUndo({ action, deps }) {
  const scope = buildScope(action.userId);
  if (action.target === "goal") {
    const updateGoal = deps.updateGoal || canonicalUpdateGoal;
    await updateGoal(action.canonicalId, { archived: true }, scope);
    return true;
  }
  const deleteScheduleItem = deps.deleteScheduleItem || canonicalDeleteScheduleItem;
  await deleteScheduleItem(action.canonicalId, scope);
  return true;
}

export async function createAction(input, deps = {}) {
  const userId = input?.userId;
  const decisionId = typeof input?.decisionId === "string" ? input.decisionId.trim() : "";
  const target = typeof input?.target === "string" ? input.target.trim() : "";
  const idempotencyKey = typeof input?.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
  const payload = input?.payload && typeof input.payload === "object" ? input.payload : null;

  if (!userId) return { status: "error", retryable: false, message: "unauthorized" };
  if (!decisionId) return { status: "error", retryable: false, message: "decisionId required" };
  if (!VALID_TARGETS.has(target)) {
    return { status: "error", retryable: false, message: `target must be one of ${[...VALID_TARGETS].join(", ")}` };
  }
  if (!idempotencyKey) return { status: "error", retryable: false, message: "idempotencyKey required" };
  if (!payload) return { status: "error", retryable: false, message: "payload required" };

  const storeKey = idempotencyStoreKey(userId, idempotencyKey);
  const existing = IDEMPOTENCY_STORE.get(storeKey);
  if (existing) {
    return {
      status: "duplicate",
      actionId: existing.actionId,
      undoToken: existing.undoToken,
      canonicalId: existing.canonicalId,
    };
  }

  try {
    const { canonicalId, canonicalRow } = await performCreate({ target, payload, userId, deps });
    if (!canonicalId) {
      return { status: "error", retryable: true, message: "canonical service returned no id" };
    }
    const action = {
      actionId: newId("act"),
      undoToken: newId("und"),
      canonicalId,
      canonicalRow,
      userId,
      decisionId,
      target,
      idempotencyKey,
      createdAt: new Date().toISOString(),
      undone: false,
    };
    IDEMPOTENCY_STORE.set(storeKey, action);
    ACTIONS_BY_ID.set(action.actionId, action);
    return {
      status: "created",
      actionId: action.actionId,
      undoToken: action.undoToken,
      canonicalId: action.canonicalId,
    };
  } catch (err) {
    // Preserve the DecisionCard state — no fake success. The card can
    // surface the retryable flag to the user.
    return {
      status: "error",
      retryable: true,
      message: err?.message || "canonical write failed",
    };
  }
}

export async function deleteAction(input, deps = {}) {
  const userId = input?.userId;
  const actionId = typeof input?.actionId === "string" ? input.actionId.trim() : "";
  const undoToken = typeof input?.undoToken === "string" ? input.undoToken.trim() : "";

  if (!userId) return { status: "invalid", message: "unauthorized" };
  if (!actionId || !undoToken) return { status: "invalid", message: "actionId and undoToken required" };

  const action = ACTIONS_BY_ID.get(actionId);
  if (!action) return { status: "not_found" };
  if (action.userId !== userId) return { status: "not_found" };
  if (action.undoToken !== undoToken) return { status: "invalid", message: "undoToken mismatch" };
  if (action.undone) return { status: "deleted" };

  try {
    await performUndo({ action, deps });
    action.undone = true;
    // Free both indexes so a fresh idempotency key can be reused.
    ACTIONS_BY_ID.delete(actionId);
    IDEMPOTENCY_STORE.delete(idempotencyStoreKey(userId, action.idempotencyKey));
    return { status: "deleted" };
  } catch (err) {
    return { status: "error", retryable: true, message: err?.message || "undo failed" };
  }
}
