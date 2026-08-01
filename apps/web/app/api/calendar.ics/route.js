// app/api/calendar.ics/route.js
// osbornpa.com — iCalendar 订阅端点
//
// GET /api/calendar.ics?token=<INBOX_TOKEN>[&category=<work|family|event>]
//
// 不带 category   → 合并版（OSBORN 日程，与历史端点完全兼容）
// category=work   → 仅 Work 类，建议橙色（OSBORN · Work）
// category=family → 仅 Family 类，建议绿色（OSBORN · Family）
// category=event  → 仅 Event 类，建议黄色（OSBORN · Event）
//
// 详细设计：docs/osborn-pa-cloud/21_PER_CATEGORY_ICS_SUBSCRIPTIONS_DESIGN.md
//
// 外部日历订阅方式：
//   GCal：其他日历 → 通过网址添加 → URL（参考 Settings 面板的四条链接）
//   Apple：文件 → 新建日历订阅 → 同上
//   钉钉 / 飞书：日历 → 导入 → 订阅链接

import { NextResponse } from "next/server";
import { getNotion } from "../lib/notion";
import { getOwnerTimezone } from "../lib/user-settings.js";
import { DEFAULT_TIMEZONE, shiftedDateISO, addDaysToISODate } from "../../../lib/i18n/timezone.js";

const CACHE_TTL_S = 3600; // 1 小时
const ICS_UID_DOMAIN = "humaner.me"; // Keep stable to avoid duplicate events in existing calendar subscriptions.

// 四个订阅变体的完整契约。出现在 §3.2 / §3.3 的所有元数据都集中在这里，
// 便于测试断言、便于未来扩展第五种（比如 work+family 合并视图）。
export const VARIANTS = {
  all: {
    kv: "humaner:ics:cache",            // 历史 key，保持向后兼容
    name: "OSBORN 日程",
    color: "teal",
    apple: "#5DAFB8",
    file: "humaner.ics",
  },
  work: {
    kv: "humaner:ics:cache:work",
    name: "OSBORN · Work",
    color: "orange",
    apple: "#F4A03F",
    file: "humaner-work.ics",
  },
  family: {
    kv: "humaner:ics:cache:family",
    name: "OSBORN · Family",
    color: "green",
    apple: "#34A853",
    file: "humaner-family.ics",
  },
  event: {
    kv: "humaner:ics:cache:event",
    name: "OSBORN · Event",
    color: "yellow",
    apple: "#F4C430",
    file: "humaner-event.ics",
  },
};

const FILTERABLE_KEYS = Object.keys(VARIANTS).filter((k) => k !== "all");

// ── 鉴权 + 变体解析 ──────────────────────────────────────────────────────────

function auth(request) {
  // Calendar apps subscribe via URL, so this feed uses its own dedicated,
  // revocable credential. The public inbox token must not unlock private
  // calendar data, and the privileged INTEGRATION_TOKEN must never appear
  // in a URL (log/history leakage), so neither is accepted here.
  const feedToken = process.env.CALENDAR_FEED_TOKEN;
  if (!feedToken) return false;
  const { searchParams } = new URL(request.url);
  return searchParams.get("token") === feedToken;
}

/**
 * Parse the `category` query param into a variant key + config.
 * Absence → "all". Invalid → { ok:false, error, valid }.
 */
export function parseVariant(searchParams) {
  const raw = (searchParams.get("category") || "").trim().toLowerCase();
  if (!raw) return { ok: true, key: "all", config: VARIANTS.all };
  if (raw === "all") return { ok: true, key: "all", config: VARIANTS.all };
  if (Object.prototype.hasOwnProperty.call(VARIANTS, raw)) {
    return { ok: true, key: raw, config: VARIANTS[raw] };
  }
  return { ok: false, error: "invalid_category", valid: FILTERABLE_KEYS };
}

/**
 * Case-insensitive Category filter. Unknown / empty categories are
 * EXCLUDED from filtered variants but kept in the combined variant
 * so the user can never lose an event by switching to a filtered URL.
 */
export function filterByCategory(events, variantKey) {
  if (variantKey === "all") return events;
  const target = variantKey;
  return events.filter((e) => (e.category || "").trim().toLowerCase() === target);
}

// ── KV 缓存 ──────────────────────────────────────────────────────────────────

async function readKvCache(kvKey) {
  if (!process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) return null;
  try {
    const { kv } = await import("@vercel/kv");
    return await kv.get(kvKey);
  } catch {
    return null;
  }
}

async function writeKvCache(kvKey, content) {
  if (!process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) return;
  try {
    const { kv } = await import("@vercel/kv");
    await kv.set(kvKey, content, { ex: CACHE_TTL_S });
  } catch {
    /* 缓存写失败不影响响应 */
  }
}

