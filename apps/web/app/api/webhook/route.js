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
import { completeTelegramLink, ownerTelegramSenderAuthorized, userTelegramSenderAuthorized } from "../lib/channel-binding.js";
import { extractMessageUrl, linkSaveReply } from "../lib/telegram-links.js";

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

// ── 发送者授权（P0-e，设计 §3.4）────────────────────────────────────────────
// Webhook secret 只证明请求来自 Telegram，不证明发消息的人是 owner。
// 授权按**发送者**（message.from.id / callback_query.from.id）对照 owner 的已验证
// channel_binding；owner 尚未绑定时（没有绑定行）才回退到旧的
// TELEGRAM_ALLOWED_CHAT_IDS/TELEGRAM_CHAT_ID 白名单，且白名单为空时拒绝一切普通消息。
// owner 操作与回复只接受私聊；群聊消息一律静默忽略。/link 分支在授权之前处理。

const LINK_COMMAND = /^\/link(?:@\w+)?(?:\s+(\S+))?\s*$/;

function isPrivateChat(chat) {
  return chat?.type === "private";
}

function senderOf(entity) {
  const from = entity?.from;
  if (!from || from.is_bot === true) return null;
  const id = from.id;
  if (typeof id !== "number" && typeof id !== "string") return null;
  return /^-?\d{1,20}$/.test(String(id)) ? String(id) : null;
}

// true → owner 操作；false → 拒绝（不回复）；抛错 → 绑定查询不可用（503 让 Telegram 重试）
async function authorizeOwner(entity, chat) {
  if (!isPrivateChat(chat)) return false;
  const senderId = senderOf(entity);
  if (!senderId) return false;
  return ownerTelegramSenderAuthorized({ senderId, chatId: chat.id });
}

// /link <code>：绑定当前发送者到生成该码的 PA 账号。绝不进入 callUnderstand 或任何 owner 管线。
async function handleLink(message, nonce) {
  const chatId = String(message.chat.id);
  const senderId = senderOf(message);
  if (!senderId) return NextResponse.json({ ok: true, link: "rejected" });
  if (!nonce) {
    await sendTelegram("用法：/link <绑定码>（在 PA 设置页生成）", { chatId, parseMode: null });
    return NextResponse.json({ ok: true, link: "usage" });
  }
  const result = await completeTelegramLink(nonce, senderId);
  if (result.ok) {
    await sendTelegram("✅ Telegram 已绑定到你的 PA 账号。", { chatId, parseMode: null });
    return NextResponse.json({ ok: true, link: "linked" });
  }
  if (result.code === "CHANNEL_LINK_UNAVAILABLE") {
    await sendTelegram("绑定服务暂时不可用，请稍后重试。", { chatId, parseMode: null });
    return NextResponse.json({ ok: true, link: "unavailable" });
  }
  const text = result.code === "CHANNEL_BINDING_CONFLICT"
    ? "这个 Telegram 账号已绑定到另一个 PA 账号。"
    : "绑定码无效或已过期，请在 PA 设置页重新生成。";
  await sendTelegram(text, { chatId, parseMode: null });
  return NextResponse.json({ ok: true, link: "rejected" });
}

// ── 调用 /api/understand ────────────────────────────────────────────────────

// Internal calls go to this deployment (preview/local stay off production): APP_URL, then VERCEL_URL, then localhost.
function appBaseUrl() {
  return process.env.APP_URL
    || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null)
    || "http://localhost:3000";
}

