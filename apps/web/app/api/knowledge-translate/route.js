// app/api/knowledge-translate/route.js — Translate article to bilingual EN/CN
// POST /api/knowledge-translate { id }
// Streams OpenAI response through to client to avoid Vercel timeout.
// Auth: concrete session user or private integration principal; no owner fallback.

import { readTranslationStream, parseCompleteTranslations, MAX_TRANSLATION_PARAGRAPHS } from "../lib/knowledge/translation-stream.js";
import { createHash } from "node:crypto";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { TRANSLATION_RECIPE, TRANSLATION_MODEL, MAX_SOURCE_BYTES, MAX_ARTIFACT_BYTES, UUID,
  byteLength, translationError, translationPreflight, readTranslationRequest } from "../lib/knowledge/translation-artifacts.js";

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
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId || !UUID.test(userId)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  let id, source, sb;
  try {
    id = await readTranslationRequest(request);
    sb = getSupabase();
    source = await translationPreflight(sb, userId, id);
    if (!source.body.trim()) throw translationError('No content to translate', 400);
    if (byteLength(source.body) > MAX_SOURCE_BYTES) throw translationError('TRANSLATION_SOURCE_TOO_LARGE', 413);
  } catch (err) {
    return Response.json({ error: err.status ? err.message : 'TRANSLATION_SCHEMA_UNAVAILABLE' }, { status: err.status || 503 });
  }

  const content = source.body;
  const isZh = isChinese(content);
  const fromLang = isZh ? "zh" : "en";
  const toLang = isZh ? "en" : "zh";
  const fromLabel = fromLang === "zh" ? "Chinese" : "English";
  const toLabel = toLang === "zh" ? "Chinese" : "English";

  const blocks = splitParagraphs(content);
  const translatableBlocks = blocks.map((b, i) => ({ ...b, idx: i })).filter(b => b.type === "p" && b.text.trim().length > 5);

  if (translatableBlocks.length > 500) return Response.json({ error: 'TRANSLATION_TOO_MANY_PARAGRAPHS' }, { status: 413 });

  const systemPrompt = [
    `You are a professional translator. Translate from ${fromLabel} to ${toLabel}.`,
    `The input contains numbered paragraphs like [0], [1], etc.`,
    `Output the translation for each paragraph with the same numbering.`,
    `Preserve the original meaning, tone, and any Markdown formatting.`,
    `Do NOT translate proper nouns, brand names, URLs, or code snippets.`,
    `Output ONLY the translations with their numbers, nothing else.`,
  ].join("\n");

  const promptHash = createHash('sha256').update(systemPrompt).digest('hex');
  const existing = source.artifacts.find(a => a.target_language === toLang && a.recipe_version === TRANSLATION_RECIPE && a.revision_id === source.revision_id);
  const apiKey = process.env.OPENAI_API_KEY;
  if (!existing && translatableBlocks.length && !apiKey) return Response.json({ error: "OPENAI_API_KEY not configured" }, { status: 503 });
  const publish = async body => {
    if (byteLength(body) > MAX_ARTIFACT_BYTES) throw new Error('TRANSLATION_TOO_LARGE');
    const { data, error } = await sb.rpc('knowledge_translation_publish', {
      p_user: userId, p_saved_id: id, p_item_id: source.item_id, p_revision_id: source.revision_id,
      p_body_hash: source.body_hash, p_capture_epoch: source.capture_epoch,
      p_target: toLang, p_recipe: TRANSLATION_RECIPE, p_provider: translatableBlocks.length ? 'openai' : 'none', p_model: translatableBlocks.length ? TRANSLATION_MODEL : 'identity',
      p_prompt_hash: promptHash, p_body: body,
    });
    if (error || !data) throw new Error('TRANSLATION_SAVE_FAILED');
    if (!data.ok) throw new Error(data.code || 'TRANSLATION_SOURCE_CONFLICT');
    if (!data.artifact?.id || data.artifact.revision_id !== source.revision_id
      || data.artifact.body_hash !== source.body_hash || data.artifact.item_id !== source.item_id
      || data.artifact.capture_epoch !== source.capture_epoch || data.artifact.target_language !== toLang
      || data.artifact.recipe_version !== TRANSLATION_RECIPE || typeof data.artifact.bilingual_body !== 'string') throw new Error('TRANSLATION_SAVE_FAILED');
    return { ok: true, direction: `${fromLang}→${toLang}`, content: data.artifact.bilingual_body,
      artifact: data.artifact, source_revision: { item_id: source.item_id, revision_id: source.revision_id,
        body_hash: source.body_hash, capture_epoch: source.capture_epoch }, materialization: 'not_implemented' };
  };

  // Stream OpenAI response through to client as SSE.
  // This keeps the Vercel function alive — no timeout as long as data flows.
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      try {
        if (request.signal.aborted) throw new Error('TRANSLATION_CANCELLED');
        if (existing) {
          const result = await publish(existing.bilingual_body);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(result)}\n\n`));
          controller.close();
          return;
        }
        const batches = createTranslationBatches(translatableBlocks);
        const allTranslations = new Map();
        let translatedChars = 0;

        for (const { batch, numbered } of batches) {
          const openaiRes = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            signal: request.signal,
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({
              model: TRANSLATION_MODEL,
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
          if (translatedChars > MAX_ARTIFACT_BYTES) throw new Error('TRANSLATION_TOO_LARGE');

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

        if (request.signal.aborted) throw new Error('TRANSLATION_CANCELLED');
        const result = await publish(bilingualContent);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(result)}\n\n`));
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
