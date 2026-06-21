#!/usr/bin/env node
// apps/web/scripts/vault-watcher.mjs
// Phase F — reverse flow watcher. Runs on Mac mini under launchd (Q2).
//
// Watches OBSIDIAN_VAULT_PATH for changes to 02-goals/**, 03-schedule/**,
// 05-knowledge/**. On modification: parse frontmatter, diff against the
// last-seen snapshot for that path, POST whitelist deltas to
// /api/sync/upsert-from-vault. 409 conflicts route into a dead-letter
// directory and trigger a macOS notification.
//
// Self-write loop prevention: sync-queue.mjs writes the same files this
// watcher reads. We tag each apply with `_lastApplyEpoch` in the
// snapshot cache and skip events within SELF_WRITE_GRACE_MS of our
// own success.
//
// Required env (read from apps/web/.env.local by default):
//   OBSIDIAN_VAULT_PATH               default ~/Documents/osborn-vault
//   HUMANER_API_URL                   default https://humaner.me
//   INBOX_TOKEN                       required
//   FEATURE_PHASE_F_VAULT_REVERSE     must be "enabled" on the server
//
// Usage:
//   node scripts/vault-watcher.mjs                # watch indefinitely
//   node scripts/vault-watcher.mjs --once         # process pending then exit
//   node scripts/vault-watcher.mjs --dry-run      # parse + diff, don't POST

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, relative, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import chokidar from 'chokidar';
import matter from 'gray-matter';
import {
  inferEntityFromPath,
  shouldSkipFile,
  whitelistFor,
} from '../lib/local/vault-reverse-flow.js';

// ── env bootstrap (same trick as sync-queue.mjs) ────────────────────────────

let _envLoaded = false;
function loadScriptEnv() {
  if (_envLoaded) return;
  const envPath = fileURLToPath(new URL('../.env.local', import.meta.url));
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.+)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  _envLoaded = true;
}

// ── config ──────────────────────────────────────────────────────────────────

const SELF_WRITE_GRACE_MS = 2_000;
const NOTES_HEADING = '## Notes';

function getConfig() {
  loadScriptEnv();
  const VAULT = process.env.OBSIDIAN_VAULT_PATH
    || resolve(process.env.HOME || '', 'Documents/osborn-vault');
  const API = (process.env.HUMANER_API_URL || 'https://humaner.me').replace(/\/$/, '');
  const TOKEN = process.env.INBOX_TOKEN;
  return {
    VAULT,
    API,
    TOKEN,
    STATE_FILE: resolve(VAULT, '.vault-watcher-state.json'),
    DEAD_LETTER_DIR: resolve(VAULT, '.dead-letter'),
  };
}

// ── snapshot cache ──────────────────────────────────────────────────────────

