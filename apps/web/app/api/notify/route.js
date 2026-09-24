// app/api/notify/route.js
// osbornpa.com Alpha 0.9 — Telegram 早晚推送
//
// POST /api/notify?type=morning   早 8:00 推送（今日一件事 + 日程）
// POST /api/notify?type=evening   晚 21:00 推送（完成情况摘要）
//
// 认证：CRON_SECRET（Vercel Cron 自动注入 Authorization: Bearer <CRON_SECRET>）
// 环境变量：
//   TELEGRAM_BOT_TOKEN  — 机器人 token（格式 123456:ABC-DEF...）
//   TELEGRAM_CHAT_ID    — 推送目标 chat_id（正数=私聊, 负数=群组）

import { NextResponse } from "next/server";
import { cronAuth, getNotion, shanghaiToday } from "../lib/notion";
import { sendTelegram } from "../lib/telegram";

// ── 拉取今日目标（Goals DB）───────────────────────────────────────────────────
async function fetchTodayGoals() {
  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return { topGoal: null, undone: [], doneCount: 0, totalCount: 0 };

  try {
    const res = await n.client.databases.query({
      database_id: n.dbId,
      filter: {
        and: [
          { property: "Column", select: { equals: "today" } },
          { property: "Archived", checkbox: { equals: false } },
        ],
      },
      sorts: [{ timestamp: "created_time", direction: "ascending" }],
    });

    const goals = res.results.map(p => ({
      text:     p.properties.Name?.title?.[0]?.plain_text || "",
      done:     p.properties.Done?.checkbox || false,
      archived: p.properties.Archived?.checkbox || false,
    })).filter(g => !g.archived);

    const undone     = goals.filter(g => !g.done);
    const doneCount  = goals.filter(g => g.done).length;
    const totalCount = goals.length;
    const topGoal    = undone[0]?.text || null;

    return { topGoal, undone, doneCount, totalCount };
  } catch (err) {
    console.error("[notify] 拉取目标失败:", err.message);
    return { topGoal: null, undone: [], doneCount: 0, totalCount: 0 };
  }
}

// ── 拉取明日目标 ─────────────────────────────────────────────────────────────
async function fetchTomorrowGoals() {
  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return [];

  try {
    const res = await n.client.databases.query({
      database_id: n.dbId,
      filter: {
        and: [
          { property: "Column", select: { equals: "tomorrow" } },
          { property: "Done",   checkbox: { equals: false } },
          { property: "Archived", checkbox: { equals: false } },
        ],
      },
      sorts: [{ timestamp: "created_time", direction: "ascending" }],
    });

    return res.results.map(p => ({
      text: p.properties.Name?.title?.[0]?.plain_text || "",
    }));
  } catch (err) {
    console.error("[notify] 拉取明日目标失败:", err.message);
    return [];
  }
}

// ── 拉取今日日程 ─────────────────────────────────────────────────────────────
async function fetchTodaySchedule() {
  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return [];

  try {
    const res = await n.client.databases.query({
      database_id: n.dbId,
      filter: { property: "Date", date: { equals: shanghaiToday() } },
      sorts:  [{ property: "TimeStart", direction: "ascending" }],
    });

    return res.results.map(p => ({
      title:     p.properties.Title?.title?.[0]?.plain_text || "",
      timeStart: p.properties.TimeStart?.rich_text?.[0]?.plain_text || null,
      timeEnd:   p.properties.TimeEnd?.rich_text?.[0]?.plain_text   || null,
      category:  p.properties.Category?.select?.name || "Work",
      done:      p.properties.Done?.checkbox || false,
    }));
  } catch (err) {
    console.error("[notify] 拉取日程失败:", err.message);
    return [];
  }
}

