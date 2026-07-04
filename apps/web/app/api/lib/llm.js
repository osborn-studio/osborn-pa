// app/api/lib/llm.js — LLM 调用封装
// Fallback 链：OpenAI → Qwen (阿里通义) → Gemini
// 策略：按顺序尝试，任一成功即返回，全部失败才报错

const DEFAULT_TIMEOUT = 15_000;
const DEFAULT_MAX_TOKENS = 800;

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

// ── 提供商配置 ──────────────────────────────────────────────────────────────────

function getProviders() {
  const providers = [];

  const openaiKey = process.env.OPENAI_API_KEY;
  if (openaiKey) {
    providers.push({
      name: "openai",
      call: (msgs, opts) => callOpenAICompat(
        openaiKey, "https://api.openai.com/v1/chat/completions",
        opts.model || "gpt-4o-mini", msgs, opts,
      ),
    });
  }

  // Qwen (DashScope OpenAI-compatible endpoint)
  // DASHSCOPE_TEXT_API_KEY 用于文字分类，DASHSCOPE_API_KEY 用于 Vision/通用
  const qwenKey = process.env.DASHSCOPE_TEXT_API_KEY || process.env.DASHSCOPE_API_KEY;
  if (qwenKey) {
    providers.push({
      name: "qwen",
      call: (msgs, opts) => callOpenAICompat(
        qwenKey, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
        opts.qwenModel || "qwen-turbo", msgs, opts,
      ),
    });
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey) {
    providers.push({
      name: "gemini",
      call: (msgs, opts) => callGemini(geminiKey, msgs, opts),
    });
  }

  return providers;
}

// ── OpenAI 兼容调用（OpenAI / Qwen / DeepSeek 共用）─────────────────────────

