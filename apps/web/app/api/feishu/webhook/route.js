// app/api/feishu/webhook/route.js — Feishu (飞书) Bot webhook
// Full-featured: voice STT, goals/schedules (via /api/understand), knowledge pipeline
// Docs: https://open.feishu.cn/document/server-docs/im-v1/message/events/receive

import { NextResponse } from "next/server";
import { ownerIntegrationAuthorization } from "../../lib/auth/owner-integration.js";

const FEISHU_APP_ID = () => (process.env.FEISHU_APP_ID || "").trim();
const FEISHU_APP_SECRET = () => (process.env.FEISHU_APP_SECRET || "").trim();
const FEISHU_VERIFY_TOKEN = () => process.env.FEISHU_VERIFICATION_TOKEN;
const FEISHU_API = "https://open.feishu.cn/open-apis";

// ── Supabase debug helper (fire-and-forget) ──
async function debugLog(data) {
  try {
    const { getSupabase } = await import("../../lib/knowledge/supabase.js");
    await getSupabase().from("feishu_debug_log").insert({ data });
  } catch {}
}

// ── Token cache ──
let _token = null;
let _tokenExp = 0;

async function getTenantToken() {
  if (_token && Date.now() < _tokenExp) return _token;
  const appId = FEISHU_APP_ID();
  const appSecret = FEISHU_APP_SECRET();
  if (!appId || !appSecret) {
    const err = `Missing env: APP_ID=${appId ? "set" : "EMPTY"} APP_SECRET=${appSecret ? "set" : "EMPTY"}`;
    await debugLog({ type: "TOKEN_ERROR", error: err });
    throw new Error(err);
  }
  const res = await fetch(`${FEISHU_API}/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });
  const data = await res.json();
  if (data.code !== 0) {
    await debugLog({ type: "TOKEN_ERROR", error: data.msg, appIdPrefix: appId.slice(0, 8) });
    throw new Error(`Feishu token error: ${data.msg}`);
  }
  _token = data.tenant_access_token;
  _tokenExp = Date.now() + (data.expire - 300) * 1000;
  return _token;
}

// ── Send / Reply ──
async function sendMessage(chatId, text) {
  const token = await getTenantToken();
  const res = await fetch(`${FEISHU_API}/im/v1/messages?receive_id_type=chat_id`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ receive_id: chatId, msg_type: "text", content: JSON.stringify({ text }) }),
  });
  const data = await res.json();
  if (data.code !== 0) {
    console.error("[feishu] send error:", data.code, data.msg);
    await debugLog({ type: "SEND_ERROR", code: data.code, msg: data.msg, chatId });
  }
  return data;
}

async function replyMessage(messageId, text) {
  const token = await getTenantToken();
  const res = await fetch(`${FEISHU_API}/im/v1/messages/${messageId}/reply`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "text", content: JSON.stringify({ text }) }),
  });
  const data = await res.json();
  if (data.code !== 0) {
    console.error("[feishu] reply error:", data.code, data.msg);
    await debugLog({ type: "REPLY_ERROR", code: data.code, msg: data.msg, messageId });
  }
  return data;
}

// ── Download Feishu voice file ──
async function downloadFeishuFile(messageId, fileKey) {
  const token = await getTenantToken();
  const res = await fetch(
    `${FEISHU_API}/im/v1/messages/${messageId}/resources/${fileKey}?type=file`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  return res;
}

// ── Whisper STT (same as Telegram webhook) ──
async function whisperSTT(audioBuffer, filename) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { ok: false, error: "OPENAI_API_KEY not set" };

  const formData = new FormData();
  formData.append("file", new Blob([audioBuffer]), filename || "audio.ogg");
  formData.append("model", "whisper-1");
  formData.append("language", "zh");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData,
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, error: `Whisper ${res.status}` };
    const data = await res.json();
    return { ok: true, text: data.text || "" };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, error: err.message };
  }
}

// ── Call /api/understand (NLU engine for goals/schedules) ──
// Downstream calls act as the owner through the owner_integration bearer (P0-c), never INBOX_TOKEN.
async function callUnderstand(text) {
  const appUrl = process.env.APP_URL || "https://osbornpa.com";
  const res = await fetch(`${appUrl}/api/understand`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: ownerIntegrationAuthorization() },
    body: JSON.stringify({ input: text, input_type: "text", context: { source: "feishu" } }),
  });
  return res.json();
}

// ── Knowledge Pipeline ──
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

// ── Detection helpers ──
function detectUrl(text) {
  const m = text.match(/https?:\/\/\S+/);
  return m ? m[0] : null;
}

const ACTION_KEYWORDS = /搞定了|完成了|做完了|添加|日程|目标|今日|明日|待办|摘要|帮助|日记|反思|schedule|event|done|add|summary/i;
function isNoteClip(text) {
  return text.length > 100 && !text.startsWith("/") && !ACTION_KEYWORDS.test(text);
}

// ── Dedup ──
const processedEvents = new Set();

// ── Debug log: store last 10 events for GET /api/feishu/webhook?debug=1 ──
const recentEvents = [];

// ── Process text through routing logic ──
async function processText(text, chatId, msgId) {
  // 1. /unread command
  if (text === "/unread" || text === "未读" || text.includes("多少文章")) {
    const stats = await knowledgeStats();
    const recent = (stats.recent || []).map((r, i) => `${i + 1}. ${r.title}`).join("\n");
    await replyMessage(msgId, `📚 共 ${stats.count || 0} 篇文章\n\n最近保存：\n${recent || "暂无"}`);
    return;
  }

  // 2. URL → knowledge save
  const url = detectUrl(text);
  if (url) {
    await replyMessage(msgId, "📥 收到链接，正在处理...");
    const result = await knowledgeSave(url, "url", "feishu");
    if (result?.ok) {
      if (result.status === "duplicate") {
        await sendMessage(chatId, `📎 已保存过: ${result.title || ""}`);
      } else {
        const icon = result.status === "saved" ? "✅" : "⚠️";
        const tags = (result.tags || []).join(", ");
        await sendMessage(chatId, `${icon} ${result.folder} | 📌 ${result.title}\n🏷️ ${tags}`);
      }
    } else {
      await sendMessage(chatId, `❌ 保存失败: ${result?.error || "未知错误"}`);
    }
    return;
  }

  // 3. Long text without action keywords → note clip
  if (isNoteClip(text)) {
    const result = await knowledgeSave(text, "text", "feishu");
    if (result?.ok) {
      const tags = (result.tags || []).join(", ");
      await replyMessage(msgId, `✅ 笔记已保存 | 📌 ${result.title}\n🏷️ ${tags}`);
    } else {
      await replyMessage(msgId, "❌ 笔记保存失败");
    }
    return;
  }

  // 4. Everything else → NLU understand engine (goals, schedules, etc.)
  // Reply immediately, then process async (Vercel 10s timeout)
  await replyMessage(msgId, "📝 收到，正在处理...");
  const result = await callUnderstand(text);
  const reply = result.reply_text || result.summary || "已处理";
  await sendMessage(chatId, reply);
}

// ── Handle message event ──
async function handleMessage(event) {
  const msg = event.message;
  if (!msg || msg.chat_type !== "p2p") return;

  const msgId = msg.message_id;
  const chatId = msg.chat_id;

  try {
    console.log(`[feishu] msg_type=${msg.message_type}, chat=${chatId}`);
    await debugLog({ type: "HANDLE_START", msg_type: msg.message_type, chatId, msgId });

    // ── Text message ──
    if (msg.message_type === "text") {
      let text = "";
      try {
        text = JSON.parse(msg.content).text || "";
      } catch {
        text = msg.content || "";
      }
      text = text.trim();
      if (!text) return;
      await processText(text, chatId, msgId);
      return;
    }

    // ── Voice/Audio message → STT → process as text ──
    // Feishu uses "audio" for voice messages in im.message.receive_v1
    if (msg.message_type === "audio") {
      let fileKey;
      try {
        const content = JSON.parse(msg.content);
        // Feishu docs: field is "file_key"; fall back to "key" for robustness
        fileKey = content.file_key || content.key;
        console.log(`[feishu] audio content: file_key=${fileKey}, duration=${content.duration}`);
      } catch (e) {
        console.error("[feishu] audio content parse error:", e.message, "raw:", msg.content);
        await replyMessage(msgId, "❌ 无法解析语音消息");
        return;
      }

      if (!fileKey) {
        console.error("[feishu] audio missing file_key, raw content:", msg.content);
        await replyMessage(msgId, "❌ 语音文件缺失");
        return;
      }

      await replyMessage(msgId, "🎤 正在识别语音...");

      // Download audio from Feishu (type=file covers audio/video/file)
      const audioRes = await downloadFeishuFile(msgId, fileKey);
      const contentType = audioRes.headers.get("content-type") || "";
      const audioBuffer = await audioRes.arrayBuffer();
      console.log(`[feishu] audio downloaded: ${audioBuffer.byteLength} bytes, type=${contentType}`);

      // Determine filename extension from content-type for Whisper
      let filename = "voice.ogg";
      if (contentType.includes("opus")) filename = "voice.opus";
      else if (contentType.includes("mp4") || contentType.includes("m4a")) filename = "voice.m4a";
      else if (contentType.includes("wav")) filename = "voice.wav";
      else if (contentType.includes("pcm")) filename = "voice.pcm";

      // STT via Whisper
      const stt = await whisperSTT(audioBuffer, filename);
      if (!stt.ok) {
        await sendMessage(chatId, `❌ 语音识别失败: ${stt.error}`);
        return;
      }

      await sendMessage(chatId, `🎤 「${stt.text}」`);
      await processText(stt.text, chatId, msgId);
      return;
    }

    // ── File message → parse document → save to knowledge ──
    if (msg.message_type === "file") {
      let fileKey, fileName;
      try {
        const content = JSON.parse(msg.content);
        fileKey = content.file_key || content.key;
        fileName = content.file_name || "document";
      } catch (e) {
        await replyMessage(msgId, "❌ 无法解析文件消息");
        return;
      }

      // Check file extension
      const ext = (fileName.split(".").pop() || "").toLowerCase();
      const supportedExts = ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx"];
      if (!supportedExts.includes(ext)) {
        await replyMessage(msgId, `💡 暂不支持 .${ext} 文件\n支持：PDF、Word、Excel、PPT`);
        return;
      }

      await replyMessage(msgId, `📄 收到文档「${fileName}」，正在解析...`);

      try {
        const { isSupportedDocument, parseDocument } = await import("../../lib/knowledge/docparse.js");

        // Download file
        const fileRes = await downloadFeishuFile(msgId, fileKey);
        const buffer = Buffer.from(await fileRes.arrayBuffer());

        // Infer MIME type from extension
        const mimeMap = { pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
        const mimeType = mimeMap[ext] || "application/octet-stream";

        const parsed = await parseDocument(buffer, mimeType, fileName);
        if (!parsed.content || parsed.content.length < 10) {
          await sendMessage(chatId, `⚠️ 文档「${fileName}」内容为空或无法解析`);
          return;
        }

        // Save to knowledge pipeline
        await knowledgeSave(`# ${parsed.title}\n\n${parsed.content}`, "text", "feishu");
        await sendMessage(chatId, `✅ 文档「${fileName}」已存入知识库`);
      } catch (e) {
        console.error("[feishu] doc parse error:", e.message);
        await sendMessage(chatId, `❌ 文档解析失败: ${e.message}`);
      }
      return;
    }

    // ── Other message types ──
    console.log(`[feishu] unhandled msg_type=${msg.message_type}, content=${msg.content?.slice(0, 200)}`);
    await replyMessage(msgId, `💡 收到 ${msg.message_type} 类型消息\n支持：文字/语音/链接/文档\n发送链接→保存文章\n发送语音→添加目标/日程\n发送文档→解析入库\n发送 /unread→查看未读`);
  } catch (err) {
    console.error("[feishu] handle error:", err);
    const errEntry = { type: "ERROR", msg_type: msg.message_type, error: err.message, stack: err.stack?.slice(0, 300) };
    recentEvents.push({ time: new Date().toISOString(), ...errEntry });
    if (recentEvents.length > 10) recentEvents.shift();
    await debugLog(errEntry);
    await replyMessage(msgId, `处理出错: ${err.message}`).catch(() => {});
  }
}

