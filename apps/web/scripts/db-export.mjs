#!/usr/bin/env node
// scripts/db-export.mjs
//
// Daily JSON backup of the canonical Supabase tables to local disk.
//
// WHY: the Supabase project is on the Free plan, which includes NO
// automatic database backups. Knowledge (saved_urls) is already mirrored
// to the Obsidian vault, but goals + calendar_events live ONLY in
// Supabase — a DB loss would lose them. This dumps all three canonical
// tables to timestamped JSON on the external SSD so there is a real,
// restorable copy independent of Supabase.
//
// Reads SUPABASE_URL + SUPABASE_ANON_KEY from apps/web/.env.local (RLS is
// off, so the anon key reads every row). No service-role key needed.
//
// Output layout:
//   <out>/<YYYY-MM-DD>/goals.json
//   <out>/<YYYY-MM-DD>/calendar_events.json
//   <out>/<YYYY-MM-DD>/saved_urls.json
//   <out>/<YYYY-MM-DD>/manifest.json   (row counts + timestamp + sha)
//
// Idempotent: re-running on the same day overwrites that day's folder.
// Retention: snapshot folders older than --keep days are pruned.
//
// Usage:
//   node scripts/db-export.mjs --out="/Volumes/AIMATE_WORK/osborn-pa-backups"
//
// Flags:
//   --out=<dir>     REQUIRED. Backup root directory.
//   --keep=<N>      Retain the N most recent daily snapshots (default 30).
//   --date=<ymd>    Override the snapshot date (default: today, local TZ).
//   --tables=a,b    Comma list of tables (default goals,calendar_events,saved_urls).
//   --quiet         Suppress per-table log lines.

import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { DEFAULT_TIMEZONE, localDateISO } from '../lib/i18n/timezone.js';

const DEFAULT_TABLES = ['goals', 'calendar_events', 'saved_urls'];
const PAGE = 1000;

function loadScriptEnv() {
  const envPath = new URL('../.env.local', import.meta.url).pathname;
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m && !process.env[m[1]]) {
      // Strip surrounding quotes AND any stray trailing whitespace / literal \n
      // (vercel env pull has historically polluted these values).
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').replace(/\\n$/, '').trim();
    }
  }
}

function parseArgs(argv) {
  const flags = { out: null, keep: 30, date: null, tables: DEFAULT_TABLES, quiet: false };
  for (const a of argv.slice(2)) {
    if (a === '--quiet') flags.quiet = true;
    else if (a.startsWith('--out=')) flags.out = a.slice(6);
    else if (a.startsWith('--keep=')) flags.keep = Math.max(1, parseInt(a.slice(7), 10) || 30);
    else if (a.startsWith('--date=')) flags.date = a.slice(7);
    else if (a.startsWith('--tables=')) flags.tables = a.slice(9).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--help' || a === '-h') {
      console.log(readFileSync(new URL(import.meta.url).pathname, 'utf-8').split('\n').slice(2, 38).join('\n'));
      process.exit(0);
    }
  }
  return flags;
}

function todayLocal() {
  // YYYY-MM-DD in DEFAULT_TIMEZONE — deterministic snapshot naming
  // regardless of which machine's cron runs the export. (The old
  // machine-local version dated dirs by whatever tz the host happened
  // to be in; the switchover may produce one extra same-day dir, which
  // the --keep pruning absorbs.)
  return localDateISO(DEFAULT_TIMEZONE);
}

async function fetchAll(sbUrl, sbKey, table) {
  const headers = { apikey: sbKey, Authorization: `Bearer ${sbKey}` };
  const rows = [];
  let offset = 0;
  while (true) {
    const url = `${sbUrl}/rest/v1/${encodeURIComponent(table)}?select=*&order=id&limit=${PAGE}&offset=${offset}`;
    const res = await fetch(url, { headers });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`${table}: HTTP ${res.status} ${body.slice(0, 160)}`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    rows.push(...batch);
    if (batch.length < PAGE) break;
    offset += PAGE;
    if (offset > 1_000_000) break; // safety
  }
  return rows;
}

function pruneOldSnapshots(outRoot, keep, log) {
  if (!existsSync(outRoot)) return;
  const dayDirs = readdirSync(outRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
    .map((e) => e.name)
    .sort(); // ascending; oldest first
  const excess = dayDirs.length - keep;
  for (let i = 0; i < excess; i++) {
    rmSync(join(outRoot, dayDirs[i]), { recursive: true, force: true });
    log(`   pruned    : ${dayDirs[i]}`);
  }
}

async function main() {
  loadScriptEnv();
  const flags = parseArgs(process.argv);
  const log = flags.quiet ? () => {} : (...a) => console.log(...a);

  if (!flags.out) {
    console.error('FATAL: --out=<dir> is required');
    process.exit(2);
  }
  const sbUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
  const sbKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!sbUrl || !sbKey) {
    console.error('FATAL: SUPABASE_URL and SUPABASE_ANON_KEY are required (apps/web/.env.local)');
    process.exit(2);
  }

  const outRoot = resolve(flags.out);
  const parentExists = existsSync(outRoot) || existsSync(resolve(outRoot, '..'));
  if (!parentExists) {
    console.error(`FATAL: backup parent directory does not exist: ${resolve(outRoot, '..')}`);
    process.exit(2);
  }
  const day = flags.date || todayLocal();
  const snapDir = join(outRoot, day);
  mkdirSync(snapDir, { recursive: true });

  log('💾 OSBORN PA — Supabase JSON backup');
  log(`   target    : ${snapDir}`);
  log(`   tables    : ${flags.tables.join(', ')}`);

  const manifest = { generated_at: new Date().toISOString(), date: day, source: sbUrl, tables: {} };
  let totalRows = 0;
  for (const table of flags.tables) {
    const rows = await fetchAll(sbUrl, sbKey, table);
    const json = JSON.stringify(rows, null, 2);
    const sha = createHash('sha256').update(json).digest('hex').slice(0, 16);
    writeFileSync(join(snapDir, `${table}.json`), json, 'utf-8');
    manifest.tables[table] = { rows: rows.length, bytes: Buffer.byteLength(json), sha256: sha };
    totalRows += rows.length;
    log(`   export    : ${table}  ${rows.length} rows  (${(Buffer.byteLength(json) / 1024).toFixed(1)} KB)`);
  }
  writeFileSync(join(snapDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');

  pruneOldSnapshots(outRoot, flags.keep, log);

  log('');
  log(`✅ Backup complete: ${totalRows} rows across ${flags.tables.length} tables → ${snapDir}`);
}

main().catch((err) => {
  console.error('FATAL:', err.message || err);
  process.exit(1);
});
