// app/api/auto-gantt/route.js
// osbornpa.com — 甘特图任务 → 目标看板自动推入
//
// GET /api/auto-gantt          — 查看本次会扫描到哪些任务（dry-run，不写入）
// POST /api/auto-gantt         — 执行推送（Vercel Cron 每日调用）
//
// 逻辑：
//   1. 读 projects.json，筛选 owner 包含 GANTT_OWNER（默认 "陈斌"），
//      截止日期在 GANTT_DAYS_AHEAD（默认 14）天内
//   2. 每个符合任务检查 Redis key gantt:pushed:{taskId}
//   3. 未推过的任务 → POST /api/inbox → 标记 Redis key（TTL 60天）
//   4. 返回本次推送摘要
//
// 认证：CRON_SECRET（Vercel Cron 自动注入 Authorization: Bearer <CRON_SECRET>）

import { NextResponse } from "next/server";
import PROJ_DATA from "../../../data/projects.json";
import { getOwnerTimezone } from "../lib/user-settings.js";
import { localDateISO } from "../../../lib/i18n/timezone.js";

const OWNER   = process.env.GANTT_OWNER      || "陈斌";
const DAYS    = parseInt(process.env.GANTT_DAYS_AHEAD || "14", 10);
const PUSHED_TTL = 60 * 24 * 60 * 60; // 60 天（秒）

// ── 认证 ──────────────────────────────────────────────────────────────────────
function cronAuth(request) {
  // Fail-closed: an unset CRON_SECRET must never open the gate — this
  // route previews and mutates project/task state.
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${secret}`;
}

// ── Redis ─────────────────────────────────────────────────────────────────────
async function getRedis() {
  if (process.env.REDIS_URL) {
    try {
      const { default: Redis } = await import("ioredis");
      const client = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
      await client.connect();
      return {
        sismember: (k, v) => client.sismember(k, v),
        sadd:      (k, v) => client.sadd(k, v),
        expire:    (k, t) => client.expire(k, t),
      };
    } catch { /* fall through */ }
  }
  return null;
}

// ── 扫描甘特图任务 ───────────────────────────────────────────────────────────
function scanTasks(today) {
  const todayMs = new Date(today).getTime();
  const cutoff  = todayMs + DAYS * 86400000;

  const tasks = [];
  for (const phase of PROJ_DATA.phases) {
    for (const task of phase.tasks) {
      if (!task.owner.includes(OWNER)) continue;
      const endMs = new Date(task.end).getTime();
      if (endMs < todayMs || endMs > cutoff) continue;
      const daysLeft = Math.ceil((endMs - todayMs) / 86400000);
      tasks.push({
        id:       task.id,
        name:     task.name,
        end:      task.end,
        daysLeft,
        phase:    phase.name,
        milestone: task.milestone || false,
      });
    }
  }
  // 按截止日期升序
  tasks.sort((a, b) => a.end.localeCompare(b.end));
  return tasks;
}

// ── 决定推入哪一列 ────────────────────────────────────────────────────────────
function columnFor(daysLeft) {
  if (daysLeft <= 1)  return "today";
  if (daysLeft <= 3)  return "tomorrow";
  if (daysLeft <= 7)  return "this_week";
  return "this_month";
}

// ── 推送到 Notion Goals ───────────────────────────────────────────────────────
async function pushToInbox(task) {
  const col  = columnFor(task.daysLeft);
  const text = `[${task.id}] ${task.name}（截止 ${task.end}）`;

  const notionToken = process.env.NOTION_TOKEN;
  const notionDbId  = process.env.NOTION_GOALS_DATABASE_ID;
  if (!notionToken || !notionDbId) throw new Error("Notion 未配置");

  const { Client } = await import("@notionhq/client");
  const notion = new Client({ auth: notionToken });
  await notion.pages.create({
    parent: { database_id: notionDbId },
    properties: {
      Name:   { title: [{ text: { content: text } }] },
      Column: { select: { name: col } },
      Done:   { checkbox: false },
      Source: { select: { name: "gantt" } },
    },
  });
  return { text, col };
}

// ── GET — dry-run 预览 ────────────────────────────────────────────────────────
export async function GET(request) {
  if (!cronAuth(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const today = localDateISO(await getOwnerTimezone());
  const tasks = scanTasks(today);
  return NextResponse.json({ today, owner: OWNER, days: DAYS, tasks });
}

// ── POST — 执行推送 ───────────────────────────────────────────────────────────
export async function POST(request) {
  if (!cronAuth(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const today = localDateISO(await getOwnerTimezone());
  const tasks = scanTasks(today);

  const redis   = await getRedis();
  const pushed  = [];
  const skipped = [];

  for (const task of tasks) {
    const redisKey = `gantt:pushed:${task.id}`;

    // Redis dedup：已推过则跳过
    if (redis) {
      const already = await redis.sismember("gantt:pushed", task.id);
      if (already) { skipped.push(task.id); continue; }
    }

    try {
      const result = await pushToInbox(task);
      pushed.push({ id: task.id, ...result });

      // 标记已推送（TTL 60天）
      if (redis) {
        await redis.sadd("gantt:pushed", task.id);
        await redis.expire("gantt:pushed", PUSHED_TTL);
      }
    } catch (err) {
      console.error(`[auto-gantt] push failed for ${task.id}:`, err.message);
    }
  }

  console.log(`[auto-gantt] ${pushed.length} pushed, ${skipped.length} skipped`);
  return NextResponse.json({ ok: true, today, pushed, skipped, total: tasks.length });
}
