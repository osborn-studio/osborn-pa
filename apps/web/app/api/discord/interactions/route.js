// app/api/discord/interactions/route.js — Discord Bot Interactions Endpoint
// Handles slash commands: /save <url>, /clip <text>, /unread
// Discord Interactions use Ed25519 signature verification
// Docs: https://discord.com/developers/docs/interactions/receiving-and-responding

import { NextResponse } from "next/server";
import { ownerIntegrationAuthorization } from "../../lib/auth/owner-integration.js";

// ── Ed25519 verification ──
async function verifyDiscordSignature(req) {
  const signature = req.headers.get("x-signature-ed25519");
  const timestamp = req.headers.get("x-signature-timestamp");
  const body = await req.text();

  if (!signature || !timestamp || !body) return { valid: false, body };

  const publicKey = process.env.DISCORD_PUBLIC_KEY;
  if (!publicKey) return { valid: false, body };

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToUint8Array(publicKey),
      { name: "Ed25519", namedCurve: "Ed25519" },
      false,
      ["verify"]
    );
    const isValid = await crypto.subtle.verify(
      "Ed25519",
      key,
      hexToUint8Array(signature),
      new TextEncoder().encode(timestamp + body)
    );
    return { valid: isValid, body };
  } catch {
    return { valid: false, body };
  }
}

function hexToUint8Array(hex) {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    arr[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return arr;
}

// ── Knowledge Pipeline calls ──
// Downstream calls act as the owner through the owner_integration bearer (P0-c), never INBOX_TOKEN.
async function knowledgeSave(content, type, channel) {
  const appUrl = process.env.APP_URL || "https://osbornpa.com";
  const res = await fetch(`${appUrl}/api/knowledge-save`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: ownerIntegrationAuthorization() },
    body: JSON.stringify({ type, content, channel }),
  });
  return res.json();
}

async function knowledgeStats() {
  const appUrl = process.env.APP_URL || "https://osbornpa.com";
  const res = await fetch(`${appUrl}/api/knowledge-stats`, {
    headers: { Authorization: ownerIntegrationAuthorization() },
  });
  return res.json();
}

// ── Format response ──
function reply(content, ephemeral = false) {
  return NextResponse.json({
    type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
    data: {
      content,
      flags: ephemeral ? 64 : 0, // 64 = ephemeral
    },
  });
}

function deferReply() {
  return NextResponse.json({ type: 5 }); // DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE
}

// ── Follow-up message (for deferred responses) ──
async function followUp(applicationId, interactionToken, content) {
  await fetch(`https://discord.com/api/v10/webhooks/${applicationId}/${interactionToken}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
}

// ── Slash command handler ──
async function handleCommand(interaction) {
  const { name, options } = interaction.data;
  const appId = interaction.application_id;
  const token = interaction.token;

  if (name === "save") {
    const url = options?.[0]?.value;
    if (!url) return reply("请提供一个 URL。用法: `/save <链接>`", true);

    // Defer — knowledge-save may take a few seconds
    // Process async via follow-up
    knowledgeSave(url, "url", "discord")
      .then((result) => {
        if (result?.ok) {
          if (result.status === "duplicate") {
            followUp(appId, token, `📎 已保存过: ${result.title || url}`);
          } else {
            const icon = result.status === "saved" ? "✅" : "⚠️";
            const tags = (result.tags || []).join(", ");
            followUp(appId, token, `${icon} 已保存到 ${result.folder}\n📌 ${result.title}\n🏷️ ${tags}`);
          }
        } else {
          followUp(appId, token, `❌ 保存失败: ${result?.error || "未知错误"}`);
        }
      })
      .catch((err) => followUp(appId, token, `❌ 错误: ${err.message}`));

    return deferReply();
  }

  if (name === "clip") {
    const text = options?.[0]?.value;
    if (!text) return reply("请提供要保存的文字。用法: `/clip <内容>`", true);

    knowledgeSave(text, "text", "discord")
      .then((result) => {
        if (result?.ok) {
          const tags = (result.tags || []).join(", ");
          followUp(appId, token, `✅ 笔记已保存\n📌 ${result.title}\n🏷️ ${tags}`);
        } else {
          followUp(appId, token, "❌ 笔记保存失败");
        }
      })
      .catch((err) => followUp(appId, token, `❌ 错误: ${err.message}`));

    return deferReply();
  }

  if (name === "unread") {
    const stats = await knowledgeStats();
    const recent = (stats.recent || []).map((r, i) => `${i + 1}. ${r.title}`).join("\n");
    return reply(`📚 共 ${stats.count || 0} 篇文章\n\n最近保存:\n${recent || "暂无"}`);
  }

  return reply("未知命令", true);
}

// ── Main endpoint ──
export async function POST(request) {
  // Clone request for signature verification (need raw body)
  const { valid, body } = await verifyDiscordSignature(request);

  if (!valid) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const interaction = JSON.parse(body);

  // PING verification
  if (interaction.type === 1) {
    return NextResponse.json({ type: 1 }); // PONG
  }

  // APPLICATION_COMMAND (slash command)
  if (interaction.type === 2) {
    return handleCommand(interaction);
  }

  return NextResponse.json({ type: 1 });
}
