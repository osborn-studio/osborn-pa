#!/usr/bin/env node
// scripts/knowledge-vault-backfill.mjs
// One-shot OSBORN Knowledge → Obsidian vault exporter
//   v1: design doc 23 (2026-05-14) — shared osborn-vault/05-knowledge/.
//   v2: design doc 29 (2026-05-16) — optional dedicated KNOWLEDGE_VAULT_PATH
//                                     for OSBORN/Knowledge/ as its own vault.
//
// Usage:
//   node scripts/knowledge-vault-backfill.mjs [flags]
//
// Flags:
//   --dry-run             Show what would be written; touch nothing.
//   --since=YYYY-MM-DD    Only saved_urls rows with created_at >= date.
//   --until=YYYY-MM-DD    Only rows with created_at <= date.
//   --limit=N             Process at most N rows (most-recent first).
//   --id=<uuid>           Process only this row id. Repeatable.
//   --force               Rewrite even when on-disk content already matches.
//   --with-images         Re-download referenced images into _attachments.
//   --concurrency=N       Parallel row processing (default 4).
//   --report=<path>       Write JSON summary to <path>.
//   --vault=<path>        Explicit vault root for this run. Implies dedicated mode.
//   --quiet               Suppress per-row stdout (only summary).
//
// Vault resolution (highest precedence first):
//   1. --vault=<path>          → dedicated (no 05-knowledge/ prefix)
//   2. KNOWLEDGE_VAULT_PATH    → dedicated
//   3. OBSIDIAN_VAULT_PATH     → shared (keeps 05-knowledge/ prefix)
//   4. ~/Documents/osborn-vault → shared fallback
//
// Exits non-zero on fatal failure (env missing, vault unreachable). Per-row
// failures are counted in the summary but don't fail the whole run.

import { createClient } from '@supabase/supabase-js';
import { writeFile, mkdir, readFile, rename } from 'node:fs/promises';
import { existsSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import dns from 'node:dns';

import { assertLegacyKnowledgeConsumerActive } from "../lib/local/legacy-knowledge-consumer-policy.js";

import { buildKnowledgeNote, shouldRewriteNote } from '../lib/local/materializers.js';
import {
  loadManifest,
  saveManifest,
  contentHash,
  upsertItem,
  manifestSummary,
} from '../lib/local/vault-manifest.js';

dns.setDefaultResultOrder('ipv4first');
const execFileP = promisify(execFile);

// ── env bootstrap (matches sync-queue.mjs) ─────────────────────────────────
function loadScriptEnv() {
  const envPath = new URL('../.env.local', import.meta.url).pathname;
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// ── arg parsing ─────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const flags = {
    dryRun: false,
    since: null,
    until: null,
    limit: null,
    ids: [],
    force: false,
    withImages: false,
    concurrency: 4,
    report: null,
    vault: null,
    quiet: false,
  };
  for (const a of argv) {
    if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--force') flags.force = true;
    else if (a === '--with-images') flags.withImages = true;
    else if (a === '--quiet') flags.quiet = true;
    else if (a.startsWith('--since=')) flags.since = a.slice(8);
    else if (a.startsWith('--until=')) flags.until = a.slice(8);
    else if (a.startsWith('--limit=')) flags.limit = parseInt(a.slice(8), 10) || null;
    else if (a.startsWith('--id=')) flags.ids.push(a.slice(5));
    else if (a.startsWith('--concurrency=')) flags.concurrency = Math.max(1, parseInt(a.slice(14), 10) || 4);
    else if (a.startsWith('--report=')) flags.report = a.slice(9);
    else if (a.startsWith('--vault=')) flags.vault = a.slice(8);
  }
  return flags;
}

// ── context ─────────────────────────────────────────────────────────────────
// 2026-05-16 (design doc 29) — vault resolution precedence:
//   1. --vault=<path>            (explicit per-run override; assumes dedicated)
//   2. KNOWLEDGE_VAULT_PATH      (dedicated Knowledge vault)
//   3. OBSIDIAN_VAULT_PATH       (legacy: writes to <vault>/05-knowledge/)
//   4. ~/Documents/osborn-vault  (final default; legacy mode)
//
// vaultMode follows the same logic: 'dedicated' when (1) or (2), 'shared'
// when (3) or (4). `buildKnowledgeNote` uses the mode to strip or keep
// the `05-knowledge/` folder prefix.
function getContext(flags) {
  loadScriptEnv();
  const explicit = flags.vault || null;
  const dedicatedEnv = process.env.KNOWLEDGE_VAULT_PATH || null;
  const sharedEnv = process.env.OBSIDIAN_VAULT_PATH || null;
  const VAULT = explicit
    || dedicatedEnv
    || sharedEnv
    || resolve(process.env.HOME || '~', 'Documents', 'osborn-vault');
  const vaultMode = (explicit || dedicatedEnv) ? 'dedicated' : 'shared';
  const SB_URL = process.env.SUPABASE_URL;
  const SB_KEY = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SB_URL || !SB_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY (or SERVICE_ROLE_KEY) are required');
  }
  if (!existsSync(VAULT)) {
    throw new Error(`Vault path does not exist: ${VAULT}`);
  }
  return {
    VAULT,
    vaultMode,
    ATTACH_DIR: resolve(VAULT, '_attachments'),
    SB_URL,
    SB_KEY,
    sb: createClient(SB_URL, SB_KEY),
  };
}

