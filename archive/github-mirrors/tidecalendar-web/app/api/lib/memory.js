// app/api/lib/memory.js — 对话记忆（Upstash Redis）
// 最近 5 条上下文，TTL 24 小时，Redis 不可用时降级为无记忆

import { Redis } from "@upstash/redis";

const MAX_HISTORY = 5;
const TTL_SECONDS = 24 * 60 * 60; // 24h

let _redis = null;

function getRedis() {
  if (_redis) return _redis;
  // 兼容 Vercel KV 环境变量命名（KV_REST_API_*）和 Upstash 标准命名（UPSTASH_REDIS_REST_*）
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  _redis = new Redis({ url, token });
  return _redis;
}

function key(chatId) {
  return `osb:memory:${chatId}`;
}

/**
 * 读取最近的对话记忆
 * @param {string} chatId
 * @returns {Promise<Array<{role: string, content: string}>>}
 */
export async function getMemory(chatId) {
  try {
    const redis = getRedis();
    if (!redis) return [];
    const data = await redis.get(key(chatId));
    if (!data) return [];
    return Array.isArray(data) ? data : JSON.parse(data);
  } catch (err) {
    console.error("[memory] 读取失败，降级为无记忆:", err.message);
    return [];
  }
}

/**
 * 追加一轮对话到记忆
 * @param {string} chatId
 * @param {string} userMsg — 用户消息
 * @param {string} assistantMsg — 管家回复
 */
export async function appendMemory(chatId, userMsg, assistantMsg) {
  try {
    const redis = getRedis();
    if (!redis) return;

    const history = await getMemory(chatId);
    history.push(
      { role: "user", content: userMsg },
      { role: "assistant", content: assistantMsg },
    );

    // 保留最近 MAX_HISTORY 轮（每轮 2 条）
    const trimmed = history.slice(-(MAX_HISTORY * 2));
    await redis.set(key(chatId), JSON.stringify(trimmed), { ex: TTL_SECONDS });
  } catch (err) {
    console.error("[memory] 写入失败:", err.message);
  }
}

/**
 * 清除对话记忆
 * @param {string} chatId
 */
export async function clearMemory(chatId) {
  try {
    const redis = getRedis();
    if (!redis) return;
    await redis.del(key(chatId));
  } catch (err) {
    console.error("[memory] 清除失败:", err.message);
  }
}
