// app/api/knowledge-translate/route.js — Translate article to bilingual EN/CN
// POST /api/knowledge-translate { id }
// Streams OpenAI response through to client to avoid Vercel timeout.
// Auth: Bearer INBOX_TOKEN

import { readTranslationStream, parseCompleteTranslations, MAX_TRANSLATION_PARAGRAPHS } from "../lib/knowledge/translation-stream.js";
import { getSupabase, enqueue, applyReadScope } from "../lib/knowledge/supabase.js";
import { privilegedAuth } from "../lib/auth/integration-auth.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";

async function auth(request) {
  return privilegedAuth(request);
}

function splitParagraphs(text) {
  if (!text) return [];
  const blocks = [];
  let current = "";
  let inCode = false;
  let inFrontmatter = false;

  for (const line of text.split("\n")) {
    if (line.trim() === "---") {
      if (blocks.length === 0 && !inFrontmatter) { inFrontmatter = true; current += line + "\n"; continue; }
      if (inFrontmatter) { inFrontmatter = false; current += line + "\n"; blocks.push({ type: "meta", text: current }); current = ""; continue; }
    }
    if (inFrontmatter) { current += line + "\n"; continue; }
    if (line.trim().startsWith("```")) {
      if (!inCode) { if (current.trim()) { blocks.push({ type: "p", text: current.trim() }); current = ""; } inCode = true; current = line + "\n"; }
      else { current += line + "\n"; blocks.push({ type: "code", text: current }); current = ""; inCode = false; }
      continue;
    }
    if (inCode) { current += line + "\n"; continue; }
    if (/^!\[.*\]\(.*\)$/.test(line.trim())) { if (current.trim()) { blocks.push({ type: "p", text: current.trim() }); current = ""; } blocks.push({ type: "img", text: line }); continue; }
    if (/^#{1,6} /.test(line)) { if (current.trim()) { blocks.push({ type: "p", text: current.trim() }); current = ""; } blocks.push({ type: "heading", text: line }); continue; }
    if (/^---$/.test(line.trim())) { if (current.trim()) { blocks.push({ type: "p", text: current.trim() }); current = ""; } blocks.push({ type: "hr", text: line }); continue; }
    if (line.trim() === "") { if (current.trim()) { blocks.push({ type: "p", text: current.trim() }); current = ""; } continue; }
    current += (current ? "\n" : "") + line;
  }
  if (current.trim()) blocks.push({ type: "p", text: current.trim() });
  return blocks;
}

function isChinese(text) {
  const cn = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const total = text.replace(/\s/g, "").length || 1;
  return cn / total > 0.3;
}

export const maxDuration = 300; // 5 min — streaming keeps it alive

export function createTranslationBatches(blocks, batchSize = MAX_TRANSLATION_PARAGRAPHS) {
  const batches = [];
  for (let start = 0; start < blocks.length; start += batchSize) {
    const batch = blocks.slice(start, start + batchSize);
    batches.push({
      batch,
      numbered: batch.map((b, i) => `[${i}] ${b.text}`).join("\n\n"),
    });
  }
  return batches;
}

export function parseNumberedTranslations(rawTranslation, expectedCount) {
  return parseCompleteTranslations(rawTranslation, expectedCount);
}

export async function POST(request) {
  if (!(await auth(request))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { userId } = await resolveUserIdOrOwner(request);
  const scope = buildScope({ userId });

  let article;
  try {
    const { id } = await request.json();
    if (!id) return Response.json({ error: "id required" }, { status: 400 });
    const sb = getSupabase();
    const { data, error } = await applyReadScope(sb.from("saved_urls").select("*").eq("id", id), scope).single();
    if (error || !data) return Response.json({ error: "Article not found" }, { status: 404 });
    article = data;
    if (!article.content) return Response.json({ error: "No content to translate" }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }

  const content = article.content;
  const isZh = isChinese(content);
  const fromLang = isZh ? "zh" : "en";
  const toLang = isZh ? "en" : "zh";
  const fromLabel = fromLang === "zh" ? "Chinese" : "English";
  const toLabel = toLang === "zh" ? "Chinese" : "English";

  const blocks = splitParagraphs(content);
  const translatableBlocks = blocks.map((b, i) => ({ ...b, idx: i })).filter(b => b.type === "p" && b.text.trim().length > 5);

  if (translatableBlocks.length === 0) {
    return Response.json({ ok: true, direction: `${fromLang}→${toLang}`, content });
  }

  const systemPrompt = [
    `You are a professional translator. Translate from ${fromLabel} to ${toLabel}.`,
    `The input contains numbered paragraphs like [0], [1], etc.`,
    `Output the translation for each paragraph with the same numbering.`,
    `Preserve the original meaning, tone, and any Markdown formatting.`,
    `Do NOT translate proper nouns, brand names, URLs, or code snippets.`,
    `Output ONLY the translations with their numbers, nothing else.`,
  ].join("\n");

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return Response.json({ error: "OPENAI_API_KEY not configured" }, { status: 500 });

  // Stream OpenAI response through to client as SSE.
  // This keeps the Vercel function alive — no timeout as long as data flows.
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      try {
        const batches = createTranslationBatches(translatableBlocks);
        const allTranslations = new Map();
        let translatedChars = 0;

        for (const { batch, numbered } of batches) {
          const openaiRes = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({
              model: "gpt-4o-mini",
              max_tokens: 16384,
              temperature: 0.3,
              stream: true,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: numbered },
              ],
            }),
          });

          if (!openaiRes.ok) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: `OpenAI ${openaiRes.status}` })}\n\n`));
            controller.close();
            return;
          }

          const completedChars = translatedChars;
          const rawTranslation = await readTranslationStream(openaiRes.body, (batchChars) => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ progress: completedChars + batchChars })}\n\n`));
          });
          translatedChars = completedChars + rawTranslation.length;

          const translations = parseNumberedTranslations(rawTranslation, batch.length);
          batch.forEach((b, j) => { allTranslations.set(b.idx, translations[j]); });
        }

        // Assemble bilingual content
        const bilingualParts = [];
        for (let i = 0; i < blocks.length; i++) {
          bilingualParts.push(blocks[i].text);
          if (allTranslations.has(i) && allTranslations.get(i)) {
            bilingualParts.push("");
            bilingualParts.push(allTranslations.get(i));
          }
        }
        const bilingualContent = bilingualParts.join("\n\n");

        // This legacy route still saves bilingual content in the legacy projection.
        // Separate immutable translation artifacts are a subsequent canonical cutover.
        const sb = getSupabase();
        const { data: savedRows, error: saveError } = await applyReadScope(sb.from("saved_urls").update({ content: bilingualContent }).eq("id", article.id), scope).select("id");
        if (saveError || !Array.isArray(savedRows) || savedRows.length !== 1 || savedRows[0].id !== article.id) throw new Error("TRANSLATION_SAVE_FAILED");

        // Enqueue Obsidian sync
        try {
          const folder = article.obsidian_path || "05-knowledge";
          const filename = (article.title || "untitled").replace(/[\/\\:*?"<>|]/g, "_").slice(0, 80) + ".md";
          await enqueue({
            sourceUrl: article.url, title: article.title, summary: article.summary,
            content: bilingualContent, folder, filename,
            tags: article.tags || [], inputType: "article", channel: article.channel || "reader",
          }, scope);
        } catch (e) { console.warn("[translate] enqueue failed:", e.message); }

        // Send final result
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ok: true, direction: `${fromLang}→${toLang}`, content: bilingualContent })}\n\n`));
        controller.close();
      } catch (err) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: err.message })}\n\n`));
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    },
  });
}