// ── 格式化早安消息 ────────────────────────────────────────────────────────────
function buildMorningMsg(topGoal, undone, doneCount, totalCount, schedule, tomorrowGoals) {
  const today = shanghaiToday();
  const lines = [`🌅 <b>早安，新的一天</b>`, `<i>${today}</i>`, ""];

  // 今日一件事
  if (topGoal) {
    lines.push(`🎯 <b>今日一件事</b>`, topGoal, "");
  } else {
    lines.push(`✅ 今日目标已全部完成！`, "");
  }

  // 今日目标全貌
  if (undone.length > 1) {
    lines.push(`📋 <b>今日目标</b>（${undone.length} 待办 / ${doneCount} 已完成）`);
    undone.forEach(g => lines.push(`  ⬜ ${g.text}`));
    lines.push("");
  }

  // 今日日程
  if (schedule.length > 0) {
    lines.push(`📅 <b>今日日程</b>`);
    schedule.forEach(ev => {
      const time = ev.timeStart ? `${ev.timeStart}${ev.timeEnd ? "–" + ev.timeEnd : ""}` : "全天";
      const icon = ev.category === "Work" ? "💼" : ev.category === "Family" ? "🏠" : "📌";
      lines.push(`${icon} ${time}  ${ev.title}`);
    });
    lines.push("");
  } else {
    lines.push("今日暂无日程", "");
  }

  // 明日目标
  if (tomorrowGoals.length > 0) {
    lines.push(`🌅 <b>明日目标</b>（${tomorrowGoals.length} 项）`);
    tomorrowGoals.slice(0, 5).forEach(g => lines.push(`  ⬜ ${g.text}`));
    if (tomorrowGoals.length > 5) lines.push(`  …还有 ${tomorrowGoals.length - 5} 项`);
    lines.push("");
  }

  lines.push("今天也加油💪");
  return lines.join("\n");
}

// ── 格式化晚安消息 ────────────────────────────────────────────────────────────
function buildEveningMsg(doneCount, totalCount, schedule) {
  const rate = totalCount > 0 ? Math.round(doneCount / totalCount * 100) : 0;
  const emoji = rate >= 80 ? "🎉" : rate >= 50 ? "💪" : "🌙";
  const today = shanghaiToday();
  const lines = [`${emoji} <b>晚安，今日复盘</b>`, `<i>${today}</i>`, ""];

  if (totalCount > 0) {
    lines.push(`📊 今日目标完成率：<b>${rate}%</b>（${doneCount}/${totalCount}）`, "");
  } else {
    lines.push("今日未设目标", "");
  }

  const undone = schedule.filter(ev => !ev.done);
  if (undone.length > 0) {
    lines.push(`⏳ 未完成的日程（${undone.length}项）：`);
    undone.forEach(ev => {
      const time = ev.timeStart ? ev.timeStart : "全天";
      lines.push(`• ${time} ${ev.title}`);
    });
    lines.push("");
  }

  lines.push("休息好，明天继续 🌙");
  return lines.join("\n");
}

// ── POST handler ──────────────────────────────────────────────────────────────
export async function POST(request) {
  if (!cronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const type = searchParams.get("type");

  if (type === "morning") {
    const [{ topGoal, undone, doneCount, totalCount }, schedule, tomorrowGoals] = await Promise.all([
      fetchTodayGoals(),
      fetchTodaySchedule(),
      fetchTomorrowGoals(),
    ]);
    const msg = buildMorningMsg(topGoal, undone, doneCount, totalCount, schedule, tomorrowGoals);
    const ok  = await sendTelegram(msg);
    return NextResponse.json({ ok, type: "morning", scheduleCount: schedule.length });
  }

  if (type === "evening") {
    const [{ doneCount, totalCount }, schedule] = await Promise.all([
      fetchTodayGoals(),
      fetchTodaySchedule(),
    ]);
    const msg = buildEveningMsg(doneCount, totalCount, schedule);
    const ok  = await sendTelegram(msg);
    return NextResponse.json({ ok, type: "evening", doneCount, totalCount });
  }

  return NextResponse.json(
    { error: "type 参数必须是 morning 或 evening" },
    { status: 400 }
  );
}

// Vercel cron invokes GET; retain the same CRON_SECRET authentication as POST.
export async function GET(request) {
  if (!cronAuth(request)) return NextResponse.json({error:'Unauthorized'},{status:401});
  if (process.env.NOTIFY_CRON_ENABLED !== 'on') return NextResponse.json({ok:true,status:'disabled'});
  return POST(request);
}