// ── iCalendar 格式化 ─────────────────────────────────────────────────────────

function icsEscape(str) {
  return String(str || "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

// DTSTART;TZID=<user tz>:20260322T090000
function icsDateTime(date, time) {
  if (!date) return null;
  if (!time) return `${date.replace(/-/g, "")}`;
  const [h, m] = time.split(":").map((s) => s.padStart(2, "0"));
  return `${date.replace(/-/g, "")}T${h}${m}00`;
}

function buildVEvent(event, tz = DEFAULT_TIMEZONE) {
  const uid = `${event.id}@${ICS_UID_DOMAIN}`;
  const dtstart = icsDateTime(event.date, event.timeStart);
  const dtend = icsDateTime(event.date, event.timeEnd || event.timeStart);
  const now = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";

  const lines = ["BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${now}`];

  if (event.timeStart) {
    lines.push(`DTSTART;TZID=${tz}:${dtstart}`);
    lines.push(`DTEND;TZID=${tz}:${dtend}`);
  } else {
    // 全天事件 — DTEND 是纯日历日 +1，与时区无关
    lines.push(`DTSTART;VALUE=DATE:${dtstart}`);
    lines.push(`DTEND;VALUE=DATE:${addDaysToISODate(event.date, 1).replace(/-/g, "")}`);
  }

  lines.push(`SUMMARY:${icsEscape(event.title)}`);
  if (event.category) lines.push(`CATEGORIES:${icsEscape(event.category)}`);
  if (event.notes) lines.push(`DESCRIPTION:${icsEscape(event.notes)}`);
  if (event.done) lines.push("STATUS:COMPLETED");

  lines.push("END:VEVENT");
  return lines.join("\r\n");
}

/**
 * Assemble the full VCALENDAR document for a given variant. Pure: same
 * `events` + same `config` always produces the same string (modulo
 * DTSTAMP via `buildVEvent`'s `now`).
 */
export function buildIcsDocument(events, config, tz = DEFAULT_TIMEZONE) {
  const vevents = events.map((e) => buildVEvent(e, tz)).join("\r\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//osbornpa.com//Alpha 0.9//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${config.name}`,
    `X-WR-TIMEZONE:${tz}`,
    // RFC 7986 §5.9 hint (Apple honours; GCal ignores; harmless).
    `COLOR:${config.color}`,
    // Older Apple-specific extension still honoured by macOS / iOS.
    `X-APPLE-CALENDAR-COLOR:${config.apple}`,
  ];
  if (vevents) lines.push(vevents);
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}

// ── 从 Notion 拉取日程（近 30 天 + 未来 90 天）───────────────────────────────
async function fetchEvents(tz = DEFAULT_TIMEZONE) {
  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return [];

  const pastDate = shiftedDateISO(tz, -30);
  const futureDate = shiftedDateISO(tz, 90);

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

  return results
    .map((page) => {
      const p = page.properties;
      return {
        id: page.id,
        title: p.Title?.title?.[0]?.plain_text || "(无标题)",
        date: p.Date?.date?.start || null,
        timeStart: p.TimeStart?.rich_text?.[0]?.plain_text || null,
        timeEnd: p.TimeEnd?.rich_text?.[0]?.plain_text || null,
        category: p.Category?.select?.name || "",
        done: p.Done?.checkbox || false,
        notes: p.Notes?.rich_text?.[0]?.plain_text || "",
      };
    })
    .filter((e) => e.date);
}

// ── GET ──────────────────────────────────────────────────────────────────────
export async function GET(request) {
  if (!auth(request)) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const variant = parseVariant(searchParams);
  if (!variant.ok) {
    return NextResponse.json(
      {
        error: variant.error,
        message: `category must be one of: ${variant.valid.join(", ")} (or omit for combined)`,
        valid: variant.valid,
      },
      { status: 400 },
    );
  }

  const { key, config } = variant;

  // 先读缓存
  const cached = await readKvCache(config.kv);
  if (cached) {
    return new NextResponse(cached, {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": `attachment; filename=${config.file}`,
        "Cache-Control": "public, max-age=3600",
        "X-Cache": "HIT",
        "X-Variant": key,
      },
    });
  }

  // 缓存未命中，从 Notion 拉取
  try {
    const tz = await getOwnerTimezone();
    const events = await fetchEvents(tz);
    const filtered = filterByCategory(events, key);
    const icsContent = buildIcsDocument(filtered, config, tz);

    await writeKvCache(config.kv, icsContent);

    return new NextResponse(icsContent, {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": `attachment; filename=${config.file}`,
        "Cache-Control": "public, max-age=3600",
        "X-Cache": "MISS",
        "X-Variant": key,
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
