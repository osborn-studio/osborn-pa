#!/usr/bin/env node
// scripts/knowledge-vault-backfill-http.mjs
//
// HTTP-based knowledge backfill — bypasses the Supabase client entirely.
// Uses the same /api/knowledge-list + /api/knowledge-content endpoints
// that the browser "全部载入" button calls, authenticated with INBOX_TOKEN.
//
// Why this exists alongside knowledge-vault-backfill.mjs:
//   The direct-Supabase script needs a valid SUPABASE_ANON_KEY in
//   .env.local. On machines where that key is stale (or where you'd
//   rather not provision Supabase creds at all), this script needs only
//   APP_URL + INBOX_TOKEN — the same secrets the production app already
//   uses for the public knowledge surface.
//
// Usage:
//   node scripts/knowledge-vault-backfill-http.mjs \
//     --vault="/Volumes/AIMATE_WORK/osborn knowledge"
//
// Flags:
//   --vault=<dir>     REQUIRED. Target Obsidian Vault directory.
//   --dry-run         Print what would happen, write nothing.
//   --limit=<N>       Process at most N articles (most-recent first).
//   --concurrency=<N> Parallel content fetches (default 4).
//   --app-url=<url>   Override APP_URL (default reads .env.local).
//   --quiet           Suppress per-article log lines.
//
// Output:
//   {vault}/<slug>-<shortid>.md   — one file per article (dedicated mode)
//   Idempotent: re-running only rewrites files whose content hash differs.

import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

import { assertLegacyKnowledgeConsumerActive } from "../lib/local/legacy-knowledge-consumer-policy.js";

import { buildKnowledgeNote } from '../lib/local/materializers.js';

// ── env loader (copied from the sibling script for self-containment) ────────
function loadScriptEnv() {
  const envPath = new URL('../.env.local', import.meta.url).pathname;
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').replace(/\\n$/, '');
    }
  }
}

// ── arg parsing ─────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const flags = { vault: null, dryRun: false, limit: null, concurrency: 4, appUrl: null, quiet: false };
  for (const a of argv.slice(2)) {
    if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--quiet') flags.quiet = true;
    else if (a.startsWith('--limit=')) flags.limit = parseInt(a.slice(8), 10) || null;
    else if (a.startsWith('--concurrency=')) flags.concurrency = Math.max(1, parseInt(a.slice(14), 10) || 4);
    else if (a.startsWith('--vault=')) flags.vault = a.slice(8);
    else if (a.startsWith('--app-url=')) flags.appUrl = a.slice(10);
    else if (a === '--help' || a === '-h') {
      console.log(readFileSync(new URL(import.meta.url).pathname, 'utf-8').split('\n').slice(2, 28).join('\n'));
      process.exit(0);
    }
  }
  return flags;
}

