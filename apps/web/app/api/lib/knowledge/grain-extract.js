// app/api/lib/knowledge/grain-extract.js
//
// OSBORN Knowledge Layer M2 — turn a content_item body into citation-ready
// "grains". A grain is smaller than a chunk and larger than a sentence: one
// claim, data point, quote, or conclusion.
//
// The LLM does the semantic split; THIS module owns everything that must be
// deterministic: validation, kind normalization, ordinal assignment, length
// caps, and a paragraph-based fallback. extractGrains() NEVER throws and NEVER
// returns junk — a save's grain enrichment must not depend on the LLM being up.

import { chatCompletion as defaultChatCompletion } from "./llm.js";
import { isSpendRefusal } from "../llm/admission.js";

export const GRAIN_KINDS = ["claim", "data", "quote", "conclusion", "context"];

const MIN_CONTENT_CHARS = 80; // below this there is nothing worth graining
const DEFAULT_MAX_GRAINS = 24;
const MAX_GRAIN_TEXT = 600;

function normalizeKind(kind) {
  const k = typeof kind === "string" ? kind.trim().toLowerCase() : "";
  return GRAIN_KINDS.includes(k) ? k : "context";
}

function cleanText(t) {
  if (typeof t !== "string") return "";
  return t.replace(/\s+/g, " ").trim().slice(0, MAX_GRAIN_TEXT);
}

// Deterministic fallback: split on blank lines into paragraphs, then (for a
// single blob) on sentence boundaries, so we always yield SOME grains.
function paragraphGrains(content, maxGrains) {
  let parts = content
    .split(/\n\s*\n+/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    parts = content
      .split(/(?<=[.!?。！？])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  return parts.slice(0, maxGrains).map((text) => ({ kind: "context", text: text.slice(0, MAX_GRAIN_TEXT) }));
}

function buildPrompt(title, content) {
  const truncated = content.slice(0, 8000);
  const system = `You split an article into citation-ready "grains". A grain is one atomic unit of meaning — a single claim, data point, quoted statement, or conclusion — that could be cited on its own.

Output JSON only:
{ "grains": [ { "kind": "claim|data|quote|conclusion|context", "text": "the atomic statement, self-contained", "quote": "optional exact supporting span from the source" } ] }

Rules: 3-12 grains for a typical article. Each grain must stand alone (resolve pronouns). "data" for numbers/metrics, "quote" for verbatim statements, "conclusion" for takeaways, "claim" for assertions, "context" otherwise. Do not invent facts not in the text.`;
  return [
    { role: "system", content: system },
    { role: "user", content: `Title: ${title || "Untitled"}\n\n${truncated}` },
  ];
}

/**
 * Extract grains from a content item body.
 *
 * @param {{ title?: string, content?: string }} item
 * @param {Object} [opts]
 * @param {Function} [opts.chatCompletion]  injectable LLM call (for tests)
 * @param {number}   [opts.maxGrains]
 * @param {string}   [opts.userId]          tenant billed for the call (spend admission)
 * @returns {Promise<Array<{ ordinal: number, kind: string, text: string, quote?: string }>>}
 */
export async function extractGrains(item = {}, opts = {}) {
  const content = typeof item.content === "string" ? item.content : "";
  if (content.trim().length < MIN_CONTENT_CHARS) return [];

  const maxGrains = opts.maxGrains || DEFAULT_MAX_GRAINS;
  const chatCompletion = opts.chatCompletion || defaultChatCompletion;

  let raw;
  try {
    raw = await chatCompletion({ task: "grain", signal: opts.signal, userId: opts.userId, messages: buildPrompt(item.title, content) });
  } catch (error) {
    if (isSpendRefusal(error)) throw error;   // quota is not a reason to store paragraphs as facts
    return assignOrdinals(paragraphGrains(content, maxGrains));
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return assignOrdinals(paragraphGrains(content, maxGrains));
  }

  const list = Array.isArray(parsed?.grains) ? parsed.grains : [];
  const cleaned = list
    .map((g) => ({ kind: normalizeKind(g?.kind), text: cleanText(g?.text), quote: cleanText(g?.quote) || undefined }))
    .filter((g) => g.text.length > 0)
    .slice(0, maxGrains);

  // LLM returned nothing usable → deterministic fallback rather than an empty
  // item with no citation units.
  if (cleaned.length === 0) return assignOrdinals(paragraphGrains(content, maxGrains));

  return assignOrdinals(cleaned);
}

function assignOrdinals(grains) {
  return grains.map((g, i) => ({ ordinal: i, ...g }));
}

const failure = (code) => Object.assign(new Error(code), { code });

/**
 * Job-mode extraction (knowledge loop item 7). Unlike extractGrains it never falls back to
 * paragraph splitting: an LLM failure throws GRAIN_LLM_FAILED and an unusable response throws
 * GRAIN_OUTPUT_INVALID, so the job retries instead of storing paragraphs as facts. Entries with
 * an unknown kind or empty text are dropped; a quote is kept only if it occurs in the processed
 * source. Returns [] only when the body is too short to grain.
 */
export async function extractGrainsStrict(item = {}, opts = {}) {
  const content = typeof item.content === "string" ? item.content : "";
  if (content.trim().length < MIN_CONTENT_CHARS) return [];
  const maxGrains = opts.maxGrains || DEFAULT_MAX_GRAINS;
  const chatCompletion = opts.chatCompletion || defaultChatCompletion;
  const source = content.slice(0, 8000);
  let raw;
  try {
    raw = await chatCompletion({ task: "grain", signal: opts.signal, usage: opts.usage, userId: opts.userId, messages: buildPrompt(item.title, content) });
  } catch (error) {
    // A spend refusal keeps its code (and whether an earlier attempt of the call may have been
    // billed): the worker defers the job instead of counting a failure.
    throw isSpendRefusal(error) ? Object.assign(failure(error.code), { paid: error.paid === true }) : failure("GRAIN_LLM_FAILED");
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw failure("GRAIN_OUTPUT_INVALID"); }
  const list = Array.isArray(parsed?.grains) ? parsed.grains : [];
  const grains = list
    .filter((g) => g && typeof g === "object" && GRAIN_KINDS.includes(g.kind))
    .map((g) => {
      const quote = cleanText(g.quote);
      return { kind: g.kind, text: cleanText(g.text), quote: quote && source.replace(/\s+/g, " ").includes(quote) ? quote : null };
    })
    .filter((g) => g.text.length > 0)
    .slice(0, maxGrains);
  if (grains.length === 0) throw failure("GRAIN_OUTPUT_INVALID");
  return assignOrdinals(grains);
}