// ── pagination over saved_urls ──────────────────────────────────────────────
const PAGE_SIZE = 200;

async function* iterateSavedUrls({ sb, since, until, ids, limit }) {
  if (ids && ids.length > 0) {
    // ids takes precedence; ignore date window
    const chunks = [];
    for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
    for (const chunk of chunks) {
      const { data, error } = await sb
        .from('saved_urls')
        .select('id, url, title, summary, content, tags, obsidian_path, channel, source_type, created_at, read_at')
        .in('id', chunk);
      if (error) throw new Error(`saved_urls fetch: ${error.message}`);
      for (const row of data || []) yield row;
    }
    return;
  }

  let from = 0;
  let yielded = 0;
  while (true) {
    let q = sb
      .from('saved_urls')
      .select('id, url, title, summary, content, tags, obsidian_path, channel, source_type, created_at, read_at')
      .order('created_at', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (since) q = q.gte('created_at', since);
    if (until) q = q.lte('created_at', until + 'T23:59:59');
    const { data, error } = await q;
    if (error) throw new Error(`saved_urls fetch: ${error.message}`);
    if (!data || data.length === 0) return;
    for (const row of data) {
      yield row;
      yielded += 1;
      if (limit && yielded >= limit) return;
    }
    if (data.length < PAGE_SIZE) return;
    from += PAGE_SIZE;
  }
}

// ── per-row processor ───────────────────────────────────────────────────────
async function processRow(row, ctx, flags) {
  loadScriptEnv();
  assertLegacyKnowledgeConsumerActive();
  let note;
  try {
    note = buildKnowledgeNote(row, { vault: ctx.vaultMode });
  } catch (err) {
    return { id: row.id, status: 'failed', reason: `build: ${err.message}` };
  }

  const filePath = resolve(ctx.VAULT, note.canonical_path);
  if (!filePath.startsWith(ctx.VAULT + '/') && filePath !== ctx.VAULT) {
    return { id: row.id, status: 'failed', reason: 'path_escape', path: note.canonical_path };
  }

  const onDisk = existsSync(filePath) ? await readFile(filePath, 'utf-8') : null;
  const needsWrite = flags.force || onDisk == null || shouldRewriteNote(onDisk, note.content);

  if (!needsWrite) {
    return { id: row.id, status: 'skipped_unchanged', path: note.canonical_path, hash: contentHash(note.content) };
  }

  if (flags.dryRun) {
    return {
      id: row.id,
      status: 'would_write',
      path: note.canonical_path,
      bytes: Buffer.byteLength(note.content, 'utf-8'),
      diff: onDisk == null ? 'create' : 'update',
    };
  }

  // Atomic write: tmp + rename
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, note.content, 'utf-8');
  await rename(tmpPath, filePath);

  let imagesDownloaded = 0;
  if (flags.withImages) {
    imagesDownloaded = await downloadImages(note.content, row.id, ctx).catch(() => 0);
  }

  return {
    id: row.id,
    status: onDisk == null ? 'created' : 'updated',
    path: note.canonical_path,
    bytes: Buffer.byteLength(note.content, 'utf-8'),
    hash: contentHash(note.content),
    images: imagesDownloaded,
  };
}

// Download referenced http(s) images into _attachments/<articleId>/.
// Best-effort; failures don't block the row write.
async function downloadImages(markdown, rowId, ctx) {
  if (!markdown) return 0;
  const matches = [...markdown.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)]+)\)/g)];
  if (matches.length === 0) return 0;
  const articleId = createHash('md5').update(rowId).digest('hex').slice(0, 12);
  const dir = resolve(ctx.ATTACH_DIR, articleId);
  await mkdir(dir, { recursive: true });
  let count = 0;
  for (const [, url] of matches) {
    try {
      // Skip already-local refs
      if (url.startsWith('file://') || url.includes('/_attachments/')) continue;
      const hash = createHash('md5').update(url).digest('hex').slice(0, 8);
      const ext = url.match(/\.(\w{3,4})(?:\?|$)/)?.[1] || 'jpg';
      const filename = `img-${hash}.${ext}`;
      const dest = resolve(dir, filename);
      if (existsSync(dest)) { count += 1; continue; }
      await execFileP('curl', ['-sL', '--max-time', '15', '-o', dest, url]);
      const stat = statSync(dest);
      if (stat.size < 100) continue;  // probably an error page
      count += 1;
    } catch { /* per-image failure is fine */ }
  }
  return count;
}

