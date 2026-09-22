#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { open, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { normalizeCaptureUrl } from '../app/api/lib/knowledge/capture-contract.js';

const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const fail = code => { throw new Error(code); };
const validText = text => typeof text === 'string' && text.isWellFormed() && !text.includes('\0');
const sourceId = text => validText(text) && text.trim() && text.length <= 512;
const normalizedUrl = url => url == null || url === '' ? null : normalizeCaptureUrl(url);
function add(index, key, value) {
  if (key == null) return;
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(value);
}

/** Offline evidence only. It neither creates canonical identities nor authorizes writes. */
export function planImaImport({ principal, project, sources, canonical }) {
  if (!UUID.test(principal || '') || typeof project !== 'string') fail('INVALID_BINDING');
  let origin;
  try { origin = new URL(project); } catch { fail('INVALID_BINDING'); }
  if (origin.protocol !== 'https:' || origin.origin !== project) fail('INVALID_BINDING');
  if (canonical?.principal !== principal || canonical?.project !== project) fail('BASELINE_BINDING_MISMATCH');
  if (!Array.isArray(sources) || sources.length > 10000 || !Array.isArray(canonical.records) || canonical.records.length > 10000 ||
      typeof canonical.snapshot_at !== 'string' || !Number.isFinite(Date.parse(canonical.snapshot_at))) fail('INVALID_INPUT');

  const bySource = new Map(), byUrl = new Map(), byHash = new Map(), urls = new Map(), ids = new Set();
  for (const record of canonical.records) {
    if (!record || !sourceId(record.id) || ids.has(record.id) || !Array.isArray(record.source_ids) ||
        record.source_ids.some(id => !sourceId(id)) || (record.body_sha256 != null && !HASH.test(record.body_sha256)) ||
        (record.removed != null && typeof record.removed !== 'boolean')) fail('INVALID_BASELINE');
    ids.add(record.id);
    let url;
    try { url = normalizedUrl(record.url); } catch { fail('INVALID_BASELINE'); }
    urls.set(record.id, url);
    for (const id of record.source_ids) add(bySource, id, record);
    add(byUrl, url, record);
    add(byHash, record.body_sha256, record);
  }

  const inputs = sources.map((record, row_index) => {
    if (!record || !sourceId(record.source_id) || !validText(record.body)) fail('INVALID_SOURCE');
    const bodyHash = sha(record.body);
    const entry = { row_index, source_id: record.source_id, body_sha256: bodyHash,
      bytes: Buffer.byteLength(record.body), coverage: ['full_page', 'unknown', 'selection', 'partial'].includes(record.coverage ?? 'unknown')
        ? record.coverage ?? 'unknown' : 'invalid' };
    let url;
    try { url = normalizedUrl(record.url); } catch { return { entry, reason: 'invalid_url' }; }
    const reason = record.body_sha256 !== bodyHash ? 'body_hash_mismatch' : entry.bytes > 2 * 1024 * 1024 ? 'body_too_large' : null;
    return { entry, url, reason, body: record.body, kind: record.content_kind ?? 'original', coverage: record.coverage ?? 'unknown' };
  });

  // Preflight every source/URL group before proposing any create. The first
  // encountered version must not win just because it appeared earlier in a page.
  const sourceVersions = new Map(), urlVersions = new Map();
  for (const input of inputs) {
    add(sourceVersions, input.entry.source_id, JSON.stringify([input.url, input.entry.body_sha256]));
    add(urlVersions, input.url, input.entry.body_sha256);
  }
  const planned = new Map();
  const rows = inputs.map(input => {
    const { entry, url, body, kind, coverage } = input;
    const row = (action, reason, extra = {}) => ({ ...entry, action, reason, ...extra });
    if (input.reason) return row('conflict', input.reason);
    if (sourceVersions.get(entry.source_id).size > 1 || (url && urlVersions.get(url).size > 1)) return row('conflict', 'batch_identity_changed');
    if (!['original', 'transcript'].includes(kind)) return row('unsupported', 'content_kind');
    if (!['full_page', 'unknown', 'selection', 'partial'].includes(coverage)) return row('conflict', 'invalid_coverage');
    if (!body.trim() || ['selection', 'partial'].includes(coverage)) return row('needs_body', 'body_incomplete');
    const matches = new Set([...(bySource.get(entry.source_id) || []), ...(byUrl.get(url) || [])]);
    const match_basis = bySource.has(entry.source_id) ? 'source_id' : byUrl.has(url) ? 'url' : 'body';
    // Body-only matching is a fallback, never an override of an explicit source identity.
    if (!matches.size) for (const match of byHash.get(entry.body_sha256) || []) matches.add(match);
    if (matches.size > 1) return row('conflict', 'ambiguous_identity', { match_basis });
    if (matches.size === 1) {
      const match = [...matches][0];
      const metadata = { canonical_id: match.id, match_basis };
      if (match.removed) return row('conflict', 'removed_item', metadata);
      if (url && urls.get(match.id) && url !== urls.get(match.id)) return row('conflict', 'url_mismatch', metadata);
      if (!match.body_sha256) return row('conflict', 'baseline_hash_missing', metadata);
      if (match.body_sha256 !== entry.body_sha256) return row('conflict', 'body_changed', metadata);
      return row('reuse', 'exact_body', metadata);
    }
    const previous = planned.get(entry.body_sha256);
    if (previous) {
      const metadata = { match_basis: 'body', duplicate_of: previous.source_id, duplicate_of_row_index: previous.row_index,
        url_agrees: url && previous.url ? url === previous.url : null };
      if (metadata.url_agrees === false) return row('conflict', 'url_mismatch', metadata);
      return row('duplicate_in_batch', 'exact_body', metadata);
    }
    planned.set(entry.body_sha256, { source_id: entry.source_id, row_index: entry.row_index, url });
    return row('create', 'no_existing_match');
  });
  const counts = { create: 0, reuse: 0, duplicate_in_batch: 0, needs_body: 0, conflict: 0, unsupported: 0 };
  for (const row of rows) counts[row.action]++;
  return { schema_version: 1, mode: 'shadow', production_ready: false, principal, project,
    baseline_snapshot_at: canonical.snapshot_at, source_count: sources.length,
    unknown_coverage_count: rows.filter(row => row.coverage === 'unknown').length, counts, rows };
}

