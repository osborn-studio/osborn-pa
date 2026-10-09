// app/api/webhook/route.js
// osbornpa.com Phase 3.0 — Telegram Webhook 接收器
//
// POST /api/webhook — Telegram Bot webhook endpoint
//
// 认证：X-Telegram-Bot-Api-Secret-Token header
// 支持：文字消息、语音消息（Whisper STT）、图片消息（GPT-4o Vision OCR）

import { NextResponse } from "next/server";
import {
  getBrainTodayMailbox,
  isBrainTodayCallback,
  parseBrainTodayCallback,
} from "../lib/brain-today.js";
import { answerTelegramCallback, sendTelegram } from "../lib/telegram";
import { transcribeVoice, recognizeImage } from "../lib/stt";
import { isSupportedDocument, parseDocument } from "../lib/knowledge/docparse.js";
import { ownerIntegrationBearer } from "../lib/auth/owner-integration.js";

export const maxDuration = 60; // Document download + parse + LLM classify needs time

// Server-to-server calls act as the owner through the owner_integration bearer (P0-c): never the
// public INBOX_TOKEN, which only ever authorizes capture and is rotated independently.
const OWNER_BEARER = () => ownerIntegrationBearer();
const WEBHOOK_SECRET = () => process.env.TELEGRAM_WEBHOOK_SECRET;

// ── Telegram webhook secret 验证 ────────────────────────────────────────────

function verifyWebhook(request) {
  const secret = WEBHOOK_SECRET();
  if (!secret) return false;
  const header = request.headers.get("x-telegram-bot-api-secret-token") || "";
  return header === secret;
}

// ── Chat 白名单（Phase 0 加固）─────────────────────────────────────────────
// Webhook secret 只证明请求来自 Telegram，不证明发消息的人是 owner。
// 陌生人给 bot 发的消息会以 owner 身份写入 goals/knowledge，必须拦掉。
// TELEGRAM_ALLOWED_CHAT_IDS（逗号分隔）优先，回退 TELEGRAM_CHAT_ID；
// 两者都未配置时放行并告警（保持旧行为，便于灰度）。

function isAllowedChat(chatId) {
  const raw = process.env.TELEGRAM_ALLOWED_CHAT_IDS || process.env.TELEGRAM_CHAT_ID || "";
  const allowed = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (allowed.length === 0) {
    console.warn("[webhook] TELEGRAM_ALLOWED_CHAT_IDS/TELEGRAM_CHAT_ID 未配置，跳过 chat 白名单检查");
    return true;
  }
  return allowed.includes(String(chatId));
}

function isAllowedTodayChat(chatId) {
  const raw = process.env.TELEGRAM_ALLOWED_CHAT_IDS || process.env.TELEGRAM_CHAT_ID || "";
  const allowed = raw.split(",").map((value) => value.trim()).filter(Boolean);
  return allowed.length > 0 && allowed.includes(String(chatId));
}

// ── 调用 /api/understand ────────────────────────────────────────────────────

async function callUnderstand(text, chatId) {
  const token = OWNER_BEARER();
  if (!token) throw new Error("OWNER_INTEGRATION_TOKEN (or INTEGRATION_TOKEN) 未配置");

  // 优先用固定域名，避免 VERCEL_URL 每次部署变化导致调用失败
  const baseUrl = process.env.APP_URL
    || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null)
    || "http://localhost:3000";

  const res = await fetch(`${baseUrl}/api/understand`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      input: text,
      input_type: "text",
      context: { chat_id: String(chatId) },
    }),
  });

  return res.json();
}

// ── 通用处理：文字 → understand → 回复 ──────────────────────────────────────

async function processText(text, chatId) {
  const result = await callUnderstand(text, chatId);
  const reply = result.reply_text || result.summary || "处理完成。";
  await sendTelegram(reply, { chatId: String(chatId), parseMode: "HTML" });
}

// ── POST handler ────────────────────────────────────────────────────────────

