// app/api/life/links/route.js
// Life OS link API: goal <-> schedule event contracts.
//
// POST /api/life/links
//   operation=link_goal_to_event creates a schedule event from a canonical goal.
//
// Authentication: Authorization: Bearer <INBOX_TOKEN>

import { NextResponse } from "next/server";
import { createLifeLinkPayload } from "@osborn-pa/sdk";
import { adminGate, getNotion, validateSchema, unauthorized, notionUnavailable } from "../../lib/notion";
import { GOALS_REQUIRED_SCHEMA } from "../../lib/repositories/notion-goals.js";
import { SCHEDULE_REQUIRED_SCHEMA } from "../../lib/repositories/notion-schedule.js";
import { createLifeLinkService } from "../../lib/runtime/composition.js";
import { linkCanonicalGoalToEvent, removeCanonicalLinkedEvents } from "../../lib/services/canonical-life-links.js";
import { resolveAuthorizedUser } from "../../lib/auth/resolve-user.js";
import { isCanonicalEnabled } from "../_canonical-flag.js";

async function validateLifeOsDatabases() {
  const goals = getNotion("NOTION_GOALS_DATABASE_ID");
  const schedule = getNotion("NOTION_SCHEDULE_DATABASE_ID");

  if (!goals || !schedule) {
    return {
      ok: false,
      response: notionUnavailable("Life OS Notion 数据库未配置，请检查 Goals 与 Schedule 环境变量"),
    };
  }

  const [missingGoals, missingSchedule] = await Promise.all([
    validateSchema(goals.client, goals.dbId, GOALS_REQUIRED_SCHEMA),
    validateSchema(schedule.client, schedule.dbId, SCHEDULE_REQUIRED_SCHEMA),
  ]);

  const missing = [
    ...missingGoals.map((item) => `Goals.${item}`),
    ...missingSchedule.map((item) => `Schedule.${item}`),
  ];

  if (missing.length > 0) {
    console.error("[life-links] schema invalid:", missing);
    return {
      ok: false,
      response: NextResponse.json(
        { error: "notion_schema_invalid", message: `Life OS 数据库字段不匹配: ${missing.join(", ")}` },
        { status: 503 }
      ),
    };
  }

  return { ok: true };
}

export async function POST(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  let payload;
  try {
    payload = createLifeLinkPayload(body);
  } catch (err) {
    return NextResponse.json({ error: "validation_error", message: err.message }, { status: 400 });
  }

  if (isCanonicalEnabled()) {
    try {
      const { userId } = await resolveAuthorizedUser(request);
      if (!userId) return unauthorized();
      return NextResponse.json(
        await linkCanonicalGoalToEvent(payload, { userId, scopeReads: true }),
        { status: 201 },
      );
    } catch (err) {
      const status = err.statusCode || 500;
      if (status >= 500) console.error("[life-links] canonical POST error:", err.message);
      return NextResponse.json({ error: status === 404 ? "not_found" : "internal_error" }, { status });
    }
  }

  const databaseCheck = await validateLifeOsDatabases();
  if (!databaseCheck.ok) return databaseCheck.response;

  const service = createLifeLinkService();

  try {
    const result = await service.linkGoalToEvent(payload);
    if (result?.statusCode) {
      return NextResponse.json({ error: "validation_error", message: result.error }, { status: result.statusCode });
    }
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    console.error("[life-links] POST error:", err.message);
    if (err.status === 404) {
      return NextResponse.json({ error: "not_found", message: "目标不存在" }, { status: 404 });
    }
    return notionUnavailable("目标与日程关联失败，请重试");
  }
}

export async function DELETE(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);

  const { searchParams } = new URL(request.url);
  const goalId = searchParams.get("goal_id");
  if (!goalId) {
    return NextResponse.json({ error: "validation_error", message: "缺少 goal_id 参数" }, { status: 400 });
  }

  if (isCanonicalEnabled()) {
    try {
      const { userId } = await resolveAuthorizedUser(request);
      if (!userId) return unauthorized();
      return NextResponse.json(await removeCanonicalLinkedEvents(goalId, { userId, scopeReads: true }));
    } catch (err) {
      console.error("[life-links] canonical DELETE error:", err.message);
      return NextResponse.json({ error: "internal_error" }, { status: 500 });
    }
  }

  const databaseCheck = await validateLifeOsDatabases();
  if (!databaseCheck.ok) return databaseCheck.response;

  const service = createLifeLinkService();

  try {
    const result = await service.removeLinkedEventsForGoal({ goal_id: goalId });
    if (result?.statusCode) {
      return NextResponse.json({ error: "validation_error", message: result.error }, { status: result.statusCode });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[life-links] DELETE error:", err.message);
    return notionUnavailable("目标关联日程删除失败，请重试");
  }
}
