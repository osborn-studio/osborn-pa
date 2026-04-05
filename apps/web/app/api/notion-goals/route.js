// app/api/notion-goals/route.js
// humaner.me Alpha 0.9 — Notion Goals API
//
// GET  /api/notion-goals           — 返回所有目标（含已归档）
// POST /api/notion-goals           — 新增目标
// PATCH /api/notion-goals?id=xxx   — 部分更新目标
//
// 认证：所有请求需带 Authorization: Bearer <INBOX_TOKEN>
// Notion Schema 字段：
//   Name(title), Column(select), Done(checkbox), DoneAt(date),
//   Archived(checkbox), ArchivedAt(date), Source(select), Note(rich_text),
//   Status(select), Color(select)

import { NextResponse } from "next/server";
import { auth, getNotion, validateSchema, unauthorized, notionUnavailable } from "../lib/notion";
import { createGoalPatchPayload, createGoalPayload } from "@osborn-pa/sdk";
import { GOALS_REQUIRED_SCHEMA } from "../lib/repositories/notion-goals.js";
import { createGoalService } from "../lib/runtime/composition.js";

// ── GET — 拉取所有目标 ─────────────────────────────────────────────────────────
export async function GET(request) {
  if (!auth(request)) return unauthorized();

  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return notionUnavailable("Notion 未配置，请检查环境变量");
  const service = createGoalService();

  const missing = await validateSchema(n.client, n.dbId, GOALS_REQUIRED_SCHEMA);
  if (missing.length > 0) {
    console.error("[notion-goals] schema invalid:", missing);
    return NextResponse.json(
      { error: "notion_schema_invalid", message: `Notion 数据库字段不匹配: ${missing.join(", ")}` },
      { status: 503 }
    );
  }

  try {
    return NextResponse.json(await service.list());
  } catch (err) {
    console.error("[notion-goals] GET error:", err.message);
    if (err.status === 401) {
      return NextResponse.json({ error: "notion_unauthorized", message: "Notion token 无效" }, { status: 401 });
    }
    return notionUnavailable();
  }
}

// ── POST — 新增目标 ────────────────────────────────────────────────────────────
export async function POST(request) {
  if (!auth(request)) return unauthorized();

  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return notionUnavailable("Notion 未配置，请检查环境变量");
  const service = createGoalService();

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  let payload;
  try {
    payload = createGoalPayload(body);
  } catch (err) {
    return NextResponse.json({ error: "validation_error", message: err.message }, { status: 400 });
  }

  try {
    return NextResponse.json(await service.create(payload), { status: 201 });
  } catch (err) {
    console.error("[notion-goals] POST error:", err.message);
    return notionUnavailable("保存失败，请重试");
  }
}

// ── PATCH — 更新目标（部分更新）─────────────────────────────────────────────────
// id 通过 query param 传递：PATCH /api/notion-goals?id=notion-page-id
export async function PATCH(request) {
  if (!auth(request)) return unauthorized();

  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return notionUnavailable("Notion 未配置，请检查环境变量");
  const service = createGoalService();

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
    payload = createGoalPatchPayload(body);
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
    console.error("[notion-goals] PATCH error:", err.message, "pageId:", pageId);
    if (err.status === 404) {
      return NextResponse.json({ error: "not_found", message: "目标不存在" }, { status: 404 });
    }
    return notionUnavailable("更新失败，请重试");
  }
}