async function readJson(file) {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 128 * 1024 * 1024) fail('INPUT_SIZE_LIMIT');
    return JSON.parse(await handle.readFile('utf8'));
  } finally { await handle.close(); }
}

async function main() {
  const [sourcesFile, baselineFile, outputFile, ...extra] = process.argv.slice(2);
  if (!outputFile || extra.length) fail('USAGE: ima-import-plan.mjs sources.json baseline.json new-report.json');
  const [sources, canonical] = await Promise.all([readJson(sourcesFile), readJson(baselineFile)]);
  const report = planImaImport({ principal: process.env.IMA_PLAN_PRINCIPAL, project: process.env.IMA_PLAN_PROJECT, sources, canonical });
  const handle = await open(outputFile, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(report, null, 2) + '\n'); await handle.sync(); }
  finally { await handle.close(); }
  process.stdout.write(JSON.stringify({ mode: report.mode, source_count: report.source_count, counts: report.counts }) + '\n');
  if (report.counts.conflict || report.counts.needs_body || report.counts.unsupported) process.exitCode = 2;
}

async function isEntry() {
  try { return process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href; }
  catch { return false; }
}
if (await isEntry()) {
  main().catch(error => {
    const allowed = new Set(['INVALID_BINDING', 'BASELINE_BINDING_MISMATCH', 'INVALID_INPUT', 'INVALID_BASELINE', 'INVALID_SOURCE', 'INPUT_SIZE_LIMIT']);
    const code = allowed.has(error.message) ? error.message : error.code === 'EEXIST' ? 'OUTPUT_EXISTS'
      : error instanceof SyntaxError ? 'INVALID_JSON' : 'IMA_PLAN_FAILED';
    process.stderr.write(code + '\n'); process.exitCode = 1;
  });
}