// ── concurrency runner ──────────────────────────────────────────────────────
async function runConcurrent(items, n, worker) {
  const results = [];
  let i = 0;
  const workers = Array.from({ length: n }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { results[idx] = await worker(items[idx]); }
      catch (err) { results[idx] = { id: items[idx]?.id, status: 'failed', reason: err.message }; }
    }
  });
  await Promise.all(workers);
  return results;
}

// ── main ────────────────────────────────────────────────────────────────────
async function main(argv) {
  const flags = parseArgs(argv);
  loadScriptEnv();
  assertLegacyKnowledgeConsumerActive();
  const ctx = getContext(flags);
  const log = flags.quiet ? () => {} : (...a) => console.log(...a);

  log(`📚 Knowledge vault backfill`);
  log(`   vault     : ${ctx.VAULT}`);
  log(`   mode      : ${ctx.vaultMode}${ctx.vaultMode === 'dedicated' ? ' (paths stripped of `05-knowledge/` prefix)' : ' (legacy multi-folder)'}`);
  log(`   filters   : since=${flags.since || '-'} until=${flags.until || '-'} limit=${flags.limit || '-'} ids=${flags.ids.length}`);
  log(`   options   : dry-run=${flags.dryRun} force=${flags.force} with-images=${flags.withImages} concurrency=${flags.concurrency}`);

  // Collect rows up-front so we can show a deterministic "N rows to process".
  const rows = [];
  for await (const row of iterateSavedUrls({ sb: ctx.sb, ...flags })) {
    rows.push(row);
  }
  log(`   rows      : ${rows.length} matching saved_urls`);

  // Manifest BEFORE processing so we can contrast.
  const manifest = loadManifest(ctx.VAULT);

  const summary = {
    started_at: new Date().toISOString(),
    flags,
    vault: ctx.VAULT,
    rows_total: rows.length,
    created: 0,
    updated: 0,
    skipped_unchanged: 0,
    would_write: 0,
    failed: 0,
    images_downloaded: 0,
    failures: [],
  };

  const results = await runConcurrent(rows, flags.concurrency, (row) => processRow(row, ctx, flags));

  for (const r of results) {
    if (!r) continue;
    if (r.status === 'created') summary.created += 1;
    else if (r.status === 'updated') summary.updated += 1;
    else if (r.status === 'skipped_unchanged') summary.skipped_unchanged += 1;
    else if (r.status === 'would_write') summary.would_write += 1;
    else if (r.status === 'failed') {
      summary.failed += 1;
      summary.failures.push({ id: r.id, reason: r.reason, path: r.path });
    }
    if (typeof r.images === 'number') summary.images_downloaded += r.images;
    if (r.hash && r.path) upsertItem(manifest, r.id, { hash: r.hash, path: r.path });
  }

  // Persist the manifest unless dry-run
  if (!flags.dryRun) {
    manifest.stats.rows_in_cloud = rows.length;
    manifest.stats.rows_mirrored = summary.created + summary.updated + summary.skipped_unchanged;
    manifest.stats.last_full_backfill = new Date().toISOString();
    saveManifest(ctx.VAULT, manifest);
  }

  summary.finished_at = new Date().toISOString();
  summary.manifest = manifestSummary(manifest);

  // Stdout
  log('');
  log(`✓ done`);
  log(`   created            : ${summary.created}`);
  log(`   updated            : ${summary.updated}`);
  log(`   skipped (unchanged): ${summary.skipped_unchanged}`);
  if (flags.dryRun) log(`   would_write        : ${summary.would_write}`);
  log(`   failed             : ${summary.failed}`);
  if (flags.withImages) log(`   images downloaded  : ${summary.images_downloaded}`);
  if (summary.failures.length > 0) {
    log(`   ─── first 5 failures ───`);
    for (const f of summary.failures.slice(0, 5)) log(`     - ${f.id}: ${f.reason}`);
  }

  if (flags.report) {
    await writeFile(flags.report, JSON.stringify(summary, null, 2), 'utf-8');
    log(`   report written     : ${flags.report}`);
  }

  return summary;
}

// Run only when invoked directly (keeps file importable for tests).
const invokedDirectly = (() => {
  try {
    return process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch { return false; }
})();

if (invokedDirectly) {
  main(process.argv.slice(2)).catch((err) => {
    console.error('FATAL:', err.message);
    process.exit(1);
  });
}

export { parseArgs, processRow, runConcurrent };
