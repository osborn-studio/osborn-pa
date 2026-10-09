// app/api/lib/knowledge/classify.js — LLM content classification
import { callLLM, extractJSON } from "../llm.js";

const CLASSIFY_SYSTEM = `你是 OSBORN 的知识管理助手。分析以下内容，返回 JSON（不要任何额外文字）：
{
  "folder": "选择最合适的一级目录",
  "tags": ["3-5个中文标签"],
  "one_line_summary": "一句话摘要"
}

folder 选择规则：
- "03-projects/qinglvjian" — 青绿简度假村相关
- "03-projects/humaner" — 个人助手产品 osbornpa.com 相关
- "03-projects/idiving" — iDiving 潜水相关
- "05-knowledge" — 通用知识（投资、技术、生活、健康等，默认选这个）
- "00-inbox" — 完全无法判断时`;

const DEFAULT_RESULT = { folder: "00-inbox", tags: [], one_line_summary: "" };

/**
 * Classify content using LLM.
 * @param {{ title: string, content: string }} input
 * @returns {{ folder: string, tags: string[], one_line_summary: string }}
 */
export async function classifyContent({ title, content }, { signal, userId } = {}) {
  // Truncate content for LLM context
  const truncatedContent = content?.slice(0, 3000) || "";

  try {
    const result = await callLLM({
      task: "classify",
      signal,
      userId,
      system: CLASSIFY_SYSTEM,
      user: `标题: ${title}\n\n内容摘要:\n${truncatedContent}`,
    });

    if (!result.ok) {
      console.warn("[classify] LLM failed:", result.error);
      return { ...DEFAULT_RESULT, one_line_summary: title };
    }

    const parsed = extractJSON(result.raw);
    if (!parsed || !parsed.folder) {
      console.warn("[classify] Failed to parse LLM output:", result.raw);
      return { ...DEFAULT_RESULT, one_line_summary: title };
    }

    return {
      folder: parsed.folder || "00-inbox",
      tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 5) : [],
      one_line_summary: parsed.one_line_summary || title,
    };
  } catch (err) {
    console.error("[classify] Error:", err.message);
    return { ...DEFAULT_RESULT, one_line_summary: title };
  }
}

/**
 * Generate title for plain text using LLM.
 */
export async function generateTitle(text, { signal, userId } = {}) {
  try {
    const result = await callLLM({
      task: "title",
      signal,
      userId,
      system: "根据以下文字内容，生成一个简短的中文标题（10字以内）。只返回标题文字，不要任何额外内容。",
      user: text.slice(0, 2000),
    });

    if (result.ok && result.raw?.trim()) {
      return result.raw.trim().replace(/["""]/g, "");
    }
    // Fallback: first 20 chars
    return text.slice(0, 20).replace(/\n/g, " ") + "...";
  } catch {
    return text.slice(0, 20).replace(/\n/g, " ") + "...";
  }
}
