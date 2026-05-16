// apps/web/lib/local/vault-manifest.js
// Knowledge vault mirror manifest (2026-05-14, design doc 23).
//
// Tracks per-row mirror state at the vault root:
//   ~/Documents/osborn-vault/.knowledge-manifest.json
//
// Shape:
//   {
//     "version": 1,
//     "updated_at": "<ISO>",
//     "vault_path": "<absolute>",
//     "stats": {
//       "rows_in_cloud": 1432,
//       "rows_mirrored": 1430,
//       "rows_skipped_missing_path": 2,
//       "last_full_backfill": "<ISO|null>"
//     },
//     "items": {
//       "<saved_urls.id>": {
//         "hash": "sha256:abc…",
//         "path": "05-knowledge/foo-12345678.md",
//         "last_seen": "<ISO>"
//       }
//     }
//   }
//
// The manifest is dot-prefixed so Obsidian's file browser hides it; it is
// also a per-machine cache (don't rely on it being synced to other Macs —
// each device can rebuild it cheaply by re-running the backfill).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

export const MANIFEST_VERSION = 1;
export const MANIFEST_FILENAME = '.knowledge-manifest.json';

export function manifestPathFor(vaultRoot) {
  if (!vaultRoot) throw new Error('manifestPathFor: vaultRoot required');
  return resolve(vaultRoot, MANIFEST_FILENAME);
}

export function emptyManifest(vaultRoot) {
  return {
    version: MANIFEST_VERSION,
    updated_at: null,
    vault_path: vaultRoot || null,
    stats: {
      rows_in_cloud: 0,
      rows_mirrored: 0,
      rows_skipped_missing_path: 0,
      last_full_backfill: null,
    },
    items: {},
  };
}

export function loadManifest(vaultRoot) {
  const p = manifestPathFor(vaultRoot);
  if (!existsSync(p)) return emptyManifest(vaultRoot);
  try {
    const raw = readFileSync(p, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyManifest(vaultRoot);
    if (parsed.version !== MANIFEST_VERSION) {
      // Future: upgrade path. For now, treat as empty so we don't accidentally
      // misinterpret older shapes.
      return emptyManifest(vaultRoot);
    }
    if (!parsed.items || typeof parsed.items !== 'object') parsed.items = {};
    if (!parsed.stats || typeof parsed.stats !== 'object') {
      parsed.stats = emptyManifest(vaultRoot).stats;
    }
    return parsed;
  } catch {
    return emptyManifest(vaultRoot);
  }
}

/** Atomic write — temp file + rename so a crash never leaves a half-file. */
export function saveManifest(vaultRoot, manifest) {
  const p = manifestPathFor(vaultRoot);
  const dir = dirname(p);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${p}.tmp`;
  const next = {
    ...manifest,
    version: MANIFEST_VERSION,
    updated_at: new Date().toISOString(),
    vault_path: vaultRoot || manifest?.vault_path || null,
  };
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
  renameSync(tmp, p);
  return next;
}

/** SHA-256 hash prefix used for drift detection. */
export function contentHash(content) {
  return 'sha256:' + createHash('sha256').update(String(content || ''), 'utf-8').digest('hex').slice(0, 32);
}

/**
 * Upsert one row's manifest entry. Pure transform — caller decides when to
 * `saveManifest`. Returns the updated manifest object (mutates in place for
 * call-site simplicity; the saveManifest takes a deep copy via JSON).
 */
export function upsertItem(manifest, id, { hash, path, lastSeen = null } = {}) {
  if (!id) return manifest;
  if (!manifest.items) manifest.items = {};
  manifest.items[id] = {
    hash: hash || null,
    path: path || null,
    last_seen: lastSeen || new Date().toISOString(),
  };
  return manifest;
}

export function removeItem(manifest, id) {
  if (!manifest?.items) return manifest;
  delete manifest.items[id];
  return manifest;
}

/** Return a quick stats snapshot suitable for stdout summaries. */
export function manifestSummary(manifest) {
  const items = manifest?.items || {};
  const ids = Object.keys(items);
  return {
    items_in_manifest: ids.length,
    last_updated: manifest?.updated_at || null,
    last_full_backfill: manifest?.stats?.last_full_backfill || null,
    rows_in_cloud: manifest?.stats?.rows_in_cloud || 0,
    rows_mirrored: manifest?.stats?.rows_mirrored || 0,
    rows_skipped_missing_path: manifest?.stats?.rows_skipped_missing_path || 0,
  };
}
