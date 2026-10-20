// app/api/voice-command/route.js — JARVIS voice command intent parser + executor
// POST /api/voice-command { transcript, context? }

import { NextResponse } from "next/server";
import { ownerAdmin } from "../lib/auth/integration-auth.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { complete } from "../lib/llm/client.js";

const SYSTEM_PROMPT = `你是 OSBORN，一个 JARVIS 风格的个人AI助理。用户会用中文语音跟你说话，你需要：

1. 解析用户意图，输出 JSON 格式
2. response 字段用简短的中文回复，语气像 JARVIS（简洁、专业、略带温度）

可用的 action：
- goal_add: 添加目标。params: text(目标内容), column(today/tomorrow/this_week/next_week/this_month/next_month/this_year/lifetime，默认today)
- goal_done: 完成目标。params: goalIndex(第几个，从1开始), column(哪个列，默认today)
- diary_add: 记日记。params: text(日记内容)
- schedule_query: 查询日程。params: date(ISO日期，默认今天)
- schedule_add: 添加日程。params: title(事件标题), date(ISO日期), timeStart(HH:mm), timeEnd(HH:mm，可选)
- navigate: 导航到页面。params: page(/knowledge 或 /portal 或 /)
- mac_command: 转发给 Mac mini 后台处理。params: text(完整指令)
- unknown: 无法理解。response里友好提示

触发词识别：当用户说的话包含"动用秘密武器"、"动用Mac"、"交给后台"、"深度分析"、"让小龙虾处理"时，action 固定为 mac_command。

今天的日期是 ${new Date().toISOString().split("T")[0]}。

输出严格 JSON，不要加其他文字。`;

export async function POST(request) {
  // Voice commands mutate goals and schedules and forward the private
  // integration credential internally — the caller must be privileged.
  const gate = await ownerAdmin(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  // Billed tenant (spend admission): the same principal the gate accepted — integration bearer
  // maps to the owner, a session to its user. ownerAdmin admits only admins.
  const { userId } = await resolveAuthorizedUser(request);
  try {
    const { transcript } = await request.json();

    if (!transcript || !transcript.trim()) {
      return NextResponse.json({ error: "Empty transcript" }, { status: 400 });
    }

    // Step 1: Parse intent via the voice_command task (unified client, JSON mode)
    let intent;
    try {
      intent = (await complete({ task: "voice_command", signal: request.signal, userId, messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: transcript }] })).json;
    } catch (error) {
      if (error.code === "LLM_NOT_CONFIGURED") return NextResponse.json({ error: "LLM_NOT_CONFIGURED" }, { status: 503 });
      if (error.spend) return NextResponse.json({ error: error.code, message: error.code === "SPEND_LIMIT" ? "今日额度已用完" : "额度不可用" }, { status: error.status });
      if (error.cls === "invalid_output") {
        return NextResponse.json({ action: "unknown", params: {}, response: "抱歉，我没能理解您的指令。您可以说：加目标、记日记、查日程。" });
      }
      return NextResponse.json({ error: error.code || "LLM_FAILED" }, { status: 502 });
    }

    const { action, params = {}, response: jarvisResponse } = intent;

    // Step 2: Execute the action
    let result = { success: true };
    const token = process.env.INTEGRATION_TOKEN || process.env.INBOX_TOKEN;
    const baseUrl = process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : "http://localhost:3000";
    const headers = {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };

    try {
      switch (action) {
        case "goal_add": {
          const res = await fetch(`${baseUrl}/api/notion-goals`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              text: params.text,
              column: params.column || "today",
            }),
          });
          result = await res.json();
          break;
        }

        case "goal_done": {
          // GET current goals, resolve index to ID, then PATCH
          const goalsRes = await fetch(`${baseUrl}/api/notion-goals`, { headers });
          const goals = await goalsRes.json();
          const column = params.column || "today";
          const columnGoals = (goals || []).filter((g) => g.column === column && !g.done);
          const idx = (params.goalIndex || 1) - 1;
          if (columnGoals[idx]) {
            const res = await fetch(
              `${baseUrl}/api/notion-goals?id=${columnGoals[idx].id}`,
              { method: "PATCH", headers, body: JSON.stringify({ done: true }) }
            );
            result = await res.json();
          } else {
            result = { success: false, error: "找不到对应的目标" };
          }
          break;
        }

        case "diary_add": {
          const res = await fetch(`${baseUrl}/api/voice-diary`, {
            method: "POST",
            headers,
            body: JSON.stringify({ text: params.text }),
          });
          result = await res.json();
          break;
        }

        case "schedule_query": {
          const date = params.date || new Date().toISOString().split("T")[0];
          const res = await fetch(`${baseUrl}/api/notion-schedule?date=${date}`, { headers });
          result = await res.json();
          break;
        }

        case "schedule_add": {
          const res = await fetch(`${baseUrl}/api/notion-schedule`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              title: params.title,
              date: params.date,
              timeStart: params.timeStart,
              timeEnd: params.timeEnd,
            }),
          });
          result = await res.json();
          break;
        }

        case "mac_command": {
          // Write to Supabase command queue (if available). The table is
          // RLS-locked to the service role (migration 20260925230000), so this
          // privileged server route uses the service client, never an anon client.
          try {
            const { error } = await getServiceSupabase()
              .from("mac_command_queue")
              .insert({ command: params.text || transcript, status: "pending" });
            if (error) {
              result = { success: false, error: "Mac mini 队列暂不可用" };
            } else {
              result = { success: true, queued: true };
            }
          } catch {
            result = { success: false, error: "Mac mini 桥接尚未配置" };
          }
          break;
        }

        case "navigate": {
          // Navigation is handled client-side
          result = { success: true, navigate: params.page || "/" };
          break;
        }

        default:
          // unknown or unhandled
          result = { success: true };
      }
    } catch (execErr) {
      result = { success: false, error: String(execErr) };
    }

    return NextResponse.json({
      action,
      params,
      response: jarvisResponse || "已完成。",
      result,
    });
  } catch (err) {
    return NextResponse.json({ error: "VOICE_COMMAND_FAILED" }, { status: 500 });
  }
}
