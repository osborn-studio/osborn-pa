// app/api/auto-shift/route.js
// osbornpa.com Alpha 0.9 — 目标自动顺延 Cron Endpoint
//
// 单一 POST /api/auto-shift 每日触发（上海时间 00:00 = UTC 16:00 前一天），
// 内部按上海时间星期/日期决定执行哪些迁移：
//
// ┌─ 每天 ──────────────────────────────────────────────────────┐
// │  tomorrow → today                                           │
// ├─ 周一（每周第一天）─────────────────────────────────────────┤
// │  this_week（上周遗留）→ today                               │
// │  next_week → this_week                                      │
// ├─ 每月 1 日 ────────────────────────────────────────────────┤
// │  this_month（上月遗留）→ this_week                          │
// │  next_month → this_month                                    │
// └─────────────────────────────────────────────────────────────┘
//
// 流向永远向前，绝不回退。
// 认证：Authorization: Bearer <CRON_SECRET>（Vercel cron 自动附加）

import { NextResponse } from "next/server";
import { cronAuth, getNotion, shanghaiToday } from "../lib/notion";
import { getOwnerTimezone } from "../lib/user-settings.js";
import { localDateISO, localWeekday } from "../../../lib/i18n/timezone.js";

const SLEEP_MS = 350; // Notion 免费版 3 req/s 限流缓冲

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ── 查询指定列的未完成目标 ────────────────────────────────────────────────────
async function queryByColumn(client, dbId, column) {
  const results = [];
  let cursor = undefined;
  do {
    const res = await client.databases.query({
      database_id: dbId,
      filter: {
        and: [
          { property: "Column", select: { equals: column } },
          { property: "Done",   checkbox: { equals: false } },
          { property: "Archived", checkbox: { equals: false } },
        ],
      },
      start_cursor: cursor,
      page_size: 100,
    });
    results.push(...res.results);
    cursor = res.has_more ? res.next_cursor : undefined;
  } while (cursor);
  return results;
}

// ── 批量 PATCH column → targetColumn ─────────────────────────────────────────
async function shiftGoals(client, goals, targetColumn) {
  let shifted = 0;
  for (const goal of goals) {
    try {
      await client.pages.update({
        page_id: goal.id,
        properties: { Column: { select: { name: targetColumn } } },
      });
      shifted++;
    } catch (err) {
      console.error(`[auto-shift] PATCH failed for ${goal.id}:`, err.message);
    }
    if (shifted < goals.length) await sleep(SLEEP_MS);
  }
  return shifted;
}

// ── 当前用户时区的今日信息 ───────────────────────────────────────────────────
function localInfo(tz) {
  const now = new Date();
  const dateStr = localDateISO(tz, now);
  const weekday = localWeekday(tz, now); // 0=日, 1=一
  const dayOfMonth = parseInt(dateStr.split("-")[2], 10);
  return { dateStr, weekday, dayOfMonth };
}

// ── POST ─────────────────────────────────────────────────────────────────────
export async function POST(request) {
  if (!cronAuth(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) {
    return NextResponse.json({ error: "notion_unavailable", message: "NOTION_GOALS_DATABASE_ID 未配置" }, { status: 503 });
  }

  const { dateStr, weekday, dayOfMonth } = localInfo(await getOwnerTimezone());
  const isMonday = weekday === 1;  // 周一 = 每周第一天
  const isFirstOfMonth = dayOfMonth === 1;

  const summary = { date: dateStr, weekday, shifted: {} };

  try {
    // ── 每天：tomorrow → today ──────────────────────────────────────────────
    const tomorrowGoals = await queryByColumn(n.client, n.dbId, "tomorrow");
    summary.shifted.tomorrow_to_today = await shiftGoals(n.client, tomorrowGoals, "today");

    // ── 周一：新的一周开始 ──────────────────────────────────────────────────
    if (isMonday) {
      // 上周遗留的 this_week 目标 → today（新一周立即可见）
      const thisWeekGoals = await queryByColumn(n.client, n.dbId, "this_week");
      summary.shifted.this_week_to_today = await shiftGoals(n.client, thisWeekGoals, "today");

      // next_week → this_week（下周的变成本周的）
      const nextWeekGoals = await queryByColumn(n.client, n.dbId, "next_week");
      summary.shifted.next_week_to_this_week = await shiftGoals(n.client, nextWeekGoals, "this_week");
    }

    // ── 每月 1 日：新的月份开始 ─────────────────────────────────────────────
    if (isFirstOfMonth) {
      // 上月遗留的 this_month 目标 → this_week（级联到周级别）
      const thisMonthGoals = await queryByColumn(n.client, n.dbId, "this_month");
      summary.shifted.this_month_to_this_week = await shiftGoals(n.client, thisMonthGoals, "this_week");

      // next_month → this_month（下月的变成本月的）
      const nextMonthGoals = await queryByColumn(n.client, n.dbId, "next_month");
      summary.shifted.next_month_to_this_month = await shiftGoals(n.client, nextMonthGoals, "this_month");
    }

    // ── 注意：如果 1 号恰好也是周一，两组规则都会触发 ────────────────────────
    // 级联顺序：this_month→this_week 先执行，然后 this_week→today 已在上面执行
    // 但 this_month→this_week 的结果不会被同一次 this_week→today 捕获
    // （因为 this_week→today 先执行了），这些目标会在下周一推到 today
    // 这是有意为之：避免月初一次性把所有目标堆到 today

    console.log("[auto-shift] success:", JSON.stringify(summary));
    return NextResponse.json({ ok: true, ...summary });

  } catch (err) {
    console.error("[auto-shift] error:", err.message, { date: dateStr });
    return NextResponse.json(
      { error: "auto_shift_failed", message: err.message, date: dateStr },
      { status: 503 }
    );
  }
}
