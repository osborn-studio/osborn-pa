// app/api/notion-schedule/route.js
// humaner.me Alpha 0.9 — 原生日程 API（替代 Google Calendar）
//
// GET  /api/notion-schedule?date=YYYY-MM-DD  — 拉取指定日期的日程
// POST /api/notion-schedule                  — 新增日程
// PATCH /api/notion-schedule?id=xxx          — 更新日程（标记完成等）
//
// 认证：Authorization: Bearer <INBOX_TOKEN>
// Notion Schedule DB Schema:
//   Title(title), Date(date), TimeStart(rich_text), TimeEnd(rich_text),
//   Category(select: Work/Event/Family), Done(checkbox), Notes(rich_text)

import { NextResponse } from "next/server";
import { auth, getNotion, validateSchema, unauthorized, notionUnavailable } from "../lib/notion";
import { createSchedulePatchPayload, createSchedulePayload } from "@osborn-pa/sdk";
import { SCHEDULE_REQUIRED_SCHEMA } from "../lib/repositories/notion-schedule.js";
import { createScheduleService } from "../lib/runtime/composition.js";

// ── GET — 拉取日程 ────────────────────────────────────────────────────────────
// ?date=YYYY-MM-DD                    单日（默认今日）
// ?from=YYYY-MM-DD&to=YYYY-MM-DD      日期范围（周视图用）
export async function GET(request) {
  if (!auth(request)) return unauthorized();

  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置，请检查 NOTION_SCHEDULE_DATABASE_ID");
  const service = createScheduleService();

  const missing = await validateSchema(n.client, n.dbId, SCHEDULE_REQUIRED_SCHEMA);
  if (missing.length > 0) {
    console.error("[notion-schedule] schema invalid:", missing);
    return NextResponse.json(
      { error: "notion_schema_invalid", message: `Notion Schedule DB 字段不匹配: ${missing.join(", ")}` },
      { status: 503 }
    );
  }

  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from");
  const to   = searchParams.get("to");
  const date = searchParams.get("date");

  try {
    return NextResponse.json(await service.list({ date, from, to }));
  } catch (err) {
    console.error("[notion-schedule] GET error:", err.message);
    return notionUnavailable();
  }
}

// ── POST — 新增日程 ────────────────────────────────────────────────────────────
export async function POST(request) {
  if (!auth(request)) return unauthorized();

  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置");
  const service = createScheduleService();

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  let payload;
  try {
    payload = createSchedulePayload(body);
  } catch (err) {
    return NextResponse.json({ error: "validation_error", message: err.message }, { status: 400 });
  }

  try {
    return NextResponse.json(await service.create(payload), { status: 201 });
  } catch (err) {
    console.error("[notion-schedule] POST error:", err.message);
    return notionUnavailable("保存日程失败，请重试");
  }
}

// ── PATCH — 更新日程 ───────────────────────────────────────────────────────────
export async function PATCH(request) {
  if (!auth(request)) return unauthorized();

  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置");
  const service = createScheduleService();

  const { searchParams } = new URL(request.url);
  const pageId = searchParams.get("id");
  if (!pageId) {
    return NextResponse.json({ error: "validation_error", message: "缺少 id 参数" }, { status: 400 });
  }

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  let payload;
  try {
    payload = createSchedulePatchPayload(body);
  } catch (err) {
    return NextResponse.json({ error: "validation_error", message: err.message }, { status: 400 });
  }

  try {
    const result = await service.update(pageId, payload);
    if (result?.statusCode === 400) {
      return NextResponse.json({ error: "validation_error", message: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[notion-schedule] PATCH error:", err.message, "pageId:", pageId);
    if (err.status === 404) {
      return NextResponse.json({ error: "not_found", message: "日程不存在" }, { status: 404 });
    }
    return notionUnavailable("更新失败，请重试");
  }
}
