// app/api/knowledge-digest/route.js — Weekly knowledge digest via Telegram
// GET /api/knowledge-digest?secret=CRON_SECRET
// Triggered by Vercel cron every Sunday 20:00 CST (12:00 UTC)
// Acts for resolveUserOrReject's user (the cron secret and the private bearer resolve to the owner);
// 401 when nothing resolves, 409 on a session/credential conflict — no owner fallback (P0-b2).

import { NextResponse } from "next/server";
import { getWeeklyStats } from "../lib/knowledge/supabase.js";
import { resolveUserOrReject, rejectResolution, buildScope } from "../lib/auth/resolve-user.js";
import { telegramDestination } from "../lib/channel-binding.js";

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

  const resolved = await resolveUserOrReject(request);
  const refused = rejectResolution(resolved);
  if (refused) return refused;
  const { userId } = resolved;

  try {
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

    // Deliver only to the user's verified Telegram binding (second-user design §3.4, I6). The
    // TELEGRAM_CHAT_ID env fallback applies to the owner only, and only while the owner has no
    // binding row; a non-owner without a verified binding is skipped and counted, never sent to
    // the owner's chat.
    let destination = null;
    try {
      destination = await telegramDestination(userId, process.env);
    } catch {
      console.warn("[knowledge-digest] skipped=1 reason=binding_unavailable");
      return NextResponse.json({ ok: true, articles: articles.length, skipped: "binding_unavailable" });
    }
    if (!destination) {
      console.warn("[knowledge-digest] skipped=1 reason=no_channel_binding");
      return NextResponse.json({ ok: true, articles: articles.length, skipped: "no_channel_binding" });
    }

    // Send via Telegram
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (botToken) {
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: destination.chatId,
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
