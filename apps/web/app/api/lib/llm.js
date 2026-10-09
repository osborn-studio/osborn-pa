// app/api/lib/llm.js — LLM 调用封装
// 文字任务：callLLM / chatCompletion 是统一客户端（lib/llm/client.js）的适配层，必须带任务名。
// 视觉与音频（callVision / callGeminiVision / callGeminiAudio）不在第一阶段范围内，保持原实现。

import { complete, extractJSON as extract, isRefusal as refusal } from "./llm/client.js";

// ── 调用计量埋点（blueprint v2 PR7，为 Phase 6 entitlements 预热）──────────────
// 默认输出结构化日志行；Phase 6 接 audit_log/quota 时用 setLLMMeter 替换。
let _meter = (event) => {
  try { console.log("[llm.meter]", JSON.stringify(event)); } catch { /* never throw */ }
};

/** Replace the metering sink (e.g. audit_log writer). Pass a function. */
export function setLLMMeter(fn) {
  if (typeof fn === "function") _meter = fn;
}

function recordLLMCall(event) {
  try { _meter(event); } catch { /* metering must never break a call */ }
}

// ── 统一客户端适配（PA 可配置大语言模型，设计 §6）────────────────────────────────
// 调用方只传任务名；模型、温度、输出上限、超时由 /settings/llm 的任务配置决定。
// userId 是计费租户（second-user design §3.5）：没有租户的调用被统一客户端拒绝（SPEND_LIMIT_MISSING）。

export const extractJSON = extract;
export const isRefusal = refusal;

/**
 * Adapter over the unified client (design §6). Return shape unchanged:
 * { ok, data, raw, provider } on success, { ok:false, error } otherwise.
 */
export async function callLLM({ task, system, user, context = [], signal, usage, userId } = {}) {
  if (!task) return { ok: false, error: "LLM_TASK_REQUIRED" };
  const messages = [{ role: "system", content: system }, ...context, { role: "user", content: user }];
  try {
    const r = await complete({ task, messages, signal, usage, userId });
    recordLLMCall({ fn: "callLLM", task, provider: r.provider, model: r.model, ok: true });
    return { ok: true, data: r.json ?? null, raw: r.text, provider: r.provider };
  } catch (error) {
    recordLLMCall({ fn: "callLLM", task, provider: null, ok: false, reason: error.cls });
    return { ok: false, error: error.cls === "refused" ? "refusal" : error.code || "LLM_FAILED" };
  }
}

/** Adapter: returns the raw string, throws on failure (knowledge pipeline semantics). */
export async function chatCompletion({ task, messages, signal, usage, userId } = {}) {
  if (!task) throw new Error("LLM_TASK_REQUIRED");
  const r = await complete({ task, messages, signal, usage, userId });
  recordLLMCall({ fn: "chatCompletion", task, provider: r.provider, model: r.model, ok: true });
  return r.text;
}

// ── Vision 调用（带 fallback）────────────────────────────────────────────────

/**
 * 调用 Vision 模型识别图片
 * Fallback 链：OpenAI GPT-4o → Qwen-VL → Gemini Vision
 */
