// __tests__/strategic-radar-corpus.test.js
// Baseline corpus layer (requirement §11 + Phase B §14). Exercises the pure
// corpus validators, repository corpus methods, the saveCorpusDocument /
// getCorpusDocument / listCorpusManifests services, the current-API overview
// extension, and the standalone importer — all against an in-memory Supabase
// double (same shape as the ingest/api tests, extended with the two corpus
// tables). Fixtures are SYNTHETIC: no real people, companies, or numbers.

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";

import {
  CORPUS_DOC_TYPES,
  CORPUS_REF_TYPES,
  CORPUS_CONTENT_MAX_BYTES,
  validateCorpusDocument,
  validateCorpusLink,
} from "../app/api/lib/strategic-radar/schema.js";
import {
  computeContentHash,
  computeCorpusId,
  saveCorpusDocument,
  getCorpusDocument,
  listCorpusManifests,
  computeLatestOverview,
} from "../app/api/lib/strategic-radar/corpus.js";
import { createRepository } from "../app/api/lib/strategic-radar/repository.js";
import { getCurrentRadar } from "../app/api/lib/strategic-radar/current.js";
import { importCorpusDocument } from "../scripts/strategic-radar-import-corpus.mjs";

const A = "aaaaaaaa-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-0000-0000-000000000002";

// ── In-memory Supabase double (5 radar tables + 2 corpus tables) ──────────
function makeDb() {
  const tables = {
    strategic_radar_runs: [],
    strategic_radar_snapshots: [],
    strategic_radar_signals: [],
    strategic_radar_insights: [],
    strategic_radar_decisions: [],
    strategic_radar_corpus_documents: [],
    strategic_radar_corpus_links: [],
  };
  let idc = 0;
  function from(name) {
    const rows = tables[name];
    let mode = null;
    let payload = null;
    const filters = [];
    const predicates = [];
    let orderBy = null;
    let limitN = null;
    const match = (r) => filters.every(([c, v]) => r[c] === v) && predicates.every((p) => p(r));
    const api = {
      select() { return api; },
      insert(p) { mode = "insert"; payload = p; return api; },
      update(p) { mode = "update"; payload = p; return api; },
      delete() { mode = "delete"; return api; },
      eq(c, v) { filters.push([c, v]); return api; },
      in(c, vals) { predicates.push((r) => Array.isArray(vals) && vals.includes(r[c])); return api; },
      order(c, o) { orderBy = [c, o]; return api; },
      limit(n) { limitN = n; return api; },
      _run() {
        if (mode === "insert") {
          const arr = Array.isArray(payload) ? payload : [payload];
          return arr.map((p) => { const row = { id: `row_${++idc}`, ...p }; rows.push(row); return row; });
        }
        let sel = rows.filter(match);
        if (mode === "update") { sel.forEach((r) => Object.assign(r, payload)); return sel; }
        if (mode === "delete") { for (const r of sel) rows.splice(rows.indexOf(r), 1); return sel; }
        if (orderBy) {
          const [c, o] = orderBy;
          const dir = o?.ascending === false ? -1 : 1;
          sel = [...sel].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * dir);
        }
        if (limitN != null) sel = sel.slice(0, limitN);
        return sel;
      },
      single() { const rs = api._run(); return Promise.resolve({ data: rs[0] ?? null, error: null }); },
      maybeSingle() { const rs = api._run(); return Promise.resolve({ data: rs[0] ?? null, error: null }); },
      then(res) { const rs = api._run(); return res({ data: rs, error: null }); },
    };
    return api;
  }
  return { from, _tables: tables };
}

const CONTENT = "# Synthetic baseline\n\nStrategic notes about widget workflows.\n";

function doc(over = {}) {
  return {
    title: "Synthetic Baseline 2026",
    doc_type: "baseline",
    source_type: "manual_fact",
    source_ref: "baseline-corpus/2026-synthetic.md",
    content: CONTENT,
    captured_at: "2026-07-14T10:00:00Z",
    ...over,
  };
}

let db;
let repo;
const ctx = { userId: A, workspaceId: "personal" };
beforeEach(() => {
  db = makeDb();
  repo = createRepository(db);
});