// ── runtime helpers ─────────────────────────────────────────────────────────
async function fetchJson(url, headers) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${url} — ${body.slice(0, 200)}`);
  }
  return res.json();
}

function hashContent(s) { return createHash('sha256').update(s, 'utf-8').digest('hex').slice(0, 16); }

async function runConcurrent(items, concurrency, worker) {
  const out = new Array(items.length);
  let cursor = 0;
  const lanes = Array.from({ length: Math.min(concurrency, items.length || 1) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await worker(items[i], i).catch((err) => ({ __error: err.message || String(err) }));
    }
  });
  await Promise.all(lanes);
  return out;
}

// ── content-endpoint row → buildKnowledgeNote row shape ─────────────────────
function contentResponseToRow(c) {
  return {
    id: c.id,
    title: c.title,
    summary: c.summary,
    content: c.content,
    tags: c.tags || [],
    url: c.source || null,
    channel: c.channel || null,
    source_type: c.source_type || null,
    created_at: c.saved || null,
    read_at: c.read_at || null,
    obsidian_path: c.obsidian_path || null,
  };
}

// ── main ────────────────────────────────────────────────────────────────────
async function main() {
  loadScriptEnv();
  assertLegacyKnowledgeConsumerActive();
  const flags = parseArgs(process.argv);
  const log = flags.quiet ? () => {} : (...a) => console.log(...a);

  if (!flags.vault) {
    console.error('FATAL: --vault=<dir> is required');
    process.exit(2);
  }
  const VAULT = resolve(flags.vault);
  if (!existsSync(VAULT)) {
    console.error(`FATAL: vault directory does not exist: ${VAULT}`);
    process.exit(2);
  }

  const APP_URL = (flags.appUrl || process.env.APP_URL || 'https://osbornpa.com').replace(/\/$/, '');
  const TOKEN = process.env.INTEGRATION_TOKEN || process.env.INBOX_TOKEN;
  if (!TOKEN) {
    console.error('FATAL: INTEGRATION_TOKEN or INBOX_TOKEN missing from .env.local');
    process.exit(2);
  }
  const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };

  log(`📚 Knowledge vault backfill (HTTP mode)`);
  log(`   vault     : ${VAULT}`);
  log(`   app-url   : ${APP_URL}`);
  log(`   options   : dry-run=${flags.dryRun} limit=${flags.limit || '-'} concurrency=${flags.concurrency}`);

  // ── Stage 1: paginate /api/knowledge-list ─────────────────────────────────
  const all = [];
  let page = 1;
  let cloudTotal = null;
  const PAGE_SIZE = 50; // server clamps to 50
  while (true) {
    const data = await fetchJson(`${APP_URL}/api/knowledge-list?page=${page}&limit=${PAGE_SIZE}`, headers);
    if (cloudTotal === null) cloudTotal = data.total ?? null;
    const batch = data.articles || [];
    if (batch.length === 0) break;
    all.push(...batch);
    log(`   enumerate : page ${page} → ${all.length} / ${cloudTotal ?? '?'}`);
    if (cloudTotal !== null && all.length >= cloudTotal) break;
    if (page > 200) break; // safety
    page += 1;
  }
  log(`✅ Enumerated ${all.length} active articles in cloud`);

  let work = all;
  if (flags.limit && work.length > flags.limit) {
    work = work.slice(0, flags.limit);
    log(`   limit     : trimmed to first ${flags.limit}`);
  }

  // ── Stage 2: concurrent content fetch + disk write ────────────────────────
  // Collision tracking: some cloud rows share the same `obsidian_path`
  // verbatim (typically articles re-saved from the same URL on different
  // days). Without disambiguation the second write silently overwrites
  // the first, costing us 1 article on disk. Append `-<shortid>` when
  // we detect a path we've already taken this run.
  const seenPaths = new Set();
  let collisions = 0;
  let written = 0, skipped = 0, errors = 0;
  const results = await runConcurrent(work, flags.concurrency, async (meta, i) => {
    const id = meta.id;
    const c = await fetchJson(`${APP_URL}/api/knowledge-content?id=${encodeURIComponent(id)}`, headers);
    const row = contentResponseToRow(c);
    const note = buildKnowledgeNote(row, { vault: 'dedicated' });
    let canonical = note.canonical_path;
    if (seenPaths.has(canonical)) {
      const ext = canonical.endsWith('.md') ? '.md' : '';
      const stem = ext ? canonical.slice(0, -3) : canonical;
      canonical = `${stem}-${id.slice(0, 8)}${ext}`;
      collisions++;
      log(`   collide   : ${note.canonical_path} → ${canonical}`);
    }
    seenPaths.add(canonical);
    const filePath = join(VAULT, canonical);

    // Idempotent skip: if file exists with identical content, do nothing.
    if (existsSync(filePath)) {
      const existing = readFileSync(filePath, 'utf-8');
      if (hashContent(existing) === hashContent(note.content)) {
        skipped++;
        log(`   skip      : ${note.canonical_path}  (#${i + 1}/${work.length})`);
        return { ok: true, action: 'skip' };
      }
    }

    if (flags.dryRun) {
      log(`   dry-run   : would write ${canonical}  (#${i + 1}/${work.length}, ${note.content.length}B)`);
      return { ok: true, action: 'dry-run' };
    }

    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, note.content, 'utf-8');
    written++;
    log(`   write     : ${canonical}  (#${i + 1}/${work.length}, ${note.content.length}B)`);
    return { ok: true, action: 'write' };
  });

  for (const r of results) if (r && r.__error) errors++;

  log('');
  log('── Summary ──────────────────────────────────────────');
  log(`   cloud     : ${all.length}`);
  log(`   processed : ${work.length}`);
  log(`   written   : ${written}`);
  log(`   skipped   : ${skipped}  (identical content already on disk)`);
  log(`   collisions: ${collisions}  (path conflicts auto-disambiguated with -<shortid> suffix)`);
  log(`   errors    : ${errors}`);
  if (errors > 0) {
    log('   first errors:');
    results.filter((r) => r && r.__error).slice(0, 3).forEach((r, i) => log(`     [${i + 1}] ${r.__error}`));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('FATAL:', err.message || err);
  process.exit(1);
});