export async function POST(request) {
  if (!verifyWebhook(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let update;
  try { update = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const callback = update.callback_query;
  if (callback && isBrainTodayCallback(callback)) {
    const callbackChatId = callback.message?.chat?.id;
    if (!callbackChatId || !isAllowedTodayChat(callbackChatId)) {
      return NextResponse.json({ ok: true });
    }
    let receipt;
    try {
      receipt = parseBrainTodayCallback(callback);
    } catch {
      await answerTelegramCallback(callback.id, "回执格式无效");
      return NextResponse.json({ ok: true, brain_today: "rejected" });
    }
    try {
      const mailbox = await getBrainTodayMailbox();
      if (!mailbox) {
        await answerTelegramCallback(callback.id, "回执暂时不可用，请稍后重试");
        return NextResponse.json({ error: "mailbox_unavailable" }, { status: 503 });
      }
      const stored = await mailbox.enqueueReceipt(receipt);
      await answerTelegramCallback(
        callback.id,
        stored.status === "duplicate" ? "已记录" : "已记录到 OSBORN Brain",
      );
      return NextResponse.json({ ok: true, brain_today: stored.status });
    } catch {
      await answerTelegramCallback(callback.id, "回执暂时不可用，请稍后重试");
      return NextResponse.json({ error: "mailbox_unavailable" }, { status: 503 });
    }
  }

  const message = update.message;
  if (!message) return NextResponse.json({ ok: true });

  const chatId = message.chat?.id;
  if (!chatId) return NextResponse.json({ ok: true });

  // 非授权 chat：静默忽略（不回复，避免向陌生人暴露 bot 行为）
  if (!isAllowedChat(chatId)) {
    console.warn(`[webhook] 忽略非授权 chat: ${chatId}`);
    return NextResponse.json({ ok: true });
  }

  try {
    // 1. 文字消息
    if (message.text) {
      await processText(message.text, chatId);
      return NextResponse.json({ ok: true });
    }

    // 2. 语音消息 → Whisper 转文字 → 理解引擎
    if (message.voice || message.audio) {
      const fileId = message.voice?.file_id || message.audio?.file_id;
      const sttResult = await transcribeVoice(fileId);

      if (!sttResult.ok) {
        await sendTelegram(`语音识别失败：${sttResult.error}`, { chatId: String(chatId) });
        return NextResponse.json({ ok: true });
      }

      // 先告诉用户识别到了什么
      await sendTelegram(`🎤 「${sttResult.text}」`, { chatId: String(chatId) });
      // 然后处理
      await processText(sttResult.text, chatId);
      return NextResponse.json({ ok: true });
    }

    // 3. 图片消息 → GPT-4o Vision OCR → 理解引擎
    if (message.photo || message.document?.mime_type?.startsWith("image/")) {
      // Telegram photo 数组按分辨率排列，取最大的
      const fileId = message.photo
        ? message.photo[message.photo.length - 1].file_id
        : message.document.file_id;
      const caption = message.caption || null;

      const ocrResult = await recognizeImage(fileId, caption);

      if (!ocrResult.ok) {
        await sendTelegram(`图片识别失败：${ocrResult.error}`, { chatId: String(chatId) });
        return NextResponse.json({ ok: true });
      }

      // 告诉用户识别到了什么
      await sendTelegram(`🖼 识别到：「${ocrResult.text}」`, { chatId: String(chatId) });
      // 然后处理
      await processText(ocrResult.text, chatId);
      return NextResponse.json({ ok: true });
    }

    // 4. 文档消息 → 解析为文字 → 存入知识库
    // Also detect by file extension if MIME type is generic
    if (message.document && (
      isSupportedDocument(message.document.mime_type) ||
      /\.(pdf|docx?|xlsx?|pptx?)$/i.test(message.document.file_name || "")
    )) {
      const doc = message.document;
      await sendTelegram(`📄 收到文档「${doc.file_name}」，正在解析...`, { chatId: String(chatId) });

      try {
        // Download file from Telegram
        const token = process.env.TELEGRAM_BOT_TOKEN;
        const fileRes = await fetch(`https://api.telegram.org/bot${token}/getFile`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ file_id: doc.file_id }),
        });
        const fileData = await fileRes.json();
        if (!fileData.ok) throw new Error(fileData.description);
        const fileUrl = `https://api.telegram.org/file/bot${token}/${fileData.result.file_path}`;

        const dlRes = await fetch(fileUrl);
        if (!dlRes.ok) throw new Error(`Download failed: ${dlRes.status}`);
        const buffer = Buffer.from(await dlRes.arrayBuffer());

        // Parse document — use MIME type, fallback to extension-based detection
        const extMimeMap = { pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
        const ext = (doc.file_name || "").split(".").pop()?.toLowerCase();
        const mimeType = isSupportedDocument(doc.mime_type) ? doc.mime_type : (extMimeMap[ext] || doc.mime_type);
        const parsed = await parseDocument(buffer, mimeType, doc.file_name);

        if (!parsed.content || parsed.content.length < 10) {
          await sendTelegram(`⚠️ 文档「${doc.file_name}」内容为空或无法解析`, { chatId: String(chatId) });
          return NextResponse.json({ ok: true });
        }

        // Save to knowledge pipeline
        const ownerBearer = OWNER_BEARER();
        if (!ownerBearer) throw new Error("OWNER_INTEGRATION_TOKEN (or INTEGRATION_TOKEN) 未配置");
        const appUrl = process.env.APP_URL || "https://osbornpa.com";
        const saveRes = await fetch(`${appUrl}/api/knowledge-save`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerBearer}` },
          body: JSON.stringify({
            type: "text",
            content: `# ${parsed.title}\n\n${parsed.content}`,
            channel: "telegram",
          }),
        });
        const saveData = await saveRes.json();

        if (saveData.ok) {
          const tags = saveData.tags?.length > 0 ? `\n🏷️ ${saveData.tags.join(", ")}` : "";
          await sendTelegram(`✅ 文档已存入知识库\n📁 ${saveData.folder}/${doc.file_name}${tags}`, { chatId: String(chatId) });
        } else {
          await sendTelegram(`⚠️ 保存失败: ${saveData.error || "unknown"}`, { chatId: String(chatId) });
        }
      } catch (e) {
        console.error("[webhook] doc parse error:", e.message);
        await sendTelegram(`❌ 文档解析失败: ${e.message}`, { chatId: String(chatId) });
      }
      return NextResponse.json({ ok: true });
    }

    // 5. 其他消息类型
    console.log("[webhook] unhandled message:", JSON.stringify({ has_doc: !!message.document, mime: message.document?.mime_type, filename: message.document?.file_name }).slice(0, 200));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[webhook] 处理失败:", err.message);
    await sendTelegram("抱歉，处理时出了点问题，请稍后再试。", { chatId: String(chatId) });
    return NextResponse.json({ ok: true });
  }
}