async function callOpenAICompat(apiKey, endpoint, model, messages, opts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeout);

  const body = {
    model,
    max_tokens: opts.maxTokens,
    temperature: opts.temperature,
    messages,
  };
  if (opts.response_format) body.response_format = opts.response_format;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: controller.signal,
  });

  clearTimeout(timer);

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`${model} ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || "";
}

// ── Gemini 调用 ─────────────────────────────────────────────────────────────────

async function callGemini(apiKey, messages, opts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeout);

  const systemInstruction = messages.find(m => m.role === "system")?.content || "";
  const contents = messages
    .filter(m => m.role !== "system")
    .map(m => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

  const model = opts.geminiModel || "gemini-2.0-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined,
      contents,
      generationConfig: {
        maxOutputTokens: opts.maxTokens,
        temperature: opts.temperature,
      },
    }),
    signal: controller.signal,
  });

  clearTimeout(timer);

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Gemini ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
}

// ── 主入口：带 fallback 的 LLM 调用 ────────────────────────────────────────────

/**
 * 调用 LLM 并返回解析后的 JSON
 * Fallback 链：OpenAI → Qwen → Gemini
 */
export async function callLLM(opts) {
  const {
    system,
    user,
    context = [],
    model,
    qwenModel,
    geminiModel,
    maxTokens = DEFAULT_MAX_TOKENS,
    timeout = DEFAULT_TIMEOUT,
    temperature = 0,
  } = opts;

  const providers = getProviders();
  if (providers.length === 0) {
    return { ok: false, error: "未配置任何 LLM API Key（OPENAI_API_KEY / DASHSCOPE_API_KEY / GEMINI_API_KEY）" };
  }

  const messages = [
    { role: "system", content: system },
    ...context,
    { role: "user", content: user },
  ];

  const callOpts = { model, qwenModel, geminiModel, maxTokens, timeout, temperature };

  const t0 = Date.now();
  for (const provider of providers) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await provider.call(messages, callOpts);

        if (!raw) {
          if (attempt === 0) continue;
          break;
        }

        if (isRefusal(raw)) {
          recordLLMCall({ fn: "callLLM", provider: provider.name, ok: false, reason: "refusal", ms: Date.now() - t0 });
          return { ok: false, error: "refusal", raw, provider: provider.name };
        }

        const parsed = extractJSON(raw);
        if (parsed) {
          recordLLMCall({ fn: "callLLM", provider: provider.name, ok: true, ms: Date.now() - t0 });
          return { ok: true, data: parsed, raw, provider: provider.name };
        }

        if (attempt === 0) {
          console.warn(`[llm/${provider.name}] JSON 提取失败，重试...`);
          continue;
        }
        break;
      } catch (err) {
        const errMsg = err.name === "AbortError" ? "超时" : err.message;
        console.error(`[llm/${provider.name}] attempt ${attempt}: ${errMsg}`);
        if (attempt === 0) continue;
        break;
      }
    }
    console.warn(`[llm] ${provider.name} 失败，尝试下一个 provider...`);
  }

  recordLLMCall({ fn: "callLLM", provider: null, ok: false, reason: "all_failed", ms: Date.now() - t0 });
  return { ok: false, error: "所有 LLM 提供商均失败" };
}

// ── chatCompletion — 原 knowledge/llm.js 的入口，迁入统一 provider 基建 ────────
// （blueprint v2 PR7）语义保持：OpenAI gpt-4o-mini 优先，失败落到 DashScope
// 美区端点；DashScope 不保证支持 response_format，落链时剥离。返回裸字符串，
// 空响应视为失败。knowledge 管线 5 个调用方经 knowledge/llm.js re-export 使用。

const KNOWLEDGE_FALLBACK_URL = "https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions";
const KNOWLEDGE_FALLBACK_MODEL = "qwen3-asr-flash-us";

export async function chatCompletion({ messages, max_tokens = 1024, temperature = 0.3, response_format, timeout = 30_000 }) {
  const openaiKey = process.env.OPENAI_API_KEY;
  const dashscopeKey = process.env.DASHSCOPE_API_KEY;
  const opts = { maxTokens: max_tokens, temperature, timeout, response_format };

  if (openaiKey) {
    const t0 = Date.now();
    try {
      const content = await callOpenAICompat(
        openaiKey, "https://api.openai.com/v1/chat/completions", "gpt-4o-mini", messages, opts,
      );
      if (!content) throw new Error("gpt-4o-mini: empty response");
      recordLLMCall({ fn: "chatCompletion", provider: "openai", model: "gpt-4o-mini", ok: true, ms: Date.now() - t0 });
      return content;
    } catch (e) {
      recordLLMCall({ fn: "chatCompletion", provider: "openai", model: "gpt-4o-mini", ok: false, ms: Date.now() - t0 });
      console.warn("[llm] OpenAI failed, trying Qwen fallback:", e.message);
    }
  }

  if (dashscopeKey) {
    const t0 = Date.now();
    try {
      const content = await callOpenAICompat(
        dashscopeKey, KNOWLEDGE_FALLBACK_URL, KNOWLEDGE_FALLBACK_MODEL, messages,
        { ...opts, response_format: null },
      );
      if (!content) throw new Error(`${KNOWLEDGE_FALLBACK_MODEL}: empty response`);
      recordLLMCall({ fn: "chatCompletion", provider: "qwen", model: KNOWLEDGE_FALLBACK_MODEL, ok: true, ms: Date.now() - t0 });
      return content;
    } catch (e) {
      recordLLMCall({ fn: "chatCompletion", provider: "qwen", model: KNOWLEDGE_FALLBACK_MODEL, ok: false, ms: Date.now() - t0 });
      console.error("[llm] Qwen fallback also failed:", e.message);
      throw e;
    }
  }

  throw new Error("No LLM API key configured (OPENAI_API_KEY or DASHSCOPE_API_KEY)");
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

// ── 工具函数 ────────────────────────────────────────────────────────────────────

export function extractJSON(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* continue */ }
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) {
    try { return JSON.parse(fenced[1].trim()); } catch { /* continue */ }
  }
  const braceMatch = raw.match(/\{[\s\S]*\}/);
  if (braceMatch) {
    try { return JSON.parse(braceMatch[0]); } catch { /* continue */ }
  }
  return null;
}

export function isRefusal(raw) {
  if (!raw) return false;
  const lower = raw.toLowerCase();
  const refusalPatterns = [
    "i cannot", "i can't", "i'm unable", "i am unable",
    "as an ai", "as a language model",
    "无法完成", "不能帮助", "抱歉，我无法", "很抱歉，我不能",
  ];
  return refusalPatterns.some(p => lower.includes(p));
}
