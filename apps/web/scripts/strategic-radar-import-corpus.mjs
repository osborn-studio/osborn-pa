#!/usr/bin/env node
// apps/web/scripts/strategic-radar-import-corpus.mjs — local corpus importer
// (requirement §11 Phase B/C). Reads a Markdown source document, computes its
// content hash, and POSTs it to PA Cloud /api/strategic-radar/corpus with the
// dedicated STRATEGIC_RADAR_TOKEN. The corpus layer is content-addressed and
// idempotent, so re-importing the same file is a safe no-op.
//
// Oversized-payload fallback (mirrors strategic-radar-worker.mjs): a large
// baseline document can exceed Vercel's function body limit — the POST returns
// HTTP 413 FUNCTION_PAYLOAD_TOO_LARGE. importCorpusDocument then ingests the
// document directly via the service-role repo it already holds, instead of
// failing. Any other HTTP error still throws.
//
// importCorpusDocument(deps) takes fully injected deps (fetch, repo, env,
// ingestDirect) so it is unit-testable with no network and no filesystem.
// main() wires the real service-role repo, global fetch, env, and reads the
// file + CLI args. Standalone-safety: the only app imports are corpus.js and
// the worker's cleanEnvValue — neither drags in next/headers.

import { readFile } from "node:fs/promises";
import {
  computeContentHash,
  computeCorpusId,
  saveCorpusDocument,
} from "../app/api/lib/strategic-radar/corpus.js";
import { CORPUS_DOC_TYPES } from "../app/api/lib/strategic-radar/schema.js";
import { cleanEnvValue } from "./strategic-radar-worker.mjs";

function nowIso(now) {
  return (now ? new Date(now) : new Date()).toISOString();
}

/**
 * Build the /corpus request body from importer args (no I/O).
 * @param {object} args
 * @returns {{workspace_id: string, document: object, links: object[]}}
 */
export function buildCorpusBody(args) {
  const {
    content,
    docType,
    sourceRef,
    title,
    sourceType = "manual_fact",
    sourceUri,
    supersedes,
    effectiveAt,
    capturedAt,
    metadata,
    links,
    workspaceId = "personal",
    now,
  } = args;

  if (typeof content !== "string" || content.trim().length === 0) {
    throw new Error("importer: --file content is required and must be non-empty");
  }
  if (!CORPUS_DOC_TYPES.includes(docType)) {
    throw new Error(`importer: --doc-type must be one of: ${CORPUS_DOC_TYPES.join(", ")}`);
  }
  if (typeof sourceRef !== "string" || sourceRef.trim().length === 0) {
    throw new Error("importer: --source-ref is required");
  }

  const captured = capturedAt || nowIso(now);
  const document = {
    title: title || sourceRef,
    doc_type: docType,
    source_type: sourceType,
    source_ref: sourceRef,
    content,
    captured_at: captured,
    effective_at: effectiveAt || captured,
  };
  if (sourceUri) document.source_uri = sourceUri;
  if (supersedes) document.supersedes_corpus_id = supersedes;
  if (metadata && typeof metadata === "object") document.metadata = metadata;

  return {
    workspace_id: workspaceId,
    document,
    links: Array.isArray(links) ? links : [],
  };
}

/**
 * Import a single corpus document. Fully injectable for tests.
 * @param {object} deps
 * @param {string} deps.content   the raw document text
 * @param {string} deps.docType   one of CORPUS_DOC_TYPES
 * @param {string} deps.sourceRef stable source reference
 * @param {object} deps.env       { STRATEGIC_RADAR_TOKEN, STRATEGIC_RADAR_PA_BASE_URL }
 * @param {typeof fetch} deps.fetchImpl
 * @param {object} [deps.repo]    service-role repo (413 fallback)
 * @param {Function} [deps.ingestDirect] saveCorpusDocument override (413 fallback)
 * @param {(...a:any)=>void} [deps.log]
 */