// ── GET: debug endpoint to see recent events from Supabase (owner admin only) ──
// The POST webhook below is authenticated by Feishu's verification token, not by a user; only
// this debug read is an owner-only surface.
export async function GET(request) {
  const { ownerAdmin } = await import("../../lib/auth/integration-auth.js");
  const gate = await ownerAdmin(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  const url = new URL(request.url);
  if (url.searchParams.get("debug") !== "1") {
    return NextResponse.json({ ok: true, hint: "add ?debug=1 to see recent events" });
  }
  try {
    const { getSupabase } = await import("../../lib/knowledge/supabase.js");
    const sb = getSupabase();
    const { data } = await sb.from("feishu_debug_log").select("*").order("created_at", { ascending: false }).limit(10);
    return NextResponse.json({ events: data || [], memory_events: recentEvents });
  } catch {
    return NextResponse.json({ events: recentEvents, count: recentEvents.length });
  }
}

// ── Webhook endpoint ──
export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Authenticate BEFORE any logging or processing (fail-closed): every
  // callback type must carry the configured verification token — this
  // route forwards the private integration credential downstream.
  const verifyToken = FEISHU_VERIFY_TOKEN();
  const suppliedToken = body.type === "url_verification" ? body.token : body.header?.token;
  if (!verifyToken || suppliedToken !== verifyToken) {
    return NextResponse.json({ error: "Invalid token" }, { status: 403 });
  }

  // Store raw event for debugging (last 10 in memory + Supabase)
  const debugEntry = {
    type: body.type || body.header?.event_type || "unknown",
    msg_type: body.event?.message?.message_type || null,
    msg_id: body.event?.message?.message_id || null,
    chat_type: body.event?.message?.chat_type || null,
    content_preview: body.event?.message?.content?.slice(0, 200) || null,
  };
  recentEvents.push({ time: new Date().toISOString(), ...debugEntry });
  if (recentEvents.length > 10) recentEvents.shift();

  // Persist to Supabase (fire-and-forget)
  debugLog(debugEntry);

  // URL verification challenge (fail-closed: without a configured
  // verification credential every callback is rejected — this route
  // forwards the private integration credential downstream).
  if (body.type === "url_verification") {
    return NextResponse.json({ challenge: body.challenge });
  }

  // Event callback (schema 2.0)
  if (body.schema === "2.0" && body.header?.event_type === "im.message.receive_v1") {
    // Dedup
    const eventId = body.header.event_id;
    if (processedEvents.has(eventId)) {
      console.log(`[feishu] dedup: ${eventId}`);
      return NextResponse.json({ ok: true });
    }
    processedEvents.add(eventId);
    if (processedEvents.size > 200) {
      const arr = [...processedEvents];
      arr.slice(0, arr.length - 200).forEach((id) => processedEvents.delete(id));
    }

    // Log incoming event type for debugging
    const msgType = body.event?.message?.message_type;
    console.log(`[feishu] event=${eventId} msg_type=${msgType} chat_type=${body.event?.message?.chat_type}`);

    // Must await — Vercel kills serverless function after response is sent
    // Feishu may retry if we take >3s, but dedup protects against double processing
    try {
      await handleMessage(body.event);
    } catch (err) {
      console.error("[feishu] async error:", err);
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ ok: true });
}
