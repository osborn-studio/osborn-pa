// app/api/inbox/route.js
// OpenClaw → humaner.me 目标收件箱
//
// POST /api/inbox   (需要 Authorization: Bearer <INBOX_TOKEN>)
//   body: { text, column?, source? }
//   → 写入 Redis 队列，等待前端下次加载时拉取
//
// GET /api/inbox    (需要 Authorization: Bearer <INBOX_TOKEN>)
//   → 返回待处理目标列表，并清空队列
//
// 支持两种 Redis 连接方式（任一即可）：
//   1. REDIS_URL — 直连 Redis（ioredis）
//   2. KV_REST_API_URL + KV_REST_API_TOKEN — Vercel KV REST

import { NextResponse } from "next/server";

const INBOX_KEY = "humaner:inbox";

// 统一 Redis 接口：支持 REDIS_URL（直连）或 KV_REST_API（Vercel KV）
async function getRedis() {
  // 优先直连 Redis
  if (process.env.REDIS_URL) {
    try {
      const { default: Redis } = await import("ioredis");
      const client = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
      await client.connect();
      return {
        lpush: (k, v) => client.lpush(k, v),
        ltrim: (k, s, e) => client.ltrim(k, s, e),
        lrange: (k, s, e) => client.lrange(k, s, e),
        del: (k) => client.del(k),
      };
    } catch { /* fall through */ }
  }
  // 回退到 Vercel KV REST
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    try {
      const { kv } = await import("@vercel/kv");
      return kv;
    } catch { /* fall through */ }
  }
  return null;
}

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

// POST — OpenClaw 推送一条目标
// Alpha 0.8: 优先写 Notion，失败时降级到 Redis（兼容层）
export async function POST(request) {
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { text, column = "today", source = "telegram", senderDate, senderTz } = body;
  if (!text?.trim()) {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }

  // ── Notion 优先写 ──────────────────────────────────────────────────────────
  const notionToken = process.env.NOTION_TOKEN;
  const notionDbId = process.env.NOTION_GOALS_DATABASE_ID;
  if (notionToken && notionDbId) {
    try {
      const { Client } = await import("@notionhq/client");
      const notion = new Client({ auth: notionToken });
      const page = await notion.pages.create({
        parent: { database_id: notionDbId },
        properties: {
          Name:   { title: [{ text: { content: text.trim() } }] },
          Column: { select: { name: column } },
          Done:   { checkbox: false },
          Source: { select: { name: source } },
        },
      });
      return NextResponse.json({ ok: true, item: { id: page.id, text: text.trim(), column, source } });
    } catch (err) {
      console.error("[inbox] Notion write failed, falling back to Redis:", err.message);
      // fall through to Redis
    }
  }

  // ── Redis 降级（兼容层）────────────────────────────────────────────────────
  const redis = await getRedis();
  if (!redis) {
    return NextResponse.json({ error: "Both Notion and Redis unavailable" }, { status: 503 });
  }
  const item = {
    id: `oc_${Date.now()}`,
    text: text.trim(),
    column,
    senderDate: senderDate || new Date().toISOString().slice(0, 10),
    senderTz: senderTz || "UTC",
    source,
    createdAt: new Date().toISOString(),
  };
  await redis.lpush(INBOX_KEY, JSON.stringify(item));
  await redis.ltrim(INBOX_KEY, 0, 49);
  return NextResponse.json({ ok: true, item });
}

// GET — 前端拉取并清空（Redis 未连接时静默返回空数组）
export async function GET(request) {
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const redis = await getRedis();
  if (!redis) return NextResponse.json({ items: [] });
  const raw = await redis.lrange(INBOX_KEY, 0, -1);
  if (raw.length > 0) await redis.del(INBOX_KEY);
  const items = raw.map(r => typeof r === "string" ? JSON.parse(r) : r);
  return NextResponse.json({ items });
}
