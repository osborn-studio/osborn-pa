// app/api/knowledge-briefing/route.js — Daily knowledge briefing
// GET /api/knowledge-briefing?mode=morning|evening
// morning: 7 smartly-picked unread articles (2-min listen), ranked by user interest
// evening: all unread articles overview
// Auth: authenticatedUser + the knowledge_reader grant (second-user design §3.2); reads and the
// daily cache are scoped to the resolved user.

import { getSupabase, getServiceSupabase, applyReadScope } from "../lib/knowledge/supabase.js";
import { buildScope } from "../lib/auth/resolve-user.js";
import { getUserTimezone } from "../lib/user-settings.js";
import { localDateISO } from "../../../lib/i18n/timezone.js";
import { Redis } from "@upstash/redis";
import { createHash } from "node:crypto";
import { authenticatedUser, authFailure } from "../lib/auth/route-auth.js";
import { featureEnabled } from "../lib/auth/feature-flag.js";

// Briefing sources (knowledge loop item 7): the visible Brain summary and the body the Reader
// serves, from the service-only knowledge_briefing_sources RPC. Best-effort: on any failure the
// briefing keeps using the legacy summary/digest fields.
async function briefingSources(userId, savedIds) {
  if (!userId || savedIds.length === 0) return new Map();
  try {
    const request = getServiceSupabase().rpc("knowledge_briefing_sources", {
      p_user: userId, p_saved: savedIds.slice(0, 50), p_machine: await featureEnabled("BRAIN_MACHINE_ENABLED", userId),
    });
    // Bounded: a stalled read falls back to the legacy fields instead of holding the route.
    const { data, error } = await (typeof request?.abortSignal === "function" ? request.abortSignal(AbortSignal.timeout(5000)) : request);
    if (error || !Array.isArray(data)) return new Map();
    return new Map(data.map((row) => [row.saved_id, row]));
  } catch {
    return new Map();
  }
}

// Fingerprint of the Brain summaries a briefing was generated from (null where none was used), so a
// cached briefing is served only while exactly those summaries are still visible.
function analysisKeys(ids, sourceOf) {
  return Object.fromEntries([...ids].sort().map((id) => {
    const summary = sourceOf.get(id)?.analysis_summary;
    return [id, summary ? createHash("sha256").update(summary).digest("hex") : null];
  }));
}

function isChinese(text) {
  const cn = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const total = text.replace(/\s/g, "").length || 1;
  return cn / total > 0.3;
}

export const maxDuration = 60;

