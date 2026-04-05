// app/api/lib/knowledge/llm.js — Unified LLM helper with fallback
// Primary: OpenAI gpt-4o-mini
// Fallback: Qwen via DashScope (US endpoint)

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const DASHSCOPE_URL = "https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions";
const DASHSCOPE_MODEL = "qwen3-asr-flash-us";

/**
 * Call LLM with automatic fallback.
 * Uses OpenAI-compatible API format for both providers.
 *
 * @param {Object} opts
 * @param {Array} opts.messages - Chat messages
 * @param {number} opts.max_tokens - Max output tokens
 * @param {number} opts.temperature - Temperature
 * @param {Object} [opts.response_format] - e.g. { type: "json_object" }
 * @returns {Promise<string>} - Raw content string from the model
 */
export async function chatCompletion({ messages, max_tokens = 1024, temperature = 0.3, response_format }) {
  const openaiKey = process.env.OPENAI_API_KEY;
  const dashscopeKey = process.env.DASHSCOPE_API_KEY;

  // Try OpenAI first
  if (openaiKey) {
    try {
      const result = await callProvider({
        url: OPENAI_URL,
        apiKey: openaiKey,
        model: "gpt-4o-mini",
        messages,
        max_tokens,
        temperature,
        response_format,
      });
      return result;
    } catch (e) {
      console.warn("[llm] OpenAI failed, trying Qwen fallback:", e.message);
    }
  }

  // Fallback: Qwen via DashScope
  if (dashscopeKey) {
    try {
      // DashScope may not support response_format for all models
      const result = await callProvider({
        url: DASHSCOPE_URL,
        apiKey: dashscopeKey,
        model: DASHSCOPE_MODEL,
        messages,
        max_tokens,
        temperature,
        response_format: null, // strip json_object mode for compatibility
      });
      return result;
    } catch (e) {
      console.error("[llm] Qwen fallback also failed:", e.message);
      throw e;
    }
  }

  throw new Error("No LLM API key configured (OPENAI_API_KEY or DASHSCOPE_API_KEY)");
}

async function callProvider({ url, apiKey, model, messages, max_tokens, temperature, response_format }) {
  const body = {
    model,
    max_tokens,
    temperature,
    messages,
  };
  if (response_format) body.response_format = response_format;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`${model} ${res.status}: ${errText.slice(0, 200)}`);
  }

  const result = await res.json();
  const content = result.choices?.[0]?.message?.content;
  if (!content) throw new Error(`${model}: empty response`);
  return content;
}
