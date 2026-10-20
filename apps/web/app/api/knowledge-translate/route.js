// app/api/knowledge-translate/route.js — Translate article to bilingual EN/CN
// POST /api/knowledge-translate { id }
// Streams progress, then returns the validated persisted artifact.
// Auth: concrete session user or private integration principal; no owner fallback.
// Access: the `translate` feature grant (second-user design §3.1/§3.2); the owner passes by grant.

import { readTranslationStream, parseCompleteTranslations } from "../lib/knowledge/translation-stream.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { resolveAuthorizedUser } from "../lib/auth/resolve-user.js";
import { featureGranted } from "../lib/auth/feature-flag.js";
import { MAX_SOURCE_BYTES, MAX_ARTIFACT_BYTES, UUID, TRANSLATION_BATCH_SIZE, translationContract, recipeForContract,
  artifactMatches, translationPromptHash, rpcFailure, byteLength, translationError, translationPreflight, readTranslationRequest } from "../lib/knowledge/translation-artifacts.js";
import { resolveTask, complete } from "../lib/llm/client.js";
import { usageRecorder } from "../lib/llm/usage.js";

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

export const maxDuration = 300; // Provider work remains subject to the platform duration limit.

export function createTranslationBatches(blocks, batchSize = TRANSLATION_BATCH_SIZE) {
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
  if (!(await featureGranted("translate", userId))) return Response.json({ error: "Forbidden" }, { status: 403 });
  let id, source, sb, snapshot, contract;
  try {
    id = await readTranslationRequest(request);
    // One snapshot for preflight, every batch and publication (design §8). The recipe comes from
    // the configured primary model, so matching artifacts stay reusable without a provider key.
    snapshot = await resolveTask('translate');
    contract = translationContract(snapshot.primary);
    sb = getServiceSupabase();
    source = await translationPreflight(sb, userId, id, contract);
    if (!source.body.trim()) throw translationError('NOTHING_TO_TRANSLATE', 422);
    if (byteLength(source.body) > MAX_SOURCE_BYTES) throw translationError('TRANSLATION_SOURCE_TOO_LARGE', 413);
  } catch (err) {
    return Response.json({ error: err.status ? err.message : 'TRANSLATION_UNAVAILABLE' }, { status: err.status || 503 });
  }

  const content = source.body;
  const toLang = source.target_language;
  const fromLang = toLang === 'zh' ? 'en' : 'zh';

  const blocks = splitParagraphs(content);
  const translatableBlocks = blocks.map((b, i) => ({ ...b, idx: i })).filter(b => b.type === "p" && b.text.trim().length > 5);

  if (translatableBlocks.length > 500) return Response.json({ error: 'TRANSLATION_TOO_MANY_PARAGRAPHS' }, { status: 413 });

  if (!translatableBlocks.length) return Response.json({ error: 'NOTHING_TO_TRANSLATE' }, { status: 422 });
  const recipe = recipeForContract(contract);
  const systemPrompt = contract.prompts[toLang];   // already adapted for the snapshot model
  const promptHash = translationPromptHash(contract, toLang);
  const existing = source.artifacts.find(a => artifactMatches(a, source, contract, toLang));
  if (!existing && snapshot.attempts[0]?.model_id !== snapshot.primary.model_id) return Response.json({ error: 'LLM_NOT_CONFIGURED' }, { status: 503 });
  const usage = usageRecorder();
  const publish = async body => {
    if (byteLength(body) > MAX_ARTIFACT_BYTES) throw new Error('TRANSLATION_TOO_LARGE');
    const { data, error } = await sb.rpc('knowledge_translation_publish', {
      p_user: userId, p_saved_id: id, p_item_id: source.item_id, p_revision_id: source.revision_id,
      p_body_hash: source.body_hash, p_capture_epoch: source.capture_epoch,
      p_target: toLang, p_recipe: recipe, p_provider: contract.provider, p_model: contract.model,
      p_prompt_hash: promptHash, p_body: body,
    });
    if (error) throw rpcFailure(error);
    if (!data) throw new Error('TRANSLATION_SAVE_FAILED');
    if (!data.ok) throw new Error(data.code || 'TRANSLATION_SOURCE_CONFLICT');
    if (!data.artifact?.id || !artifactMatches(data.artifact, source, contract, toLang)) throw new Error('TRANSLATION_SAVE_FAILED');
    return { ok: true, direction: `${fromLang}→${toLang}`, content: data.artifact.bilingual_body,
      artifact: data.artifact, source_revision: { item_id: source.item_id, revision_id: source.revision_id,
        body_hash: source.body_hash, capture_epoch: source.capture_epoch, target_language: toLang, recipe_version: recipe }, materialization: 'not_implemented' };
  };

  // SSE progress does not extend the platform duration limit.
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
        let outputBytes = byteLength(blocks.map(b => b.text).join('\n\n'));

        for (const { batch, numbered } of batches) {
          const call = await complete({ snapshot, usage, signal: request.signal, userId,
            messages: [{ role: "system", content: systemPrompt }, { role: "user", content: numbered }] })
            .catch(error => { throw new Error(error.code || 'TRANSLATION_PROVIDER_ERROR'); });

          const completedChars = translatedChars;
          let rawTranslation, translations;
          // `sink.usage` is set only once the provider's [DONE] arrived: that usage was billed whatever we decide
          // about the text, so every finish() below settles with it. finish() is awaited on every path: settlement
          // hands a slow RPC to after() only while this request is alive (TokenHub learnings design §5.3).
          const sink = {};
          // Stream phase: termination/provider/caller errors. Validation phase: paragraph numbering.
          try {
            rawTranslation = await readTranslationStream(call.body, (batchChars) => {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ progress: completedChars + batchChars })}\n\n`));
            }, sink);
          } catch (error) {
            await call.finish(false, request.signal.aborted ? 'aborted' : error.message === 'TRANSLATION_INCOMPLETE' ? 'truncated'
              : error.message === 'TRANSLATION_PROVIDER_ERROR' ? 'server_error' : error.name === 'TimeoutError' ? 'timeout'
              : error.name === 'TypeError' || error.name === 'AbortError' ? 'network' : 'invalid_output', sink.usage ?? null);
            throw error;
          }
          try { translations = parseNumberedTranslations(rawTranslation, batch.length); }
          catch (error) { await call.finish(false, 'invalid_output', sink.usage ?? null); throw error; }
          await call.finish(true, undefined, sink.usage ?? null);   // recorded as success only after the paragraphs validate
          translatedChars = completedChars + rawTranslation.length;

          outputBytes += translations.reduce((sum, value) => sum + byteLength(value) + 4, 0);
          if (outputBytes > MAX_ARTIFACT_BYTES) throw new Error('TRANSLATION_TOO_LARGE');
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

        const result = await publish(bilingualContent);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(result)}\n\n`));
        controller.close();
      } catch (err) {
        // Only fixed error codes leave this route; anything else (a transport message, a thrown library error) is
        // collapsed so no upstream or runtime text can reach the browser (Codex design r2).
        const code = typeof err?.message === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(err.message) ? err.message : 'TRANSLATION_FAILED';
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: code })}\n\n`));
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
