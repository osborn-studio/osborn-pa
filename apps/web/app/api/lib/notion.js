// app/api/lib/notion.js — 所有 Notion API 路由共享的工具函数
// 包含：鉴权、Notion 客户端初始化、日期工具、schema 验证（带模块级缓存）

import { NextResponse } from "next/server";
import { Client } from "@notionhq/client";
import { DEFAULT_TIMEZONE, localDateISO } from "../../../lib/i18n/timezone.js";

// ── Bearer token 鉴权 ────────────────────────────────────────────────────────
export function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

// ── CRON_SECRET 鉴权（Vercel cron 自动附加此 header）───────────────────────
export function cronAuth(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${secret}`;
}

// ── Notion 客户端 ────────────────────────────────────────────────────────────
export function getNotion(dbEnvKey = "NOTION_GOALS_DATABASE_ID") {
  const token = process.env.NOTION_TOKEN;
  const dbId = process.env[dbEnvKey];
  if (!token || !dbId) return null;
  return { client: new Client({ auth: token }), dbId };
}

// ── 今日日期（YYYY-MM-DD，DEFAULT_TIMEZONE）──────────────────────────────────
// Legacy name kept for the ~20 Notion-era call sites; the Notion layer
// retires with blueprint ADR-006. New code should call localDateISO with
// a resolved user timezone (api/lib/user-settings.js) instead.
export function shanghaiToday() {
  return localDateISO(DEFAULT_TIMEZONE);
}

// ── schema 验证缓存（模块级，避免每次 GET 都 retrieve DB）────────────────────
// key: dbId → { missing: string[], ts: number }
const _schemaCache = {};
const SCHEMA_CACHE_MS = 15 * 60 * 1000; // 15 分钟（约等于 Vercel serverless cold start 生命周期）

export async function validateSchema(client, dbId, requiredSchema) {
  const now = Date.now();
  const cached = _schemaCache[dbId];
  if (cached && now - cached.ts < SCHEMA_CACHE_MS) return cached.missing;

  try {
    const db = await client.databases.retrieve({ database_id: dbId });
    const props = db.properties;
    const missing = [];
    for (const [name, type] of Object.entries(requiredSchema)) {
      if (!props[name]) { missing.push(`${name} (missing)`); continue; }
      if (props[name].type !== type) missing.push(`${name} (expected ${type}, got ${props[name].type})`);
    }
    _schemaCache[dbId] = { missing, ts: now };
    return missing;
  } catch (err) {
    console.error("[notion/validateSchema] error:", err.message);
    return ["cannot_reach_database"];
  }
}

// ── 通用错误响应 ─────────────────────────────────────────────────────────────
export function notionUnavailable(msg = "Notion 连接失败，请稍后重试") {
  return NextResponse.json({ error: "notion_unavailable", message: msg }, { status: 503 });
}

export function unauthorized() {
  return NextResponse.json({ error: "unauthorized", message: "需要 Authorization: Bearer token" }, { status: 401 });
}
