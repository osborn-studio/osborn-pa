// app/api/lib/telegram.js — Telegram 消息发送共享函数
// 从 notify/route.js 抽出，供 webhook 和 notify 共用

/**
 * 发送 Telegram 消息
 * @param {string} text — 消息内容（支持 HTML parse_mode）
 * @param {object} [opts] — 可选参数
 * @param {string} [opts.chatId] — 覆盖默认 chat_id
 * @param {string|null} [opts.parseMode] — 解析模式，默认 "HTML"；null 表示纯文本
 * @param {object} [opts.replyMarkup] — Telegram reply_markup
 * @param {boolean} [opts.requireMessageId] — 要求可持久化的 Telegram acknowledgement
 * @returns {Promise<{ok: boolean, messageId?: string, retrySafe?: boolean}>} 结构化发送结果
 */
export async function sendTelegramMessage(text, opts = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = opts.chatId || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.error("[telegram] TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID 未配置");
    return { ok: false, retrySafe: true };
  }
  const parseMode = opts.parseMode === undefined ? "HTML" : opts.parseMode;
  let res;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        ...(typeof parseMode === "string" && parseMode.length > 0
          ? { parse_mode: parseMode }
          : {}),
        ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
      }),
    });
  } catch {
    console.error("[telegram] 发送失败，transport unavailable");
    return { ok: false, retrySafe: false };
  }
  if (!res.ok) {
    console.error("[telegram] 发送失败，status:", res.status);
    return { ok: false, retrySafe: true };
  }
  let messageId = null;
  try {
    const body = await res.json();
    messageId = body?.result?.message_id == null ? null : String(body.result.message_id);
  } catch {
    if (opts.requireMessageId) return { ok: false, retrySafe: false };
  }
  if (opts.requireMessageId && !messageId) return { ok: false, retrySafe: false };
  return { ok: true, messageId };
}

export async function sendTelegram(text, opts = {}) {
  return (await sendTelegramMessage(text, opts)).ok;
}

export async function answerTelegramCallback(callbackQueryId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || typeof callbackQueryId !== "string" || callbackQueryId.length < 1) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text, show_alert: false }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