export async function callVision(systemPrompt, base64Image, mimeType, userText, opts = {}) {
  const timeout = opts.timeout || 30_000;
  const errors = [];
  const t0 = Date.now();
  const metered = (result, provider) => {
    recordLLMCall({ fn: "callVision", provider, ok: !!result.ok, ms: Date.now() - t0 });
    return result;
  };

  // 1. OpenAI GPT-4o-mini Vision
  const openaiKey = process.env.OPENAI_API_KEY;
  if (openaiKey) {
    const result = await callOpenAIVision(openaiKey, systemPrompt, base64Image, mimeType, userText, timeout);
    if (result.ok) return metered({ ...result, provider: "openai" }, "openai");
    errors.push(`openai: ${result.error}`);
    console.warn("[vision] OpenAI 失败，尝试 Qwen-VL...");
  }

  // 2. Qwen-VL (OpenAI-compatible format)
  const qwenKey = process.env.DASHSCOPE_VL_API_KEY || process.env.DASHSCOPE_API_KEY;
  if (qwenKey) {
    const result = await callOpenAIVision(
      qwenKey, systemPrompt, base64Image, mimeType, userText, timeout,
      "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      opts.qwenVisionModel || "qwen-vl-plus",
    );
    if (result.ok) return metered({ ...result, provider: "qwen" }, "qwen");
    errors.push(`qwen: ${result.error}`);
    console.warn("[vision] Qwen-VL 失败，尝试 Gemini...");
  }

  // 3. Gemini Vision
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey) {
    const result = await callGeminiVision(systemPrompt, base64Image, mimeType, userText, { timeout });
    if (result.ok) return metered({ ...result, provider: "gemini" }, "gemini");
    errors.push(`gemini: ${result.error}`);
  }

  return metered({ ok: false, error: `所有 Vision 提供商均失败: ${errors.join("; ")}` }, null);
}

async function callOpenAIVision(apiKey, systemPrompt, base64, mime, userText, timeout, endpoint, model) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    const res = await fetch(endpoint || "https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model || "gpt-4o-mini",
        max_tokens: 500,
        temperature: 0,
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: `data:${mime};base64,${base64}`, detail: "high" } },
              { type: "text", text: userText },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!res.ok) {
      const err = await res.text();
      return { ok: false, error: `${model || "gpt-4o-mini"} ${res.status}: ${err.slice(0, 200)}` };
    }

    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) return { ok: false, error: "Vision 返回空" };
    return { ok: true, text };
  } catch (err) {
    if (err.name === "AbortError") return { ok: false, error: "Vision 超时" };
    return { ok: false, error: err.message };
  }
}

// ── Gemini Vision ───────────────────────────────────────────────────────────────

export async function callGeminiVision(systemPrompt, base64Image, mimeType, userText, opts = {}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { ok: false, error: "GEMINI_API_KEY 未配置" };

  const timeout = opts.timeout || 30_000;
  const model = opts.model || "gemini-2.0-flash";

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    const parts = [
      { inline_data: { mime_type: mimeType, data: base64Image } },
    ];
    if (userText) parts.push({ text: userText });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts }],
        generationConfig: { maxOutputTokens: 500, temperature: 0 },
      }),
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!res.ok) {
      const err = await res.text();
      return { ok: false, error: `Gemini Vision ${res.status}: ${err.slice(0, 200)}` };
    }

    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!text) return { ok: false, error: "Gemini Vision 返回空" };
    return { ok: true, text };
  } catch (err) {
    if (err.name === "AbortError") return { ok: false, error: "Gemini Vision 超时" };
    return { ok: false, error: err.message };
  }
}

// ── Gemini Audio（STT fallback）──────────────────────────────────────────────

export async function callGeminiAudio(base64Audio, mimeType, opts = {}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { ok: false, error: "GEMINI_API_KEY 未配置" };

  const timeout = opts.timeout || 30_000;
  const model = opts.model || "gemini-2.0-flash";

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: "你是语音转文字助手。请将音频内容逐字转写为中文文字。只输出转写结果，不要其他内容。" }],
        },
        contents: [{
          role: "user",
          parts: [{ inline_data: { mime_type: mimeType, data: base64Audio } }],
        }],
        generationConfig: { maxOutputTokens: 500, temperature: 0 },
      }),
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!res.ok) {
      const err = await res.text();
      return { ok: false, error: `Gemini Audio ${res.status}: ${err.slice(0, 200)}` };
    }

    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!text) return { ok: false, error: "Gemini 语音识别返回空" };
    return { ok: true, text };
  } catch (err) {
    if (err.name === "AbortError") return { ok: false, error: "Gemini 语音识别超时" };
    return { ok: false, error: err.message };
  }
}
