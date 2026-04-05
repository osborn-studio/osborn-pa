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
import { auth, getNotion, shanghaiToday, validateSchema, unauthorized, notionUnavailable } from "../lib/notion";

const REQUIRED_SCHEMA = {
  Name:       "title",
  Column:     "select",
  Done:       "checkbox",
  DoneAt:     "date",
  Archived:   "checkbox",
  ArchivedAt: "date",
  Source:     "select",
  Note:       "rich_text",
  Status:     "select",
  Color:      "select",
};

// Alpha 0.9: 全部 8 列（修复 Bug #0：原来只有 4 列）
const VALID_COLUMNS = ["today", "tomorrow", "this_week", "next_week", "this_month", "next_month", "this_year", "lifetime"];

// ── Notion 属性 → JS 对象 ─────────────────────────────────────────────────────
function mapPage(page) {
  const p = page.properties;
  return {
    id:         page.id,
    text:       p.Name?.title?.[0]?.plain_text || "",
    column:     p.Column?.select?.name || "today",
    done:       p.Done?.checkbox || false,
    doneAt:     p.DoneAt?.date?.start || null,
    archived:   p.Archived?.checkbox || false,
    archivedAt: p.ArchivedAt?.date?.start || null,
    source:     p.Source?.select?.name || "manual",
    note:       p.Note?.rich_text?.[0]?.plain_text || "",
    status:     p.Status?.select?.name || "todo",
    color:      p.Color?.select?.name || null,
    createdAt:  page.created_time?.slice(0, 10) || shanghaiToday(),
  };
}

// ── JS 对象 → Notion 属性（仅传入字段）─────────────────────────────────────────
function buildProperties(fields) {
  const props = {};
  if (fields.text !== undefined)
    props.Name = { title: [{ text: { content: fields.text } }] };
  if (fields.column !== undefined)
    props.Column = { select: { name: fields.column } };
  if (fields.done !== undefined)
    props.Done = { checkbox: fields.done };
  if (fields.doneAt !== undefined)
    props.DoneAt = fields.doneAt ? { date: { start: fields.doneAt } } : { date: null };
  if (fields.archived !== undefined)
    props.Archived = { checkbox: fields.archived };
  if (fields.archivedAt !== undefined)
    props.ArchivedAt = fields.archivedAt ? { date: { start: fields.archivedAt } } : { date: null };
  if (fields.source !== undefined)
    props.Source = { select: { name: fields.source } };
  if (fields.note !== undefined)
    props.Note = { rich_text: fields.note ? [{ text: { content: fields.note } }] : [] };
  if (fields.status !== undefined)
    props.Status = fields.status ? { select: { name: fields.status } } : { select: null };
  if (fields.color !== undefined)
    props.Color = fields.color ? { select: { name: fields.color } } : { select: null };
  return props;
}

// ── GET — 拉取所有目标 ─────────────────────────────────────────────────────────
export async function GET(request) {
  if (!auth(request)) return unauthorized();

  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return notionUnavailable("Notion 未配置，请检查环境变量");

  const missing = await validateSchema(n.client, n.dbId, REQUIRED_SCHEMA);
  if (missing.length > 0) {
    console.error("[notion-goals] schema invalid:", missing);
    return NextResponse.json(
      { error: "notion_schema_invalid", message: `Notion 数据库字段不匹配: ${missing.join(", ")}` },
      { status: 503 }
    );
  }

  try {
    const pages = [];
    let cursor = undefined;
    do {
      const res = await n.client.databases.query({
        database_id: n.dbId,
        start_cursor: cursor,
        page_size: 100,
        sorts: [{ timestamp: "created_time", direction: "ascending" }],
      });
      pages.push(...res.results);
      cursor = res.has_more ? res.next_cursor : undefined;
    } while (cursor);

    return NextResponse.json(pages.map(mapPage));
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

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  const { text, column = "today", source = "manual", note = "", status = "todo", color = null } = body;
  if (!text?.trim()) {
    return NextResponse.json({ error: "validation_error", message: "目标内容不能为空" }, { status: 400 });
  }
  if (!VALID_COLUMNS.includes(column)) {
    return NextResponse.json(
      { error: "validation_error", message: `column 必须是 ${VALID_COLUMNS.join("/")} 之一` },
      { status: 400 }
    );
  }

  async function createWithRetry() {
    try {
      return await n.client.pages.create({
        parent: { database_id: n.dbId },
        properties: buildProperties({ text: text.trim(), column, source, note, status, color }),
      });
    } catch (err) {
      if (err.status === 429) {
        await new Promise(r => setTimeout(r, 1000));
        return await n.client.pages.create({
          parent: { database_id: n.dbId },
          properties: buildProperties({ text: text.trim(), column, source, note, status, color }),
        });
      }
      throw err;
    }
  }

  try {
    const page = await createWithRetry();
    return NextResponse.json(mapPage(page), { status: 201 });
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

  const { searchParams } = new URL(request.url);
  const pageId = searchParams.get("id");
  if (!pageId) {
    return NextResponse.json({ error: "validation_error", message: "缺少 id 参数" }, { status: 400 });
  }

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  // column 验证
  if (body.column !== undefined && !VALID_COLUMNS.includes(body.column)) {
    return NextResponse.json(
      { error: "validation_error", message: `column 必须是 ${VALID_COLUMNS.join("/")} 之一` },
      { status: 400 }
    );
  }

  // done=true → 自动填 doneAt；done=false → 清空 doneAt（Bug fix：之前未清空）
  if (body.done === true && body.doneAt === undefined) {
    body.doneAt = shanghaiToday();
  }
  if (body.done === false && body.doneAt === undefined) {
    body.doneAt = null;
  }

  const props = buildProperties(body);
  if (Object.keys(props).length === 0) {
    return NextResponse.json({ error: "validation_error", message: "没有可更新的字段" }, { status: 400 });
  }

  try {
    const page = await n.client.pages.update({ page_id: pageId, properties: props });
    return NextResponse.json(mapPage(page));
  } catch (err) {
    console.error("[notion-goals] PATCH error:", err.message, "pageId:", pageId);
    if (err.status === 404) {
      return NextResponse.json({ error: "not_found", message: "目标不存在" }, { status: 404 });
    }
    return notionUnavailable("更新失败，请重试");
  }
}
