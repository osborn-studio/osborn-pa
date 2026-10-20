// app/api/life/commands/route.js — structured life commands over the user's canonical data.
// Auth: authenticatedUser + the life_completion grant (second-user design §3.2); every service call
// is scoped to the resolved user.
import { NextResponse } from "next/server";
import { createLifeCommandPayload } from "@osborn-pa/sdk";
import { authenticatedUser, authFailure } from "../../lib/auth/route-auth.js";
import { createGoal, listGoals, updateGoal } from "../../lib/services/canonical-goals.js";
import { createScheduleItem, listScheduleItems, updateScheduleItem } from "../../lib/services/canonical-schedule.js";
import { createTask, listTasks, updateTask } from "../../lib/services/canonical-tasks.js";
import { executeLifeCommand } from "../../lib/services/life-commands.js";
import { listReviews, upsertReview } from "../../lib/services/reviews.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";

function serviceDeps(scope) {
  return {
    goalService: {
      list: () => listGoals(scope),
      create: (data) => createGoal(data, scope),
      update: (id, data) => updateGoal(id, data, scope),
    },
    scheduleService: {
      list: (query) => listScheduleItems(query, scope),
      create: (data) => createScheduleItem(data, scope),
      update: (id, data) => updateScheduleItem(id, data, scope),
    },
    taskService: {
      list: (query) => listTasks(query, scope),
      create: (data) => createTask(data, scope),
      update: (id, data) => updateTask(id, data, scope),
    },
    reviewService: {
      list: (query) => listReviews(query, scope),
      upsert: (data) => upsertReview(data, scope),
    },
  };
}

export async function POST(request) {
  const auth = await authenticatedUser(request, { feature: "life_completion" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  try {
    const command = createLifeCommandPayload(body);
    const result = await executeLifeCommand(command, serviceDeps({ userId, scopeReads: true }));
    return NextResponse.json(result, { status: command.action === "create" ? 201 : 200 });
  } catch (err) {
    const status = err.statusCode || 500;
    if (status >= 500) console.error("[life-commands] POST failed:", err.message);
    return NextResponse.json(
      { error: status >= 500 ? "internal_error" : "validation_error", ...(status < 500 ? { message: err.message } : {}) },
      { status },
    );
  }
}

export const dynamic = "force-dynamic";