async function callUnderstand(text, chatId) {
  const token = OWNER_BEARER();
  if (!token) throw new Error("OWNER_INTEGRATION_TOKEN (or INTEGRATION_TOKEN) 未配置");

  // 优先用固定域名，避免 VERCEL_URL 每次部署变化导致调用失败
  const baseUrl = appBaseUrl();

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

// 链接 → 知识库（与旧的 Cloud Functions bot 行为一致：消息里有 http(s) 链接就保存，不经过 understand）。
// 以 owner 集成凭据调用 /api/knowledge-save；结果（已保存 / 已保存过 / 失败原因）直接回复。
async function saveLink(url, chatId) {
  const ownerBearer = OWNER_BEARER();
  let outcome;
  if (!ownerBearer) {
    outcome = { ok: false, code: "OWNER_INTEGRATION_TOKEN_MISSING" };
  } else {
    try {
      const res = await fetch(`${appBaseUrl()}/api/knowledge-save`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerBearer}` },
        body: JSON.stringify({ type: "url", content: url, channel: "telegram" }),
        signal: AbortSignal.timeout(50_000),
      });
      const data = await res.json().catch(() => ({}));
      outcome = res.ok ? data : { ...data, ok: false, code: data?.code || `HTTP_${res.status}` };
    } catch (error) {
      outcome = { ok: false, code: error?.name === "TimeoutError" ? "SAVE_TIMEOUT" : "SAVE_UNAVAILABLE" };
    }
  }
  if (!outcome?.ok) console.error("[webhook] link save failed:", outcome?.code || "unknown");
  await sendTelegram(linkSaveReply(outcome), { chatId: String(chatId), parseMode: null });
}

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
    // Today cards are per user (second-user design section 6). A tap is accepted only when the sender is the
    // verified Telegram binding of the user the card was rendered for AND the card belongs to that user: A's
    // card cannot be acknowledged by B and B's cannot be acknowledged by A. Anything else is silent (200).
    const chat = callback.message?.chat;
    const senderId = senderOf(callback);
    if (!isPrivateChat(chat) || !senderId) return NextResponse.json({ ok: true });
    let mailbox;
    try {
      mailbox = await getBrainTodayMailbox();
    } catch {
      mailbox = null;
    }
    if (!mailbox) {
      await answerTelegramCallback(callback.id, "回执暂时不可用，请稍后重试");
      return NextResponse.json({ error: "mailbox_unavailable" }, { status: 503 });
    }
    let user;
    let authorized;
    try {
      // The mailbox remembers which user each private chat was last delivered a card for; the live binding
      // is still the authority. A sender it has never seen is only the owner (cards sent before the upgrade).
      user = (await mailbox.userForSender(senderId)) || process.env.OWNER_USER_ID;
      authorized = user ? await userTelegramSenderAuthorized(user, { senderId, chatId: chat.id }) : false;
    } catch {
      return NextResponse.json({ error: "binding_unavailable" }, { status: 503 });
    }
    if (!authorized) return NextResponse.json({ ok: true });
    let receipt;
    try {
      receipt = parseBrainTodayCallback(callback);
    } catch {
      await answerTelegramCallback(callback.id, "回执格式无效");
      return NextResponse.json({ ok: true, brain_today: "rejected" });
    }
    try {
      if ((await mailbox.cardOwnership(user, receipt.card_id)) === "foreign") {
        await answerTelegramCallback(callback.id, "回执无效");
        return NextResponse.json({ ok: true, brain_today: "rejected" });
      }
      const stored = await mailbox.enqueueReceipt(receipt, user);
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
  if (chatId === undefined || chatId === null) return NextResponse.json({ ok: true });

  // 群聊：除私聊 /link 外一律静默忽略，不向群里回复任何内容。
  if (!isPrivateChat(message.chat)) return NextResponse.json({ ok: true });

  // /link 在 owner 门之前处理：绑定发送者，不触碰 owner 管线。
  const link = typeof message.text === "string" ? LINK_COMMAND.exec(message.text.trim()) : null;
  if (link) {
    try {
      return await handleLink(message, link[1] || null);
    } catch {
      return NextResponse.json({ ok: true, link: "unavailable" });
    }
  }

  // 非 owner 发送者：静默忽略（不回复，避免向陌生人暴露 bot 行为）
  let ownerSender;
  try {
    ownerSender = await authorizeOwner(message, message.chat);
  } catch {
    return NextResponse.json({ error: "binding_unavailable" }, { status: 503 });
  }
  if (!ownerSender) return NextResponse.json({ ok: true });

  try {
    // 0. 带链接的文字、转发或图片说明 → 存入知识库（文档仍走下面的文档解析）
    const url = message.document ? null : extractMessageUrl(message);
    if (url) {
      await saveLink(url, chatId);
      return NextResponse.json({ ok: true, link_saved: true });
    }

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
        const saveRes = await fetch(`${appBaseUrl()}/api/knowledge-save`, {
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
