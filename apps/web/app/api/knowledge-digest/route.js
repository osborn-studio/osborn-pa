// app/api/knowledge-digest/route.js — Weekly knowledge digest via Telegram
// GET /api/knowledge-digest?secret=CRON_SECRET
// Triggered by Vercel cron every Sunday 20:00 CST (12:00 UTC)

import { NextResponse } from "next/server";
import { getWeeklyStats } from "../lib/knowledge/supabase.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";

export async function GET(request) {
  // Auth (fail-closed): Vercel cron sends CRON_SECRET (query or bearer);
  // the private INTEGRATION_TOKEN is accepted from the bearer header only —
  // privileged credentials must never ride in URLs.
  const { searchParams } = new URL(request.url);
  const qsSecret = searchParams.get("secret");
  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
  const cron = process.env.CRON_SECRET;
  const integ = process.env.INTEGRATION_TOKEN;
  const cronOk = Boolean(cron && (qsSecret === cron || bearer === cron));
  const integOk = Boolean(integ && bearer === integ);
  if (!cronOk && !integOk) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { userId } = await resolveUserIdOrOwner(request);
    const articles = await getWeeklyStats(buildScope({ userId }));
    if (!articles.length) {
      return NextResponse.json({ ok: true, message: "No articles this week" });
    }

    // Build tag distribution
    const tagCounts = {};
    for (const a of articles) {
      for (const tag of (a.tags || [])) {
        tagCounts[tag] = (tagCounts[tag] || 0) + 1;
      }
    }
    const topTags = Object.entries(tagCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag, count]) => `${tag}(${count})`)
      .join(", ");

    // Build message
    const lines = [
      `📚 *本周知识摘要* — ${articles.length} 篇`,
      "",
      `🏷️ 热门标签：${topTags}`,
      "",
      "📌 最近文章：",
    ];
    for (const a of articles.slice(0, 5)) {
      lines.push(`  • ${a.title || "无标题"}`);
    }

    const message = lines.join("\n");

    // Send via Telegram
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (botToken && chatId) {
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: message,
          parse_mode: "Markdown",
        }),
      });
    }

    return NextResponse.json({ ok: true, articles: articles.length, message });
  } catch (err) {
    console.error("[knowledge-digest]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
