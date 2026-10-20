// app/api/inbox/route.js
// OpenClaw → osbornpa.com 目标收件箱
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
import { createInboxGoalPayload } from "@osborn-pa/sdk";
import { createInboxService } from "../lib/runtime/composition.js";
import { ownerAdmin } from "../lib/auth/integration-auth.js";

async function auth(request) {
  return ownerAdmin(request);
}

// POST — OpenClaw 推送一条目标
// Alpha 0.8: 优先写 Notion，失败时降级到 Redis（兼容层）
export async function POST(request) {
  const gate = await auth(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  const service = createInboxService();
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  let payload;
  try {
    payload = createInboxGoalPayload(body);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  const { text, column, source, senderDate, senderTz } = payload;

  const { result, error, statusCode = 500 } = await service.processGoal({ text, column, source, senderDate, senderTz });
  if (error) return NextResponse.json({ error }, { status: statusCode });
  return NextResponse.json(result);
}

// GET — 前端拉取并清空（Redis 未连接时静默返回空数组）
export async function GET(request) {
  const gate = await auth(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  const service = createInboxService();
  return NextResponse.json(await service.pullItems());
}