export async function GET(request) {
  const auth = await authenticatedUser(request, { feature: "knowledge_reader" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;
  const scope = buildScope({ userId });

  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("mode") || "evening";

  // ── Daily cache: morning briefing generated once per day ──
  let redis = null;
  try {
    const url = process.env.KV_REST_API_URL;
    const token = process.env.KV_REST_API_TOKEN;
    if (url && token) redis = new Redis({ url, token });
  } catch {}

  const today = localDateISO(await getUserTimezone(userId)); // YYYY-MM-DD
  // Keyed by user — a shared key would leak one user's cached briefing
  // to everyone else.
  const cacheKey = `briefing:${userId}:${mode}:${today}`;

  if (redis && mode === "morning") {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        const { _analysisKeys: keys, ...body } = cached;
        const ids = Array.isArray(body.articles) ? body.articles.map((a) => a.id) : [];
        const usedAnalysis = keys && Object.values(keys).some(Boolean);
        // Revalidate Brain-derived text: revocation, changed pins or disabled analysis invalidate it.
        if (!usedAnalysis || JSON.stringify(analysisKeys(ids, await briefingSources(userId, ids))) === JSON.stringify(keys)) {
          return Response.json(body);
        }
      }
    } catch {}
  }

  try {
    const sb = getSupabase();

    // ── Step 1: Get user's reading habits (tag frequency from read articles) ──
    const { data: readArticles } = await applyReadScope(
      sb
        .from("saved_urls")
        .select("tags")
        .not("read_at", "is", null)
        .order("read_at", { ascending: false })
        .limit(100),
      scope
    );

    const tagFreq = {};
    (readArticles || []).forEach(a =>
      (a.tags || []).forEach(t => { tagFreq[t] = (tagFreq[t] || 0) + 1; })
    );

    // ── Step 2: Fetch unread articles ──
    let query = sb
      .from("saved_urls")
      .select("id, title, url, summary, tags, source_name, author, channel, created_at, digest, obsidian_path")
      .is("archived_at", null)
      .is("read_at", null)
      .order("created_at", { ascending: false });

    if (mode === "morning") {
      query = query.limit(50); // fetch more to pick from
    } else {
      query = query.limit(30);
    }

    query = applyReadScope(query, scope);

    const { data: articles, error } = await query;
    if (error) throw error;
    if (!articles?.length) {
      return Response.json({ ok: true, mode, articles: [], total: 0, summary: "所有文章已读完 🎉" });
    }

    let selected = articles;

    if (mode === "morning") {
      // ── Step 3: Smart ranking — score by tag overlap with reading habits ──
      const scored = articles.map(a => {
        let score = 0;
        (a.tags || []).forEach(t => { score += (tagFreq[t] || 0); });
        // Recency boost: articles from last 24h get +5
        const ageH = (Date.now() - new Date(a.created_at)) / 3600000;
        if (ageH < 24) score += 5;
        else if (ageH < 48) score += 2;
        return { ...a, _score: score };
      });

      // Sort by score desc, then by recency
      scored.sort((a, b) => b._score - a._score || new Date(b.created_at) - new Date(a.created_at));

      // Pick top 7 (fits in ~2 min briefing)
      selected = scored.slice(0, 7);
    }
    const sourceOf = await briefingSources(userId, selected.map((a) => a.id));
    selected = selected.map((a) => ({ ...a, _analysis: sourceOf.get(a.id)?.analysis_summary || null, _body: sourceOf.get(a.id)?.body_excerpt || null }));

    // ── Step 4: Generate broadcast-grade briefing for ALL selected articles ──
    if (mode === "morning" && selected.length > 0) {
      const items = selected.map((a, i) => {
        const context = a._analysis ? `\nBrain 摘要: ${a._analysis.slice(0, 400)}`
          : a._body ? `\n正文: ${a._body.slice(0, 400)}`
          : a.summary ? `\n背景: ${a.summary.slice(0, 300)}` : "";
        return `[${i}] 标题: ${a.title || "无标题"}${context}`;
      }).join("\n\n");
      const isZh = selected.some(a => isChinese(a.title || a.summary || ""));

      try {
        const { chatCompletion } = await import("../lib/knowledge/llm.js");

        const raw = await chatCompletion({
          task: "briefing",
          signal: request.signal,
          userId,
          messages: [
            { role: "system", content: isZh
              ? `你是一个专业的晨间知识播报员，像播客主持人一样为听众做每日知识简报。

为每篇文章写一段「播报级摘要」，要求：
- 每篇 100-120 个中文字
- 4-5 句话，节奏清晰，适合听觉吸收
- 第 1 句：用一句吸引人的话引入话题（不要重复标题）
- 第 2-3 句：展开核心内容，说清楚文章讨论了什么、有什么关键发现或观点
- 第 4 句：点明这对读者意味着什么、为什么值得深入阅读
- 最后可以用一句话制造好奇心或悬念
- 用自然口语，像在跟朋友分享有趣的文章
- 绝对不要说「这篇文章」「本文」这种书面用语

输出 JSON：{"items":[{"idx":0,"brief":"..."},...]}`
              : `You are a professional morning knowledge briefer, like a podcast host doing a daily digest.

Write a "broadcast-grade summary" for each article:
- 80-100 English words per article
- 4-5 sentences, clear rhythm, optimized for listening
- Sentence 1: Hook the listener with an intriguing angle (don't repeat the title)
- Sentences 2-3: Unpack the core content — what's discussed, key findings or arguments
- Sentence 4: Why this matters to the reader, why it's worth reading further
- End with a curiosity hook or thought-provoking note
- Natural conversational tone, like sharing articles with a friend
- Never say "this article" or "the author" — speak directly

Output JSON: {"items":[{"idx":0,"brief":"..."},...]}`
            },
            { role: "user", content: items },
          ],
        });

        const parsed = JSON.parse(raw);
        (parsed.items || []).forEach(item => {
          if (item.idx >= 0 && item.idx < selected.length) {
            selected[item.idx]._brief = item.brief;
          }
        });
      } catch (e) {
        console.error("[briefing] batch briefing failed:", e.message);
      }
    }

    // ── Step 5: Build response ──
    const briefingArticles = selected.map(a => ({
      id: a.id,
      title: a.title || "无标题",
      source: a.source_name || a.author || a.channel || "",
      tags: (a.tags || []).slice(0, 3),
      created: a.created_at,
      brief: a._brief || a._analysis?.slice(0, 160) || a.digest?.oneLinerCn || a.digest?.oneLiner || a.summary?.slice(0, 100) || a._body?.slice(0, 100) || "",
    }));

    // Calculate actual TTS duration: Chinese ~250 chars/min, English ~150 words/min
    const totalChars = briefingArticles.reduce((sum, a) => sum + (a.title.length + a.brief.length), 0) + 30; // +30 for intro/outro
    const estimatedMinutes = Math.max(1, Math.round(totalChars / 250));

    // Tag stats from selected
    const tagCounts = {};
    selected.forEach(a => (a.tags || []).forEach(t => { tagCounts[t] = (tagCounts[t] || 0) + 1; }));
    const topTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t]) => t);

    const result = {
      ok: true,
      mode,
      total: articles.length,
      selected: briefingArticles.length,
      estimatedMinutes: estimatedMinutes || 0,
      topTags,
      articles: briefingArticles,
    };

    // Cache morning briefing for the rest of the day
    if (redis && mode === "morning" && briefingArticles.length > 0) {
      const keys = analysisKeys(selected.map((a) => a.id), new Map(selected.map((a) => [a.id, { analysis_summary: a._analysis }])));
      try { await redis.set(cacheKey, { ...result, _analysisKeys: keys }, { ex: 18 * 3600 }); } catch {} // expire at ~midnight
    }

    return Response.json(result);
  } catch (e) {
    console.error("[briefing] error:", e);
    return Response.json({ error: e.message }, { status: 500 });
  }
}
