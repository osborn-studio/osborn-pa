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
import { auth, getNotion, shanghaiToday, validateSchema, unauthorized, notionUnavailable } from "../lib/notion";

const REQUIRED_SCHEMA = {
  Title:     "title",
  Date:      "date",
  TimeStart: "rich_text",
  TimeEnd:   "rich_text",
  Category:  "select",
  Done:      "checkbox",
  Notes:     "rich_text",
};

const VALID_CATEGORIES = ["Work", "Event", "Family"];

// ── Notion 属性 → JS 对象 ─────────────────────────────────────────────────────
function mapPage(page) {
  const p = page.properties;
  return {
    id:        page.id,
    title:     p.Title?.title?.[0]?.plain_text || "",
    date:      p.Date?.date?.start || null,
    timeStart: p.TimeStart?.rich_text?.[0]?.plain_text || null,
    timeEnd:   p.TimeEnd?.rich_text?.[0]?.plain_text || null,
    category:  p.Category?.select?.name || "Work",
    done:      p.Done?.checkbox || false,
    notes:     p.Notes?.rich_text?.[0]?.plain_text || "",
    createdAt: page.created_time?.slice(0, 10) || shanghaiToday(),
  };
}

// ── JS 对象 → Notion 属性 ─────────────────────────────────────────────────────
function buildProperties(fields) {
  const props = {};
  if (fields.title !== undefined)
    props.Title = { title: [{ text: { content: fields.title } }] };
  if (fields.date !== undefined)
    props.Date = fields.date ? { date: { start: fields.date } } : { date: null };
  if (fields.timeStart !== undefined)
    props.TimeStart = { rich_text: fields.timeStart ? [{ text: { content: fields.timeStart } }] : [] };
  if (fields.timeEnd !== undefined)
    props.TimeEnd = { rich_text: fields.timeEnd ? [{ text: { content: fields.timeEnd } }] : [] };
  if (fields.category !== undefined)
    props.Category = fields.category ? { select: { name: fields.category } } : { select: null };
  if (fields.done !== undefined)
    props.Done = { checkbox: fields.done };
  if (fields.notes !== undefined)
    props.Notes = { rich_text: fields.notes ? [{ text: { content: fields.notes } }] : [] };
  return props;
}

// ── GET — 拉取日程 ────────────────────────────────────────────────────────────
// ?date=YYYY-MM-DD                    单日（默认今日）
// ?from=YYYY-MM-DD&to=YYYY-MM-DD      日期范围（周视图用）
export async function GET(request) {
  if (!auth(request)) return unauthorized();

  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置，请检查 NOTION_SCHEDULE_DATABASE_ID");

  const missing = await validateSchema(n.client, n.dbId, REQUIRED_SCHEMA);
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

  const filter = (from && to)
    ? { and: [
        { property: "Date", date: { on_or_after: from } },
        { property: "Date", date: { on_or_before: to } },
      ] }
    : { property: "Date", date: { equals: date || shanghaiToday() } };

  try {
    const res = await n.client.databases.query({
      database_id: n.dbId,
      filter,
      sorts: [
        { property: "Date",      direction: "ascending" },
        { property: "TimeStart", direction: "ascending" },
      ],
    });
    return NextResponse.json(res.results.map(mapPage));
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

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  const { title, date, timeStart = null, timeEnd = null, category = "Work", notes = "" } = body;
  if (!title?.trim()) {
    return NextResponse.json({ error: "validation_error", message: "日程标题不能为空" }, { status: 400 });
  }
  if (!date) {
    return NextResponse.json({ error: "validation_error", message: "日期不能为空" }, { status: 400 });
  }
  if (!VALID_CATEGORIES.includes(category)) {
    return NextResponse.json(
      { error: "validation_error", message: `category 必须是 ${VALID_CATEGORIES.join("/")} 之一` },
      { status: 400 }
    );
  }

  try {
    const page = await n.client.pages.create({
      parent: { database_id: n.dbId },
      properties: buildProperties({ title: title.trim(), date, timeStart, timeEnd, category, done: false, notes }),
    });
    return NextResponse.json(mapPage(page), { status: 201 });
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

  const { searchParams } = new URL(request.url);
  const pageId = searchParams.get("id");
  if (!pageId) {
    return NextResponse.json({ error: "validation_error", message: "缺少 id 参数" }, { status: 400 });
  }

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  if (body.category !== undefined && !VALID_CATEGORIES.includes(body.category)) {
    return NextResponse.json(
      { error: "validation_error", message: `category 必须是 ${VALID_CATEGORIES.join("/")} 之一` },
      { status: 400 }
    );
  }

  const props = buildProperties(body);
  if (Object.keys(props).length === 0) {
    return NextResponse.json({ error: "validation_error", message: "没有可更新的字段" }, { status: 400 });
  }

  try {
    const page = await n.client.pages.update({ page_id: pageId, properties: props });
    return NextResponse.json(mapPage(page));
  } catch (err) {
    console.error("[notion-schedule] PATCH error:", err.message, "pageId:", pageId);
    if (err.status === 404) {
      return NextResponse.json({ error: "not_found", message: "日程不存在" }, { status: 404 });
    }
    return notionUnavailable("更新失败，请重试");
  }
}
