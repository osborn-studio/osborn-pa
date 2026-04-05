// app/api/lib/telegram.js — Telegram 消息发送共享函数
// 从 notify/route.js 抽出，供 webhook 和 notify 共用

/**
 * 发送 Telegram 消息
 * @param {string} text — 消息内容（支持 HTML parse_mode）
 * @param {object} [opts] — 可选参数
 * @param {string} [opts.chatId] — 覆盖默认 chat_id
 * @param {string} [opts.parseMode] — 解析模式，默认 "HTML"
 * @returns {Promise<boolean>} 发送是否成功
 */
export async function sendTelegram(text, opts = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = opts.chatId || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.error("[telegram] TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID 未配置");
    return false;
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: opts.parseMode || "HTML",
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    console.error("[telegram] 发送失败:", err);
    return false;
  }
  return true;
}