// ── Pure validators + hash ────────────────────────────────────────────────
describe("corpus schema validators", () => {
  it("exposes the doc_type + ref_type enums and the size cap", () => {
    expect(CORPUS_DOC_TYPES).toEqual(["baseline", "overview", "correction", "strategy-doc"]);
    expect(CORPUS_REF_TYPES).toEqual(["signal", "insight"]);
    expect(CORPUS_CONTENT_MAX_BYTES).toBe(512 * 1024);
  });

  it("accepts a well-formed document", () => {
    expect(validateCorpusDocument(doc()).ok).toBe(true);
  });

  it("rejects an unknown doc_type", () => {
    const r = validateCorpusDocument(doc({ doc_type: "nonsense" }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/doc_type/);
  });

  it("rejects empty content and a missing captured_at", () => {
    expect(validateCorpusDocument(doc({ content: "" })).ok).toBe(false);
    expect(validateCorpusDocument(doc({ captured_at: "" })).ok).toBe(false);
  });

  it("rejects a non-positive version", () => {
    expect(validateCorpusDocument(doc({ version: 0 })).ok).toBe(false);
  });

  it("validates a link's ref_type enum", () => {
    expect(validateCorpusLink({ ref_type: "signal", ref_id: "sig_1" }).ok).toBe(true);
    expect(validateCorpusLink({ ref_type: "widget", ref_id: "x" }).ok).toBe(false);
    expect(validateCorpusLink({ ref_type: "insight", ref_id: "" }).ok).toBe(false);
  });
});

describe("content hashing", () => {
  it("computeContentHash is the sha256 hex of the content", () => {
    const expected = createHash("sha256").update(CONTENT, "utf8").digest("hex");
    expect(computeContentHash(CONTENT)).toBe(expected);
  });
  it("computeCorpusId is 'cor_' + the content hash and is deterministic", () => {
    const id = computeCorpusId(CONTENT);
    expect(id).toBe(`cor_${computeContentHash(CONTENT)}`);
    expect(computeCorpusId(CONTENT)).toBe(id);
  });
  it("different content yields a different corpus_id", () => {
    expect(computeCorpusId(CONTENT)).not.toBe(computeCorpusId(`${CONTENT}x`));
  });
});

// ── repository corpus methods ─────────────────────────────────────────────
describe("repository corpus methods", () => {
  it("inserts and finds a document by content_hash and corpus_id", async () => {
    const hash = computeContentHash(CONTENT);
    const corpusId = computeCorpusId(CONTENT);
    await repo.insertCorpusDocument({
      user_id: A, workspace_id: "personal", corpus_id: corpusId, title: "t",
      doc_type: "baseline", source_type: "manual_fact", source_ref: "r",
      version: 1, content_hash: hash, content: CONTENT,
      captured_at: "2026-07-14T10:00:00Z", effective_at: "2026-07-14T10:00:00Z",
      sensitivity: "private", metadata: {},
    });
    expect((await repo.findCorpusDocumentByContentHash(A, "personal", hash)).corpus_id).toBe(corpusId);
    expect((await repo.findCorpusDocumentByCorpusId(A, "personal", corpusId)).content_hash).toBe(hash);
    expect(await repo.findCorpusDocumentByContentHash(B, "personal", hash)).toBeNull();
  });
});

// ── saveCorpusDocument ────────────────────────────────────────────────────
describe("saveCorpusDocument", () => {
  it("inserts a new document and returns the computed corpus_id", async () => {
    const res = await saveCorpusDocument({ document: doc() }, ctx, repo);
    expect(res.ok).toBe(true);
    expect(res.duplicate).toBe(false);
    expect(res.corpus_id).toBe(computeCorpusId(CONTENT));
    const row = db._tables.strategic_radar_corpus_documents[0];
    expect(row.content_hash).toBe(computeContentHash(CONTENT));
    expect(row.effective_at).toBe("2026-07-14T10:00:00Z"); // defaults to captured_at
    expect(row.user_id).toBe(A);
    expect(row.sensitivity).toBe("private");
  });

  it("re-importing identical content is an idempotent no-op (duplicate:true)", async () => {
    await saveCorpusDocument({ document: doc() }, ctx, repo);
    const res2 = await saveCorpusDocument({ document: doc() }, ctx, repo);
    expect(res2.duplicate).toBe(true);
    expect(res2.corpus_id).toBe(computeCorpusId(CONTENT));
    expect(db._tables.strategic_radar_corpus_documents).toHaveLength(1);
  });

  it("a correction is a NEW document that points at the old one via supersedes", async () => {
    const first = await saveCorpusDocument({ document: doc() }, ctx, repo);
    const corrected = "# Synthetic baseline\n\nCorrected widget workflow numbers.\n";
    const res2 = await saveCorpusDocument(
      { document: doc({ doc_type: "correction", content: corrected, supersedes_corpus_id: first.corpus_id }) },
      ctx, repo,
    );
    expect(res2.duplicate).toBe(false);
    expect(db._tables.strategic_radar_corpus_documents).toHaveLength(2);
    const oldRow = db._tables.strategic_radar_corpus_documents.find((r) => r.corpus_id === first.corpus_id);
    expect(oldRow.content).toBe(CONTENT); // original never mutated
    const newRow = db._tables.strategic_radar_corpus_documents.find((r) => r.corpus_id === res2.corpus_id);
    expect(newRow.supersedes_corpus_id).toBe(first.corpus_id);
  });

  it("rejects a mutation: same corpus_id, different content_hash → 409", async () => {
    // Seed a tampered row: corpus_id derived from CONTENT but a mismatched hash.
    await repo.insertCorpusDocument({
      user_id: A, workspace_id: "personal", corpus_id: computeCorpusId(CONTENT),
      title: "t", doc_type: "baseline", source_type: "manual_fact", source_ref: "r",
      version: 1, content_hash: "tampered-hash", content: "old", captured_at: "2026-07-14T10:00:00Z",
      effective_at: "2026-07-14T10:00:00Z", sensitivity: "private", metadata: {},
    });
    await expect(saveCorpusDocument({ document: doc() }, ctx, repo)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("rejects content over the 512KB cap with a 413", async () => {
    const big = "x".repeat(CORPUS_CONTENT_MAX_BYTES + 1);
    await expect(saveCorpusDocument({ document: doc({ content: big }) }, ctx, repo)).rejects.toMatchObject({
      statusCode: 413,
    });
  });

  it("rejects an invalid doc_type with a 400", async () => {
    await expect(saveCorpusDocument({ document: doc({ doc_type: "bogus" }) }, ctx, repo)).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("inserts links on first import and reports links_inserted", async () => {
    const res = await saveCorpusDocument(
      { document: doc(), links: [
        { ref_type: "signal", ref_id: "sig_1", section_anchor: "6.1" },
        { ref_type: "insight", ref_id: "ins_1" },
      ] },
      ctx, repo,
    );
    expect(res.links_inserted).toBe(2);
    expect(db._tables.strategic_radar_corpus_links).toHaveLength(2);
  });

  it("upserts links idempotently even on a duplicate document import", async () => {
    await saveCorpusDocument(
      { document: doc(), links: [{ ref_type: "signal", ref_id: "sig_1", section_anchor: "6.1" }] },
      ctx, repo,
    );
    // Re-import identical content but with one repeat link + one new link.
    const res2 = await saveCorpusDocument(
      { document: doc(), links: [
        { ref_type: "signal", ref_id: "sig_1", section_anchor: "6.1" }, // dup
        { ref_type: "insight", ref_id: "ins_9" }, // new
      ] },
      ctx, repo,
    );
    expect(res2.duplicate).toBe(true);
    expect(res2.links_inserted).toBe(1); // only the new one
    expect(db._tables.strategic_radar_corpus_links).toHaveLength(2);
  });

  it("rejects a link with an invalid ref_type (400)", async () => {
    await expect(
      saveCorpusDocument({ document: doc(), links: [{ ref_type: "nope", ref_id: "x" }] }, ctx, repo),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

// ── getCorpusDocument (single, with content + links + superseded_by) ───────
describe("getCorpusDocument", () => {
  it("returns the full document, its links, and superseded_by=null when live", async () => {
    const { corpus_id } = await saveCorpusDocument(
      { document: doc(), links: [{ ref_type: "signal", ref_id: "sig_1" }] },
      ctx, repo,
    );
    const res = await getCorpusDocument(ctx, repo, { corpusId: corpus_id });
    expect(res.document.corpus_id).toBe(corpus_id);
    expect(res.document.content).toBe(CONTENT);
    expect(res.links).toHaveLength(1);
    expect(res.superseded_by).toBeNull();
  });

  it("resolves superseded_by to the correcting document's corpus_id", async () => {
    const first = await saveCorpusDocument({ document: doc() }, ctx, repo);
    const corrected = "corrected body\n";
    const second = await saveCorpusDocument(
      { document: doc({ doc_type: "correction", content: corrected, supersedes_corpus_id: first.corpus_id }) },
      ctx, repo,
    );
    const res = await getCorpusDocument(ctx, repo, { corpusId: first.corpus_id });
    expect(res.superseded_by).toBe(second.corpus_id);
  });

  it("returns null document when not found", async () => {
    const res = await getCorpusDocument(ctx, repo, { corpusId: "cor_missing" });
    expect(res.document).toBeNull();
  });
});

// ── listCorpusManifests (no content, newest-first, superseded_by) ─────────
describe("listCorpusManifests", () => {
  it("returns manifests without content, newest-first, with superseded_by", async () => {
    const first = await saveCorpusDocument(
      { document: doc({ effective_at: "2026-07-14T10:00:00Z" }) }, ctx, repo,
    );
    const second = await saveCorpusDocument(
      { document: doc({ doc_type: "correction", content: "newer\n", effective_at: "2026-07-15T10:00:00Z",
        supersedes_corpus_id: first.corpus_id }) },
      ctx, repo,
    );
    const res = await listCorpusManifests(ctx, repo, {});
    expect(res.documents.map((d) => d.corpus_id)).toEqual([second.corpus_id, first.corpus_id]);
    expect(res.documents[0]).not.toHaveProperty("content");
    const firstManifest = res.documents.find((d) => d.corpus_id === first.corpus_id);
    expect(firstManifest.superseded_by).toBe(second.corpus_id);
    const secondManifest = res.documents.find((d) => d.corpus_id === second.corpus_id);
    expect(secondManifest.superseded_by).toBeNull();
  });

  it("filters by doc_type", async () => {
    await saveCorpusDocument({ document: doc() }, ctx, repo); // baseline
    await saveCorpusDocument(
      { document: doc({ doc_type: "overview", content: "overview body\n" }) }, ctx, repo,
    );
    const res = await listCorpusManifests(ctx, repo, { docType: "overview" });
    expect(res.documents).toHaveLength(1);
    expect(res.documents[0].doc_type).toBe("overview");
  });

  it("scopes to the requesting user", async () => {
    await saveCorpusDocument({ document: doc() }, { userId: B, workspaceId: "personal" }, repo);
    const res = await listCorpusManifests(ctx, repo, {});
    expect(res.documents).toEqual([]);
  });
});

// ── current-API overview extension ────────────────────────────────────────
describe("computeLatestOverview + current overview", () => {
  it("returns null when there is no overview document", async () => {
    expect(await computeLatestOverview(ctx, repo)).toBeNull();
  });

  it("returns the latest non-superseded overview's corpus_id/effective_at/metadata", async () => {
    const older = await saveCorpusDocument(
      { document: doc({ doc_type: "overview", content: "overview v1\n", effective_at: "2026-07-14T00:00:00Z",
        metadata: { verdict: "v1" } }) },
      ctx, repo,
    );
    const newer = await saveCorpusDocument(
      { document: doc({ doc_type: "overview", content: "overview v2\n", effective_at: "2026-07-15T00:00:00Z",
        supersedes_corpus_id: older.corpus_id, metadata: { verdict: "v2", motifs: ["m1"] } }) },
      ctx, repo,
    );
    const ov = await computeLatestOverview(ctx, repo);
    expect(ov.corpus_id).toBe(newer.corpus_id);
    expect(ov.effective_at).toBe("2026-07-15T00:00:00Z");
    expect(ov.metadata).toEqual({ verdict: "v2", motifs: ["m1"] });
  });

  it("getCurrentRadar exposes the overview field (null when none, populated when present)", async () => {
    const noOv = await getCurrentRadar(ctx, repo, { now: "2026-07-15T12:00:00Z" });
    expect(noOv.overview).toBeNull();
    await saveCorpusDocument(
      { document: doc({ doc_type: "overview", content: "the overview\n", metadata: { verdict: "hold" } }) },
      ctx, repo,
    );
    const withOv = await getCurrentRadar(ctx, repo, { now: "2026-07-15T12:00:00Z" });
    expect(withOv.overview.metadata).toEqual({ verdict: "hold" });
  });
});

// ── importer (standalone, injected deps) ──────────────────────────────────
describe("importCorpusDocument", () => {
  const env = { STRATEGIC_RADAR_TOKEN: "tok", STRATEGIC_RADAR_PA_BASE_URL: "https://pa.example" };

  it("POSTs the computed document to /corpus and returns the response", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ ok: true, duplicate: false, corpus_id: computeCorpusId(CONTENT) }) };
    };
    const res = await importCorpusDocument({
      content: CONTENT, docType: "baseline", sourceRef: "baseline-corpus/x.md",
      title: "Synthetic", env, fetchImpl,
    });
    expect(res.corpus_id).toBe(computeCorpusId(CONTENT));
    expect(calls[0].url).toBe("https://pa.example/api/strategic-radar/corpus");
    expect(calls[0].init.headers.authorization).toBe("Bearer tok");
    const body = JSON.parse(calls[0].init.body);
    expect(body.document.content).toBe(CONTENT);
    expect(body.document.doc_type).toBe("baseline");
  });

  it("is hash-idempotent: identical content posts the same corpus_id", async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push(JSON.parse(init.body).document.content);
      return { ok: true, status: 200, json: async () => ({ ok: true, corpus_id: computeCorpusId(CONTENT) }) };
    };
    const r1 = await importCorpusDocument({ content: CONTENT, docType: "baseline", sourceRef: "r", env, fetchImpl });
    const r2 = await importCorpusDocument({ content: CONTENT, docType: "baseline", sourceRef: "r", env, fetchImpl });
    expect(r1.corpus_id).toBe(r2.corpus_id);
  });

  it("falls back to a direct repository ingest on HTTP 413", async () => {
    const fetchImpl = async () => ({ ok: false, status: 413, text: async () => "FUNCTION_PAYLOAD_TOO_LARGE" });
    const injected = [];
    const ingestDirect = async (input, directCtx) => {
      injected.push({ input, directCtx });
      return { ok: true, duplicate: false, corpus_id: computeCorpusId(CONTENT) };
    };
    const res = await importCorpusDocument({
      content: CONTENT, docType: "baseline", sourceRef: "r", env, fetchImpl,
      repo, ingestDirect,
    });
    expect(res.fallback).toBe("direct-ingest");
    expect(injected).toHaveLength(1);
    expect(injected[0].input.document.content).toBe(CONTENT);
    expect(injected[0].directCtx.repo).toBe(repo);
  });

  it("throws on a non-413 HTTP error", async () => {
    const fetchImpl = async () => ({ ok: false, status: 500, text: async () => "boom" });
    await expect(
      importCorpusDocument({ content: CONTENT, docType: "baseline", sourceRef: "r", env, fetchImpl }),
    ).rejects.toThrow(/500/);
  });

  it("rejects invalid args (missing content / bad doc_type / missing source_ref)", async () => {
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({}) });
    await expect(importCorpusDocument({ content: "", docType: "baseline", sourceRef: "r", env, fetchImpl })).rejects.toThrow();
    await expect(importCorpusDocument({ content: CONTENT, docType: "bogus", sourceRef: "r", env, fetchImpl })).rejects.toThrow();
    await expect(importCorpusDocument({ content: CONTENT, docType: "baseline", sourceRef: "", env, fetchImpl })).rejects.toThrow();
  });
});

// ── Route wiring (structural) ─────────────────────────────────────────────
describe("corpus routes", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const routeSrc = readFileSync(resolve(here, "..", "app/api/strategic-radar/corpus/route.js"), "utf8");

  it("POST gates on machineAuth (STRATEGIC_RADAR_TOKEN), GET gates on sessionAuth (401)", () => {
    expect(routeSrc).toMatch(/machineAuth/);
    expect(routeSrc).toMatch(/sessionAuth/);
    expect(routeSrc).toMatch(/401/);
  });

  it("never reads the public INBOX_TOKEN", () => {
    expect(routeSrc).not.toMatch(/(?<!NEXT_PUBLIC_)INBOX_TOKEN/);
  });
});
