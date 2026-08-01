// app/api/reschedule/route.js
// osbornpa.com Alpha 0.9 — 语音改期 NLU
//
// POST /api/reschedule
// Body: { transcript, currentDate, currentTimeStart, currentTitle, today }
// Returns: { date, timeStart, timeEnd, title } — any field may be null if unchanged
//
// 认证：Authorization: Bearer <INBOX_TOKEN>

import { NextResponse } from "next/server";
import { auth, unauthorized } from "../lib/notion";

export async function POST(request) {
  if (!(await auth(request))) return unauthorized();

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "OPENAI_API_KEY 未配置" }, { status: 503 });
  }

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
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        max_tokens: 120,
        temperature: 0,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user",   content: transcript.trim() },
        ],
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      console.error("[reschedule] OpenAI error:", err);
      return NextResponse.json({ error: "OpenAI 调用失败", detail: err }, { status: 502 });
    }

    const data = await res.json();
    const raw = data.choices?.[0]?.message?.content?.trim();
    if (!raw) return NextResponse.json({ error: "空响应" }, { status: 502 });

    const parsed = JSON.parse(raw);
    // sanitize: GPT sometimes returns "null" string instead of null
    for (const k of ["date", "timeStart", "timeEnd", "title"]) {
      if (parsed[k] === "null" || parsed[k] === "") parsed[k] = null;
    }
    return NextResponse.json(parsed);
  } catch (err) {
    console.error("[reschedule] error:", err.message);
    return NextResponse.json({ error: "解析失败", detail: err.message }, { status: 500 });
  }
}