export async function importCorpusDocument(deps) {
  const {
    env,
    fetchImpl,
    repo,
    ingestDirect = saveCorpusDocument,
    workspaceId = "personal",
    log = () => {},
  } = deps;

  const body = buildCorpusBody({ ...deps, workspaceId });
  const corpusId = computeCorpusId(body.document.content);
  const baseUrl =
    cleanEnvValue(env?.STRATEGIC_RADAR_PA_BASE_URL) ||
    cleanEnvValue(env?.PA_BASE_URL) ||
    "http://localhost:3000";
  const token = cleanEnvValue(env?.STRATEGIC_RADAR_TOKEN);
  if (!token) throw new Error("importer: STRATEGIC_RADAR_TOKEN must be set");

  const resp = await fetchImpl(`${baseUrl}/api/strategic-radar/corpus`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const text = typeof resp.text === "function" ? await resp.text() : "";
    const oversized = resp.status === 413 || /FUNCTION_PAYLOAD_TOO_LARGE/i.test(text);
    if (oversized) {
      if (!repo) throw new Error(`importer: HTTP 413 and no service-role repo for direct fallback`);
      log(`[corpus-import] payload too large for HTTP (status ${resp.status}); falling back to direct ingest`);
      const result = await ingestDirect(body, { userId: cleanEnvValue(env?.OWNER_USER_ID), workspaceId, repo });
      return { ...result, corpus_id: result.corpus_id || corpusId, fallback: "direct-ingest" };
    }
    throw new Error(`corpus import HTTP ${resp.status}${text ? `: ${text}` : ""}`);
  }

  const json = await resp.json();
  return { ...json, corpus_id: json.corpus_id || corpusId };
}

// ── CLI arg parsing (runtime only) ────────────────────────────────────────
export function parseArgs(argv) {
  const args = { file: argv[0] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--doc-type") args.docType = next();
    else if (a === "--source-ref") args.sourceRef = next();
    else if (a === "--source-type") args.sourceType = next();
    else if (a === "--source-uri") args.sourceUri = next();
    else if (a === "--title") args.title = next();
    else if (a === "--supersedes") args.supersedes = next();
    else if (a === "--links") args.linksFile = next();
    else if (a === "--effective-at") args.effectiveAt = next();
    else if (a === "--workspace") args.workspaceId = next();
  }
  return args;
}

// ── main (runtime only; not exercised by tests) ──────────────────────────
async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.file) {
    throw new Error("usage: strategic-radar-import-corpus.mjs <file.md> --doc-type <t> --source-ref <ref> [--title ...] [--supersedes <corpus_id>] [--links <links.json>] [--effective-at ISO]");
  }
  const content = await readFile(parsed.file, "utf8");
  let links = [];
  if (parsed.linksFile) {
    links = JSON.parse(await readFile(parsed.linksFile, "utf8"));
    if (!Array.isArray(links)) throw new Error("--links file must be a JSON array of {ref_type, ref_id, section_anchor}");
  }

  const env = {
    STRATEGIC_RADAR_PA_BASE_URL: process.env.STRATEGIC_RADAR_PA_BASE_URL,
    PA_BASE_URL: process.env.PA_BASE_URL,
    STRATEGIC_RADAR_TOKEN: process.env.STRATEGIC_RADAR_TOKEN,
    OWNER_USER_ID: process.env.OWNER_USER_ID,
  };

  // The service-role repo is only needed for the 413 fallback path; import it
  // lazily (getSupabase drags in nothing next-specific, but keep main thin).
  const { createRepository } = await import("../app/api/lib/strategic-radar/repository.js");
  const { getSupabase } = await import("../app/api/lib/knowledge/supabase.js");
  const repo = createRepository(getSupabase());

  const result = await importCorpusDocument({
    content,
    docType: parsed.docType,
    sourceRef: parsed.sourceRef,
    sourceType: parsed.sourceType,
    sourceUri: parsed.sourceUri,
    title: parsed.title,
    supersedes: parsed.supersedes,
    effectiveAt: parsed.effectiveAt,
    workspaceId: parsed.workspaceId || "personal",
    links,
    env,
    fetchImpl: globalThis.fetch,
    repo,
    log: console.log,
  });
  console.log(JSON.stringify(result, null, 2));
}

const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error("[corpus-import] fatal:", err);
    process.exitCode = 1;
  });
}
