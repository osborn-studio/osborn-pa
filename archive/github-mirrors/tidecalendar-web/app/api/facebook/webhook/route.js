// app/api/facebook/webhook/route.js — Facebook Messenger Bot webhook
// Handles: text messages (URL → knowledge-save, long text → note clip)
// Docs: https://developers.facebook.com/docs/messenger-platform/webhooks

import { NextResponse } from "next/server";

const FB_VERIFY_TOKEN = () => process.env.FB_VERIFY_TOKEN || "";
const FB_PAGE_TOKEN = () => process.env.FB_PAGE_TOKEN || "";
const FB_API = "https://graph.facebook.com/v19.0";

// ── Webhook verification (GET) ──────────────────────────────────────────────
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === FB_VERIFY_TOKEN()) {
    console.log("[facebook] Webhook verified");
    return new Response(challenge, { status: 200 });
  }
  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

// ── Incoming messages (POST) ─────────────────────────────────────────────────
export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Facebook sends { object: "page", entry: [...] }
  if (body.object !== "page") {
    return NextResponse.json({ error: "Not a page event" }, { status: 404 });
  }

  // Process each entry (non-blocking — respond 200 immediately)
  const entries = body.entry || [];
  for (const entry of entries) {
    const messaging = entry.messaging || [];
    for (const event of messaging) {
      // Fire-and-forget: don't block the webhook response
      handleMessage(event).catch((err) => {
        console.error("[facebook] handleMessage error:", err.message);
      });
    }
  }

  // Must respond 200 quickly to avoid Facebook retries
  return NextResponse.json({ status: "ok" });
}

// ── Message handler ──────────────────────────────────────────────────────────
async function handleMessage(event) {
  const senderId = event.sender?.id;
  if (!senderId) return;

  // Only handle message events (not postbacks, reactions, etc.)
  const message = event.message;
  if (!message || message.is_echo) return;

  const text = message.text;
  if (!text) {
    // Attachment-only messages (images, etc.) — acknowledge
    await sendText(senderId, "📎 暂时只支持文字消息哦");
    return;
  }

  // URL detection
  const urlMatch = text.match(/https?:\/\/\S+/);
  if (urlMatch) {
    await sendText(senderId, "🔍 正在提取链接内容…");
    const result = await knowledgeSave(urlMatch[0], "url");
    if (result?.ok) {
      const status = result.status === "duplicate" ? "📎 这篇已经保存过了" : "✅ 已保存";
      const tags = (result.tags || []).join(", ");
      await sendText(
        senderId,
        `${status}\n📌 ${result.title || urlMatch[0]}\n📂 ${result.folder || ""}\n🏷️ ${tags}`
      );
    } else {
      await sendText(senderId, "❌ 链接保存失败，请稍后重试");
    }
    return;
  }

  // Long text → note clip (>80 chars, similar to Feishu/Telegram bot logic)
  if (text.length > 80) {
    const result = await knowledgeSave(text, "text");
    if (result?.ok) {
      const tags = (result.tags || []).join(", ");
      await sendText(senderId, `✅ 笔记已保存\n📌 ${result.title}\n🏷️ ${tags}`);
    } else {
      await sendText(senderId, "❌ 笔记保存失败");
    }
    return;
  }

  // Short text — echo or help
  if (text === "/help" || text === "帮助") {
    await sendText(
      senderId,
      "📖 OSBORN PA Cloud\n\n" +
        "发送链接 → 自动提取保存到知识库\n" +
        "发送长文字 → 保存为笔记\n" +
        "支持: 网页、YouTube、微信文章、X/Twitter\n\n" +
        "Powered by humaner.me"
    );
    return;
  }

  await sendText(senderId, "👋 发送链接或长文字，我帮你保存到知识库。输入 /help 查看帮助。");
}

// ── Send text message via Messenger API ──────────────────────────────────────
async function sendText(recipientId, text) {
  const pageToken = FB_PAGE_TOKEN();
  if (!pageToken) {
    console.error("[facebook] FB_PAGE_TOKEN not set");
    return;
  }

  try {
    const res = await fetch(`${FB_API}/me/messages?access_token=${pageToken}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipient: { id: recipientId },
        message: { text: text.slice(0, 2000) }, // Messenger limit is 2000 chars
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      console.error("[facebook] send error:", err.error?.message || res.status);
    }
  } catch (err) {
    console.error("[facebook] send fetch error:", err.message);
  }
}

// ── Knowledge Pipeline call ──────────────────────────────────────────────────
async function knowledgeSave(content, type) {
  try {
    const hmUrl = process.env.HUMANER_URL || process.env.NEXT_PUBLIC_BASE_URL || "https://humaner.me";
    const token = process.env.INBOX_TOKEN;
    if (!token) {
      console.error("[facebook] INBOX_TOKEN not set");
      return null;
    }

    const res = await fetch(`${hmUrl}/api/knowledge-save`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ type, content, channel: "facebook" }),
    });

    return res.ok ? await res.json() : null;
  } catch (err) {
    console.error("[facebook] knowledgeSave error:", err.message);
    return null;
  }
}
