// app/api/understand/route.js
// osbornpa.com Phase 3.0 — OSBORN 理解引擎
//
// POST /api/understand
// Body: { input, input_type?, context? }
// Returns: { status, action_taken, summary, details, reply_text }
//
// 纯引擎：文字进、JSON 出。平台无关。
// 认证：Authorization: Bearer <INBOX_TOKEN>

import { NextResponse } from "next/server";
import { adminGate, shanghaiToday, unauthorized } from "../lib/notion";
import { callLLM } from "../lib/llm";
import { usageRecorder } from "../lib/llm/usage.js";
import { getMemory, appendMemory } from "../lib/memory";
import { createUnderstandActionService } from "../lib/runtime/composition.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { isSpendRefusal } from "../lib/llm/admission.js";
import { isCanonicalEnabled } from "../life/_canonical-flag.js";
import {
  buildUnderstandReply,
  buildUnderstandSystemPrompt,
  postProcessUnderstoodResult,
  semanticMatchCandidates,
} from "@osborn-pa/prompt-kit";
import {
  createUnderstandRequestPayload,
  createUnderstandResponsePayload,
} from "@osborn-pa/sdk";

// ── 查询 / 创建动作已下沉到 service ───────────────────────────────────────────

// ── POST handler ────────────────────────────────────────────────────────────────

export async function POST(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  let payload;
  try {
    payload = createUnderstandRequestPayload(body);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }

  const { input, input_type = "text", context: reqContext, dry_run } = payload;

  const today = shanghaiToday();
  const chatId = reqContext?.chat_id || "default";
  const context = { ...reqContext, dry_run: dry_run === true };
  const authorized = isCanonicalEnabled() ? await resolveAuthorizedUser(request) : { userId: null };
  if (isCanonicalEnabled() && !authorized.userId) return unauthorized();
  const understandService = createUnderstandActionService({ userId: authorized.userId, scopeReads: true });

  // 1. 读取对话记忆（只取最近 3 轮=6条，避免长对话噪音干扰分类）
  const fullMemory = await getMemory(chatId);
  const memory = fullMemory.slice(-6);

  // 2. LLM 分类（用户输入前加提示，让 LLM 聚焦在当前消息）
  const userMsg = memory.length > 0
    ? `[用户最新消息，请根据此消息分类] ${input.trim()}`
    : input.trim();
  // One usage recorder and the request signal for classification and semantic matching. The
  // billed tenant is the authorized user; with the canonical flag off the gate above still holds
  // and the same resolver names the tenant (integration bearer → owner, session → that user).
  const billing = authorized.userId ? authorized : await resolveAuthorizedUser(request);
  const usage = usageRecorder();
  const llm = (opts) => callLLM({ ...opts, signal: request.signal, usage, userId: billing.userId });
  const llmResult = await llm({
    task: "understand",
    system: buildUnderstandSystemPrompt(today),
    user: userMsg,
    context: memory,
  });

  // LLM 失败时优雅降级为 unknown（而不是返回 500 错误）
  let classified;
  if (!llmResult.ok) {
    if (llmResult.error === "LLM_NOT_CONFIGURED") {
      return NextResponse.json({
        status: "error",
        reply_text: "OSBORN 服务未配置，请联系管理员。",
        error: llmResult.error,
      }, { status: 503 });
    }
    // 额度用尽不是"没听懂"（second-user design §3.5）：明确告知，换个说法也无济于事。
    if (isSpendRefusal({ code: llmResult.error })) {
      return NextResponse.json({
        status: "error",
        reply_text: llmResult.error === "SPEND_LIMIT" ? "今日额度已用完，明天再试。" : "额度不可用，请联系管理员。",
        error: llmResult.error,
      }, { status: llmResult.error === "SPEND_LIMIT" ? 429 : llmResult.error === "SPEND_LIMIT_MISSING" ? 403 : 503 });
    }
    // 所有其他 LLM 失败（JSON 解析失败、超时、refusal 等）→ 降级为 unknown
    console.warn("[understand] LLM 失败，降级为 unknown:", llmResult.error);
    classified = {
      type: "unknown",
      data: {
        message: llmResult.error === "refusal"
          ? "OSBORN 暂时无法处理这个请求，请换个方式描述。"
          : "没有完全理解你的意思，能再说得具体一些吗？",
      },
    };
  } else {
    // 3. 规则引擎后处理
    classified = postProcessUnderstoodResult(llmResult.data, today);
  }
  const { type, data } = classified;

  // 4. 执行动作
  let actionResult = {};
  try {
    switch (type) {
      case "schedule": {
        const pageId = await understandService.createSchedule(data, context);
        actionResult = { pageId, action_taken: "创建日程" };
        break;
      }
      case "goal": {
        const pageId = await understandService.createGoal(data, context);
        actionResult = { pageId, action_taken: "创建目标" };
        break;
      }
      case "query": {
        if (data.query_type === "goal") {
          const goals = await understandService.queryGoals(data);
          actionResult = { action_taken: "查询目标", goals };
        } else {
          const schedules = await understandService.querySchedule(data);
          actionResult = { action_taken: "查询日程", schedules };
        }
        break;
      }
      case "update":
        actionResult = await understandService.update(data, today, {
          semanticMatch: (keyword, candidates) => semanticMatchCandidates(keyword, candidates, { callLLM: llm }),
        });
        break;
      case "delete":
        actionResult = await understandService.delete(data, today, {
          semanticMatch: (keyword, candidates) => semanticMatchCandidates(keyword, candidates, { callLLM: llm }),
        });
        break;
      case "correction":
        actionResult = await understandService.correct(data, fullMemory);
        break;
      case "unknown":
      default:
        actionResult = { action_taken: "无法识别" };
        break;
    }
  } catch (err) {
    console.error("[understand] 执行失败:", err.message);
    return NextResponse.json({
      status: "error",
      reply_text: `执行失败：${err.message}`,
      error: err.message,
    }, { status: 503 });
  }

  // 5. 生成回复
  const replyText = buildUnderstandReply(type, data, actionResult);

  // 6. 保存对话记忆（附带 page_id 供纠正时使用）
  const memoryReply = actionResult.pageId
    ? `${replyText}\n[page_id:${actionResult.pageId}][type:${type}]`
    : replyText;
  await appendMemory(chatId, input.trim(), memoryReply);

  // 7. 返回结果
  return NextResponse.json(createUnderstandResponsePayload({
    status: "success",
    action_taken: actionResult.action_taken,
    summary: replyText,
    reply_text: replyText,
    details: { type, ...data },
    ...(actionResult.pageId && { page_id: actionResult.pageId }),
    ...(actionResult.schedules && { schedules: actionResult.schedules }),
    ...(actionResult.goals && { goals: actionResult.goals }),
  }));
}
