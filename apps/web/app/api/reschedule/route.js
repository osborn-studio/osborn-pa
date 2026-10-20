// app/api/reschedule/route.js
// osbornpa.com Alpha 0.9 — 语音改期 NLU
//
// POST /api/reschedule
// Body: { transcript, currentDate, currentTimeStart, currentTitle, today }
// Returns: { date, timeStart, timeEnd, title } — any field may be null if unchanged
//
// 认证：Authorization: Bearer <INBOX_TOKEN>

import { NextResponse } from "next/server";
import { adminGate, unauthorized } from "../lib/notion";
import { complete } from "../lib/llm/client.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";

export async function POST(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  // Billed tenant (spend admission): the principal the gate accepted; the gate is unchanged.
  const { userId } = await resolveAuthorizedUser(request);

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { transcript, currentDate, currentTimeStart, currentTitle, today } = body;
  if (!transcript?.trim()) {
    return NextResponse.json({ error: "transcript 不能为空" }, { status: 400 });
  }

  const systemPrompt = `你是日程改期解析器。用户用中文语音说出改期意图，你输出 JSON。

今天日期：${today || currentDate}
当前日程：标题="${currentTitle}"，日期=${currentDate}，时间=${currentTimeStart || "全天"}

规则：
- 只输出一行 JSON，不要其他内容
- 格式：{"date":"YYYY-MM-DD","timeStart":"HH:MM","timeEnd":"HH:MM","title":"新标题或null"}
- 未变更的字段保持原值；无法确定时填 null
- 时间用 24 小时制
- 相对日期：明天=+1天，后天=+2天，下周X=下周对应星期X
- 中文时间：上午=AM，下午/晚上=PM，几点=hour:00，几点半=hour:30
- 如果用户只改时间（如"改到下午三点"）日期保持原值
- 如果用户说"取消"或"删除"则返回 {"action":"delete"}`;

  try {
    // Text mode keeps the seed request (no response_format); the validator makes malformed JSON
    // a fallback-eligible invalid_output inside the client instead of a success.
    let raw;
    try {
      raw = (await complete({ task: "reschedule", signal: request.signal, userId, validate: t => JSON.parse(t),
        messages: [{ role: "system", content: systemPrompt }, { role: "user", content: transcript.trim() }] })).text;
    } catch (error) {
      console.error("[reschedule] LLM failed:", error.code);
      return NextResponse.json({ error: error.code === "SPEND_LIMIT" ? "今日额度已用完" : "LLM 调用失败", code: error.code }, { status: error.spend ? error.status : error.code === "LLM_NOT_CONFIGURED" ? 503 : 502 });
    }

    let parsed;
    try { parsed = JSON.parse(raw); } catch { return NextResponse.json({ error: "LLM_INVALID_OUTPUT" }, { status: 502 }); }
    // sanitize: GPT sometimes returns "null" string instead of null
    for (const k of ["date", "timeStart", "timeEnd", "title"]) {
      if (parsed[k] === "null" || parsed[k] === "") parsed[k] = null;
    }
    return NextResponse.json(parsed);
  } catch (err) {
    console.error("[reschedule] error:", err.name);
    return NextResponse.json({ error: "RESCHEDULE_FAILED" }, { status: 500 });
  }
}
