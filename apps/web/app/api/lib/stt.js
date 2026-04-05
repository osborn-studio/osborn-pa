// app/api/lib/stt.js — 语音转文字 + 图片识别
// STT fallback: OpenAI Whisper → Gemini Audio
// Vision fallback: OpenAI → Qwen-VL → Gemini (via llm.js callVision)

import { callVision, callGeminiAudio } from "./llm";

const TIMEOUT = 30_000;

// ── Telegram 文件下载 ────────────────────────────────────────────────────────

async function getTelegramFileUrl(fileId) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN 未配置");

  const res = await fetch(`https://api.telegram.org/bot${token}/getFile`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file_id: fileId }),
  });
  if (!res.ok) throw new Error(`Telegram getFile 失败: ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(`Telegram getFile: ${data.description}`);
  return `https://api.telegram.org/file/bot${token}/${data.result.file_path}`;
}

async function downloadFile(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载文件失败: ${res.status}`);
  return res;
}

async function downloadAsBase64(url) {
  const res = await downloadFile(url);
  const buf = await res.arrayBuffer();
  return Buffer.from(buf).toString("base64");
}

// ── Vision prompt（共用）─────────────────────────────────────────────────────

const VISION_SYSTEM_PROMPT = `你是 OSBORN，用户的私人 AI 助理。用户发来一张图片（可能是电影票、餐厅预订、活动邀请函、行程截图等）。

请从图片中提取以下信息，用一句自然的中文概括，像是用户口述告诉你安排一样：

提取重点：
- 时间（日期 + 具体时刻）
- 地点（影院名/餐厅名/具体地址）
- 活动内容（电影名/餐厅包厢/活动名称）
- 同行人（如果图片中有提到）
- 其他关键信息（座位号、包厢名、取票码等放到备注）

输出格式：一句话描述这个安排，就像用户在跟你说话一样。
例如：
- "明天晚上7点去万达影城看《哪吒2》，座位 5排12座"
- "周六中午12点去海底捞（南京路店）牡丹厅，和小王一起"
- "3月28号下午2点去星巴克（陆家嘴店）"

只输出这一句话，不要其他内容。`;

// ── 语音转文字 ──────────────────────────────────────────────────────────────────

/**
 * Telegram 语音消息转文字
 * Fallback: OpenAI Whisper → Gemini Audio
 */
export async function transcribeVoice(fileId) {
  let fileUrl;
  try {
    fileUrl = await getTelegramFileUrl(fileId);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  // 1. OpenAI Whisper
  const openaiKey = process.env.OPENAI_API_KEY;
  if (openaiKey) {
    const result = await whisperTranscribe(openaiKey, fileUrl);
    if (result.ok) return result;
    console.warn("[stt] Whisper 失败，尝试 fallback:", result.error);
  }

  // 2. Gemini Audio (音频原生输入)
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey) {
    try {
      const base64 = await downloadAsBase64(fileUrl);
      const result = await callGeminiAudio(base64, "audio/ogg");
      if (result.ok) return { ...result, provider: "gemini" };
      console.warn("[stt] Gemini Audio 失败:", result.error);
    } catch (err) {
      console.warn("[stt] Gemini Audio fallback error:", err.message);
    }
  }

  return { ok: false, error: "语音识别不可用（所有提供商均失败）" };
}

async function whisperTranscribe(apiKey, fileUrl) {
  try {
    const audioRes = await downloadFile(fileUrl);
    const audioBlob = await audioRes.blob();

    const formData = new FormData();
    formData.append("file", audioBlob, "voice.ogg");
    formData.append("model", "whisper-1");
    formData.append("language", "zh");
    formData.append("response_format", "json");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT);

    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData,
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!res.ok) {
      const err = await res.text();
      return { ok: false, error: `Whisper ${res.status}: ${err.slice(0, 200)}` };
    }

    const data = await res.json();
    const text = data.text?.trim();
    if (!text) return { ok: false, error: "Whisper 返回空" };
    return { ok: true, text, provider: "openai" };
  } catch (err) {
    if (err.name === "AbortError") return { ok: false, error: "Whisper 超时" };
    return { ok: false, error: err.message };
  }
}

// ── 图片识别 ────────────────────────────────────────────────────────────────────

/**
 * Telegram 图片识别
 * Fallback: OpenAI GPT-4o → Qwen-VL → Gemini Vision (由 llm.js callVision 管理)
 */
export async function recognizeImage(fileId, caption) {
  let fileUrl;
  try {
    fileUrl = await getTelegramFileUrl(fileId);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  // 下载图片转 base64
  let base64, mime;
  try {
    base64 = await downloadAsBase64(fileUrl);
    const ext = fileUrl.split("/").pop()?.split(".").pop()?.toLowerCase();
    mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
  } catch (err) {
    return { ok: false, error: `图片下载失败: ${err.message}` };
  }

  const userText = caption
    ? `用户说明：${caption}\n\n请根据图片和用户说明提取信息。`
    : "请从这张图片中提取有用的信息。";

  // callVision 内部管理 OpenAI → Qwen-VL → Gemini 的 fallback
  return callVision(VISION_SYSTEM_PROMPT, base64, mime, userText, { timeout: TIMEOUT });
}
