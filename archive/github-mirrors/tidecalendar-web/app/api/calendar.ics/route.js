// app/api/calendar.ics/route.js
// humaner.me Alpha 0.9 — iCalendar 订阅端点（EUREKA：让 GCal/Apple/钉钉订阅我）
//
// GET /api/calendar.ics?token=<INBOX_TOKEN>
//   → 返回 text/calendar 格式，包含近 30 天 + 未来 90 天的所有日程
//   → 缓存 1 小时（Vercel KV），避免每次订阅刷新都打 Notion API
//
// 外部日历订阅方式：
//   GCal：其他日历 → 通过网址添加 → https://humaner.me/api/calendar.ics?token=xxx
//   Apple：文件 → 新建日历订阅 → 同上 URL
//   钉钉：日历 → 导入 → 订阅链接

import { NextResponse } from "next/server";
import { getNotion } from "../lib/notion";

const CACHE_KEY = "humaner:ics:cache";
const CACHE_TTL_S = 3600; // 1 小时

// ── token 鉴权（query param，因为日历客户端不支持自定义 header）────────────
function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const { searchParams } = new URL(request.url);
  return searchParams.get("token") === token;
}

// ── 从 Vercel KV 读缓存 ───────────────────────────────────────────────────────
async function readKvCache() {
  if (!process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) return null;
  try {
    const { kv } = await import("@vercel/kv");
    return await kv.get(CACHE_KEY);
  } catch { return null; }
}

async function writeKvCache(content) {
  if (!process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) return;
  try {
    const { kv } = await import("@vercel/kv");
    await kv.set(CACHE_KEY, content, { ex: CACHE_TTL_S });
  } catch { /* 缓存写失败不影响响应 */ }
}

// ── iCalendar 格式化工具 ──────────────────────────────────────────────────────
function icsEscape(str) {
  return String(str || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

// DTSTART;TZID=Asia/Shanghai:20260322T090000
function icsDateTime(date, time) {
  if (!date) return null;
  if (!time) return `${date.replace(/-/g, "")}`;
  const [h, m] = time.split(":").map(s => s.padStart(2, "0"));
  return `${date.replace(/-/g, "")}T${h}${m}00`;
}

function buildVEvent(event) {
  const uid = `${event.id}@humaner.me`;
  const dtstart = icsDateTime(event.date, event.timeStart);
  const dtend = icsDateTime(event.date, event.timeEnd || event.timeStart);
  const now = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";

  const lines = ["BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${now}`];

  if (event.timeStart) {
    lines.push(`DTSTART;TZID=Asia/Shanghai:${dtstart}`);
    lines.push(`DTEND;TZID=Asia/Shanghai:${dtend}`);
  } else {
    // 全天事件
    lines.push(`DTSTART;VALUE=DATE:${dtstart}`);
    // 全天事件结束日 = 当天（DTEND 是不含的次日，RFC 5545）
    const endDate = new Date(event.date + "T00:00:00+08:00");
    endDate.setDate(endDate.getDate() + 1);
    lines.push(`DTEND;VALUE=DATE:${endDate.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }).replace(/-/g, "")}`);
  }

  lines.push(`SUMMARY:${icsEscape(event.title)}`);
  if (event.category) lines.push(`CATEGORIES:${icsEscape(event.category)}`);
  if (event.notes) lines.push(`DESCRIPTION:${icsEscape(event.notes)}`);
  if (event.done) lines.push("STATUS:COMPLETED");

  lines.push("END:VEVENT");
  return lines.join("\r\n");
}

// ── 从 Notion 拉取日程（近30天 + 未来90天）──────────────────────────────────
async function fetchEvents() {
  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return [];

  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const past = new Date(); past.setDate(past.getDate() - 30);
  const future = new Date(); future.setDate(future.getDate() + 90);
  const pastDate = past.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const futureDate = future.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });

  const results = [];
  let cursor = undefined;
  do {
    const res = await n.client.databases.query({
      database_id: n.dbId,
      filter: {
        and: [
          { property: "Date", date: { on_or_after: pastDate } },
          { property: "Date", date: { on_or_before: futureDate } },
        ],
      },
      sorts: [{ property: "Date", direction: "ascending" }],
      start_cursor: cursor,
      page_size: 100,
    });
    results.push(...res.results);
    cursor = res.has_more ? res.next_cursor : undefined;
  } while (cursor);

  return results.map(page => {
    const p = page.properties;
    return {
      id:        page.id,
      title:     p.Title?.title?.[0]?.plain_text || "(无标题)",
      date:      p.Date?.date?.start || null,
      timeStart: p.TimeStart?.rich_text?.[0]?.plain_text || null,
      timeEnd:   p.TimeEnd?.rich_text?.[0]?.plain_text || null,
      category:  p.Category?.select?.name || "",
      done:      p.Done?.checkbox || false,
      notes:     p.Notes?.rich_text?.[0]?.plain_text || "",
    };
  }).filter(e => e.date); // 过滤掉无日期的条目
}

// ── GET ──────────────────────────────────────────────────────────────────────
export async function GET(request) {
  if (!auth(request)) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // 先读缓存
  const cached = await readKvCache();
  if (cached) {
    return new NextResponse(cached, {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": "attachment; filename=humaner.ics",
        "Cache-Control": "public, max-age=3600",
        "X-Cache": "HIT",
      },
    });
  }

  // 缓存未命中，从 Notion 拉取
  try {
    const events = await fetchEvents();

    const vevents = events.map(buildVEvent).join("\r\n");
    const icsContent = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//humaner.me//Alpha 0.9//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:OSBORN 日程",
      "X-WR-TIMEZONE:Asia/Shanghai",
      vevents,
      "END:VCALENDAR",
    ].join("\r\n");

    await writeKvCache(icsContent);

    return new NextResponse(icsContent, {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": "attachment; filename=humaner.ics",
        "Cache-Control": "public, max-age=3600",
        "X-Cache": "MISS",
      },
    });
  } catch (err) {
    console.error("[calendar.ics] Notion error:", err.message);
    return new NextResponse("Service temporarily unavailable", {
      status: 503,
      headers: { "Retry-After": "60" },
    });
  }
}