function loadState(STATE_FILE) {
  if (!existsSync(STATE_FILE)) return {};
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

function saveState(STATE_FILE, state) {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// ── parsing ─────────────────────────────────────────────────────────────────

/**
 * Extract the `## Notes` section body (everything after the heading until
 * the next H2 or EOF). Returns '' when no Notes section exists. This is
 * the only body content we treat as canonical.
 */
export function extractNotesSection(markdown) {
  if (!markdown) return '';
  const lines = markdown.split(/\r?\n/);
  const startIdx = lines.findIndex((l) => l.trim() === NOTES_HEADING);
  if (startIdx === -1) return '';
  const tail = lines.slice(startIdx + 1);
  const stopIdx = tail.findIndex((l) => /^##\s+/.test(l));
  const bodyLines = stopIdx === -1 ? tail : tail.slice(0, stopIdx);
  // Trim leading blank, keep internal structure, strip trailing blank.
  while (bodyLines.length && bodyLines[0].trim() === '') bodyLines.shift();
  while (bodyLines.length && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop();
  return bodyLines.join('\n');
}

/**
 * Build a writeable-fields-only object from frontmatter + notes section.
 * Returns null when the file lacks an id (not a canonical note).
 */
export function projectWhitelisted(entity, fm, notes) {
  const allowed = whitelistFor(entity);
  if (!allowed) return null;
  const out = {};
  for (const k of allowed) {
    if (k === 'notes') {
      if (notes !== undefined) out.notes = notes;
    } else if (fm && k in fm) {
      out[k] = fm[k];
    }
  }
  return out;
}

// ── diff ────────────────────────────────────────────────────────────────────

export function diffWhitelisted(prev, curr) {
  const changes = {};
  const allKeys = new Set([...Object.keys(prev || {}), ...Object.keys(curr || {})]);
  for (const k of allKeys) {
    const a = prev?.[k];
    const b = curr?.[k];
    if (!fieldsEqual(a, b)) changes[k] = b;
  }
  return changes;
}

function fieldsEqual(a, b) {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const ax = [...a].sort();
    const bx = [...b].sort();
    return ax.every((v, i) => v === bx[i]);
  }
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  return false;
}

// ── POST + conflict handling ────────────────────────────────────────────────

async function postUpsert(cfg, payload) {
  const res = await fetch(`${cfg.API}/api/sync/upsert-from-vault`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.TOKEN}`,
    },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function writeDeadLetter(cfg, file, payload, response) {
  mkdirSync(cfg.DEAD_LETTER_DIR, { recursive: true });
  const safe = file.replace(/[\\/]/g, '_');
  const path = resolve(cfg.DEAD_LETTER_DIR, `${Date.now()}-${safe}.json`);
  writeFileSync(path, JSON.stringify({ file, payload, response }, null, 2));
  return path;
}

function macOsNotification(title, message) {
  // osascript escape: no quotes in the inputs to keep this simple.
  const safeTitle = String(title).replace(/"/g, "'").slice(0, 80);
  const safeMsg = String(message).replace(/"/g, "'").slice(0, 240);
  spawn('osascript', ['-e', `display notification "${safeMsg}" with title "${safeTitle}"`], {
    stdio: 'ignore',
    detached: true,
  }).unref();
}

// ── per-file pipeline ───────────────────────────────────────────────────────

async function processFile(cfg, state, absPath, { dryRun }) {
  const rel = relative(cfg.VAULT, absPath);
  if (shouldSkipFile(rel)) return { skipped: 'skip-rule' };

  const entity = inferEntityFromPath(rel);
  if (!entity) return { skipped: 'no-entity-from-path' };

  let raw;
  try {
    raw = await readFile(absPath, 'utf-8');
  } catch (err) {
    return { skipped: `read-fail: ${err.message}` };
  }

  let parsed;
  try {
    parsed = matter(raw);
  } catch (err) {
    return { skipped: `frontmatter-parse-fail: ${err.message}` };
  }
  const fm = parsed.data || {};
  if (!fm.id) return { skipped: 'no-id-frontmatter' };

  // Self-write loop prevention.
  const prev = state[rel] || {};
  const now = Date.now();
  if (prev._lastApplyEpoch && now - prev._lastApplyEpoch < SELF_WRITE_GRACE_MS) {
    return { skipped: 'self-write-grace' };
  }

  const notes = extractNotesSection(parsed.content);
  const projected = projectWhitelisted(entity, fm, notes);
  const previousProjection = prev.projection || null;
  const changes = diffWhitelisted(previousProjection, projected);

  if (Object.keys(changes).length === 0) {
    state[rel] = { ...prev, projection: projected, lastSeenAt: new Date().toISOString() };
    return { skipped: 'no-whitelist-diff' };
  }

  const payload = {
    entity,
    ref_id: fm.id,
    changes,
    last_seen_updated_at: prev.lastRemoteUpdatedAt || fm.updated || fm.created || null,
    last_seen_notes: previousProjection?.notes ?? '',
  };

  if (dryRun) {
    return { dryRun: true, payload };
  }

  const { status, body } = await postUpsert(cfg, payload);
  if (status === 200 && body?.applied) {
    state[rel] = {
      projection: projected,
      lastRemoteUpdatedAt: body.remote_updated_at || null,
      lastAppliedAt: new Date().toISOString(),
      _lastApplyEpoch: Date.now(),
    };
    return { ok: true, payload, response: body };
  }
  if (status === 200 && !body?.applied) {
    // No whitelist fields, no-op. Still record the projection so we don't
    // re-attempt on every save.
    state[rel] = { ...prev, projection: projected };
    return { noop: true, payload, response: body };
  }
  if (status === 409) {
    const path = writeDeadLetter(cfg, rel, payload, body);
    macOsNotification('Phase F: vault conflict', `${rel} — see ${path}`);
    return { conflict: true, deadLetter: path, payload, response: body };
  }
  // Other errors — log and let the next change retry.
  return { error: true, status, payload, response: body };
}

// ── runner ──────────────────────────────────────────────────────────────────

const args = new Set(process.argv.slice(2));
const ONCE = args.has('--once');
const DRY = args.has('--dry-run');

async function main() {
  const cfg = getConfig();
  if (!cfg.TOKEN) {
    console.error('[vault-watcher] INBOX_TOKEN is required. Aborting.');
    process.exit(1);
  }
  if (!existsSync(cfg.VAULT)) {
    console.error(`[vault-watcher] vault not found at ${cfg.VAULT}. Aborting.`);
    process.exit(1);
  }
  console.info(`[vault-watcher] watching ${cfg.VAULT}`);
  console.info(`[vault-watcher] api    ${cfg.API}`);
  if (DRY) console.info('[vault-watcher] DRY RUN — no POSTs');

  const state = loadState(cfg.STATE_FILE);
  let inflight = Promise.resolve();

  const enqueue = (absPath) => {
    inflight = inflight.then(async () => {
      try {
        const result = await processFile(cfg, state, absPath, { dryRun: DRY });
        if (result.ok) {
          console.info(`[vault-watcher] applied ${relative(cfg.VAULT, absPath)} fields=${Object.keys(result.payload.changes).join(',')}`);
        } else if (result.conflict) {
          console.warn(`[vault-watcher] conflict ${relative(cfg.VAULT, absPath)} → ${result.deadLetter}`);
        } else if (result.error) {
          console.warn(`[vault-watcher] error  ${relative(cfg.VAULT, absPath)} status=${result.status}`);
        } else if (result.dryRun) {
          console.info(`[vault-watcher] DRY    ${relative(cfg.VAULT, absPath)} payload=${JSON.stringify(result.payload.changes)}`);
        } else if (result.skipped) {
          // Silent in steady state to keep launchd logs readable.
        }
        saveState(cfg.STATE_FILE, state);
      } catch (err) {
        console.warn(`[vault-watcher] crash on ${absPath}: ${err.stack || err.message}`);
      }
    });
    return inflight;
  };

  const watcher = chokidar.watch(
    [
      resolve(cfg.VAULT, '02-goals/**/*.md'),
      resolve(cfg.VAULT, '03-schedule/**/*.md'),
      resolve(cfg.VAULT, '05-knowledge/**/*.md'),
    ],
    {
      ignoreInitial: !ONCE,
      awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
    },
  );
  watcher.on('add', enqueue);
  watcher.on('change', enqueue);

  if (ONCE) {
    await new Promise((r) => watcher.on('ready', r));
    await inflight;
    await watcher.close();
    console.info('[vault-watcher] --once complete');
    return;
  }

  process.on('SIGTERM', async () => {
    console.info('[vault-watcher] SIGTERM → shutting down');
    await watcher.close();
    await inflight;
    process.exit(0);
  });
}

// Run only when invoked as a script — keeps the file importable for tests.
const invokedDirectly = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().catch((err) => {
    console.error('[vault-watcher] fatal:', err);
    process.exit(1);
  });
}

// ── exports for unit tests ──────────────────────────────────────────────────

export { getConfig, processFile, loadState, saveState };
