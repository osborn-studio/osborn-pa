// app/api/knowledge-digest-article/route.js — Generate structured content digest
// POST /api/knowledge-digest-article { id }
// Returns JSON with digest. Uses gpt-4o-mini (cheapest, non-streaming for reliability).

import { getSupabase, applyReadScope } from "../lib/knowledge/supabase.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  return (request.headers.get("authorization") || "") === `Bearer ${token}`;
}

function isChinese(text) {
  const cn = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const total = text.replace(/\s/g, "").length || 1;
  return cn / total > 0.3;
}

export const maxDuration = 60;

export async function POST(request) {
  if (!auth(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });

  let article;
  try {
    const { id, force } = await request.json();
    if (!id) return Response.json({ error: "id required" }, { status: 400 });
    const sb = getSupabase();
    const { data, error } = await applyReadScope(sb.from("saved_urls").select("*").eq("id", id), scope).single();
    if (error || !data) return Response.json({ error: "Article not found" }, { status: 404 });
    article = data;

    // Return cached digest if exists (unless force regeneration)
    if (data.digest && !force) {
      return Response.json({ ok: true, digest: data.digest, cached: true });
    }

    if (!data.content && !data.summary) {
      return Response.json({ error: "No content to digest" }, { status: 400 });
    }
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }

  const content = article.content || article.summary || "";
  const isZh = isChinese(content);
  const lang = isZh ? "zh" : "en";

  // Truncate to ~8000 chars for gpt-4o-mini context
  const truncated = content.slice(0, 8000);
  const charCount = content.replace(/\s/g, "").length;
  const readMinutes = Math.max(1, Math.round(charCount / (isZh ? 400 : 1000)));

  const systemPrompt = isZh
    ? `你是一个阅读助手。为用户生成文章的「内容梗概」，帮助用户在正式阅读前快速建立认知框架。

请严格按以下 JSON 格式输出（不要输出其他内容）：
{
  "oneLiner": "一句话概括全文核心（不超过40字）",
  "summary": "文章的详细摘要，200-500字，涵盖主要论点、关键论据和核心结论，语言流畅连贯",
  "keyPoints": ["核心观点1", "核心观点2", "核心观点3"],
  "outline": ["章节/段落概述1", "章节/段落概述2", "..."],
  "takeaway": "读完这篇文章你会获得什么（一句话）"
}

要求：
- oneLiner: 一句话说清楚「这篇文章讲了什么」
- summary: 详细摘要，最少200字，最多500字。要完整概括文章的核心内容、主要论点、关键数据或案例，以及作者的结论。写成连贯的段落，不要用列表
- keyPoints: 3-5个核心观点，每个不超过25字
- outline: 文章的脉络结构，按原文顺序提炼，每项不超过20字，最多8项
- takeaway: 读者读完后的收获`
    : `Generate a bilingual "Content Digest" for pre-reading. The article is in English, but the reader is Chinese. Output BOTH English and Chinese for each field.

Output JSON only:
{
  "oneLiner": "English core summary (max 40 words)",
  "oneLinerCn": "中文一句话概括（30-40字，有信息量）",
  "summary": "Detailed summary in English, 200-500 words. Cover main arguments, key evidence, and conclusions in flowing paragraphs.",
  "summaryCn": "中文详细摘要，200-500字。涵盖主要论点、关键论据和核心结论，写成连贯的段落",
  "keyPoints": ["EN key point 1", "EN key point 2", "EN key point 3"],
  "keyPointsCn": ["中文核心观点1", "中文核心观点2", "中文核心观点3"],
  "outline": ["EN section 1", "EN section 2"],
  "outlineCn": ["中文段落1", "中文段落2"],
  "takeaway": "English takeaway (one sentence)",
  "takeawayCn": "中文收获（一句话）"
}
- summary/summaryCn: MUST be 200-500 words/characters. Cover main arguments, key evidence, data points, and conclusions. Write in flowing paragraphs, not bullet points.
- keyPoints: 3-5 items. outline: max 8 items. Chinese translations should be natural, not literal.`;

  try {
    const { chatCompletion } = await import("../lib/knowledge/llm.js");

    const raw = await chatCompletion({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: `标题: ${article.title || "无标题"}\n\n${truncated}` },
      ],
      max_tokens: 2048,
      temperature: 0.3,
      response_format: { type: "json_object" },
    });

    let digest;
    try {
      digest = JSON.parse(raw);
    } catch (e) {
      console.error("[digest] JSON parse failed:", raw.slice(0, 300));
      return Response.json({ error: "Failed to parse digest JSON" }, { status: 502 });
    }

    // Add metadata
    digest.readMinutes = readMinutes;
    digest.charCount = charCount;
    digest.lang = lang;

    // Cache in Supabase
    try {
      const sb = getSupabase();
      await applyReadScope(sb.from("saved_urls").update({ digest }).eq("id", article.id), scope);
    } catch (e) {
      console.error("[digest] cache save failed:", e.message);
    }

    return Response.json({ ok: true, digest });
  } catch (e) {
    console.error("[digest] error:", e);
    return Response.json({ error: e.message }, { status: 500 });
  }
}
