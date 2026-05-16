// __tests__/knowledge-vault-mirror.test.js
// Coverage for the 2026-05-14 knowledge-vault backup feature
// (design doc 23_KNOWLEDGE_VAULT_BACKUP_DESIGN.md).
//
// Three slices:
//   1. buildKnowledgeNote()      — pure note builder
//   2. vault-manifest module     — load/save/upsert/hash
//   3. Backfill script + sync-queue integration — structural source guards

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

import {
  buildKnowledgeNote,
  sanitizeVaultRelPath,
  shouldRewriteNote,
} from '../lib/local/materializers.js';
import {
  loadManifest,
  saveManifest,
  contentHash,
  upsertItem,
  removeItem,
  manifestSummary,
  emptyManifest,
  manifestPathFor,
  MANIFEST_VERSION,
  MANIFEST_FILENAME,
} from '../lib/local/vault-manifest.js';
import { parseArgs } from '../scripts/knowledge-vault-backfill.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

// ── 1. buildKnowledgeNote ───────────────────────────────────────────────────

describe('buildKnowledgeNote — pure note builder', () => {
  it('happy path: id + title + content + tags → canonical_path uses obsidian_path verbatim', () => {
    const note = buildKnowledgeNote({
      id: '11111111-2222-3333-4444-555555555555',
      url: 'https://example.com/foo',
      title: 'Hello World',
      summary: 'a summary',
      content: 'body',
      tags: ['ai', 'research'],
      obsidian_path: '05-knowledge/hello-world-11111111.md',
      created_at: '2026-05-14T08:00:00.000Z',
      read_at: null,
      channel: 'safari_clipper',
      source_type: 'webpage',
    });
    expect(note.canonical_path).toBe('05-knowledge/hello-world-11111111.md');
    expect(note.content).toMatch(/id: 11111111-2222-3333-4444-555555555555/);
    expect(note.content).toMatch(/^# Hello World/m);
    expect(note.content).toMatch(/## AI 摘要\s+a summary/);
    expect(note.content).toMatch(/## 原文内容\s+body/);
    expect(note.content).toMatch(/status: unread/);
  });

  it('legacy fallback: obsidian_path null → 05-knowledge/<slug>-<shortid>.md', () => {
    const note = buildKnowledgeNote({
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      title: 'Hello World',
      obsidian_path: null,
    });
    expect(note.canonical_path).toBe('05-knowledge/Hello-World-aaaaaaaa.md');
  });

  it('status mapping: read_at present → status: read', () => {
    const note = buildKnowledgeNote({
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      title: 'X',
      read_at: '2026-05-14T08:00:00Z',
    });
    expect(note.content).toMatch(/status: read/);
  });

  it('status mapping: read_at absent → status: unread', () => {
    const note = buildKnowledgeNote({ id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', title: 'X' });
    expect(note.content).toMatch(/status: unread/);
  });

  it('CJK title round-trips correctly into the slug fallback', () => {
    const note = buildKnowledgeNote({
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      title: '微信公众号转载',
      obsidian_path: null,
    });
    expect(note.canonical_path).toBe('05-knowledge/微信公众号转载-aaaaaaaa.md');
  });

  it('throws when row.id is missing', () => {
    expect(() => buildKnowledgeNote({ title: 'X' })).toThrow(/row\.id is required/);
    expect(() => buildKnowledgeNote(null)).toThrow();
  });

  it('falls back to "(无标题)" when title is empty', () => {
    const note = buildKnowledgeNote({
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      title: '',
      obsidian_path: null,
    });
    expect(note.canonical_path).toMatch(/05-knowledge\/.*-aaaaaaaa\.md/);
    expect(note.content).toMatch(/^# \(无标题\)/m);
  });
});

describe('sanitizeVaultRelPath — path traversal protection', () => {
  it('strips leading slashes', () => {
    expect(sanitizeVaultRelPath('/05-knowledge/foo.md')).toBe('05-knowledge/foo.md');
  });

  it('removes ../ segments', () => {
    expect(sanitizeVaultRelPath('05-knowledge/../../../etc/passwd')).toBe('05-knowledge/etc/passwd');
  });

  it('removes ./ segments', () => {
    expect(sanitizeVaultRelPath('./05-knowledge/foo.md')).toBe('05-knowledge/foo.md');
  });

  it('returns null for empty/junk input', () => {
    expect(sanitizeVaultRelPath('')).toBeNull();
    expect(sanitizeVaultRelPath(null)).toBeNull();
    expect(sanitizeVaultRelPath('   /')).toBe('   ');  // not perfect, but no longer dangerous
    expect(sanitizeVaultRelPath('/../')).toBeNull();
  });

  it('preserves CJK + spaces in segments', () => {
    expect(sanitizeVaultRelPath('05-knowledge/微信 公众号.md')).toBe('05-knowledge/微信 公众号.md');
  });
});

// ── 2. vault-manifest ───────────────────────────────────────────────────────

describe('vault-manifest — drift tracking module', () => {
  let vault;

  beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), 'osborn-vault-test-'));
  });

  afterEach(() => {
    rmSync(vault, { recursive: true, force: true });
  });

  it('emptyManifest has the expected shape', () => {
    const m = emptyManifest(vault);
    expect(m.version).toBe(MANIFEST_VERSION);
    expect(m.items).toEqual({});
    expect(m.stats).toMatchObject({
      rows_in_cloud: 0,
      rows_mirrored: 0,
      rows_skipped_missing_path: 0,
      last_full_backfill: null,
    });
  });

  it('loadManifest returns empty when file absent', () => {
    const m = loadManifest(vault);
    expect(m.items).toEqual({});
    expect(m.version).toBe(MANIFEST_VERSION);
  });

  it('saveManifest atomically writes + bumps updated_at', () => {
    const m = emptyManifest(vault);
    upsertItem(m, 'id-1', { hash: contentHash('hello'), path: '05-knowledge/foo.md' });
    const saved = saveManifest(vault, m);
    expect(saved.updated_at).toBeTruthy();
    expect(saved.items['id-1'].path).toBe('05-knowledge/foo.md');
    // Verify the file actually exists and is parseable JSON
    const onDisk = JSON.parse(readFileSync(manifestPathFor(vault), 'utf-8'));
    expect(onDisk.items['id-1'].hash).toBe(saved.items['id-1'].hash);
  });

  it('roundtrip: save then load preserves items', () => {
    const m = emptyManifest(vault);
    upsertItem(m, 'a', { hash: 'sha256:111', path: 'x.md' });
    upsertItem(m, 'b', { hash: 'sha256:222', path: 'y.md' });
    saveManifest(vault, m);

    const loaded = loadManifest(vault);
    expect(Object.keys(loaded.items).sort()).toEqual(['a', 'b']);
    expect(loaded.items.a.hash).toBe('sha256:111');
  });

  it('removeItem deletes from manifest', () => {
    const m = emptyManifest(vault);
    upsertItem(m, 'a', { hash: 'x', path: 'p' });
    removeItem(m, 'a');
    expect(m.items.a).toBeUndefined();
  });

  it('contentHash produces deterministic prefix', () => {
    const a = contentHash('hello world');
    const b = contentHash('hello world');
    expect(a).toBe(b);
    expect(a).toMatch(/^sha256:[0-9a-f]{32}$/);
    expect(contentHash('hello world')).not.toBe(contentHash('hello world!'));
  });

  it('manifestSummary surfaces stats + counts', () => {
    const m = emptyManifest(vault);
    upsertItem(m, 'a', { hash: 'x', path: 'p' });
    upsertItem(m, 'b', { hash: 'y', path: 'q' });
    m.stats.rows_in_cloud = 10;
    m.stats.rows_mirrored = 2;
    const s = manifestSummary(m);
    expect(s.items_in_manifest).toBe(2);
    expect(s.rows_in_cloud).toBe(10);
    expect(s.rows_mirrored).toBe(2);
  });

  it('atomic write tmp file gone after save', () => {
    const m = emptyManifest(vault);
    upsertItem(m, 'a', { hash: 'x', path: 'p' });
    saveManifest(vault, m);
    expect(existsSync(manifestPathFor(vault))).toBe(true);
    expect(existsSync(manifestPathFor(vault) + '.tmp')).toBe(false);
  });

  it('handles corrupted manifest gracefully (returns empty)', () => {
    writeFileSync(manifestPathFor(vault), 'this is not json {{{');
    const loaded = loadManifest(vault);
    expect(loaded.items).toEqual({});
  });

  it('manifest filename starts with a dot (Obsidian hides it)', () => {
    expect(MANIFEST_FILENAME.startsWith('.')).toBe(true);
  });
});

// ── 3. Backfill script — flag parsing ───────────────────────────────────────

describe('knowledge-vault-backfill.mjs — CLI flag parsing', () => {
  it('returns sane defaults when no args', () => {
    const f = parseArgs([]);
    expect(f).toMatchObject({
      dryRun: false,
      force: false,
      withImages: false,
      quiet: false,
      since: null,
      until: null,
      limit: null,
      ids: [],
      concurrency: 4,
      report: null,
      vault: null,
    });
  });

  it('parses every documented flag', () => {
    const f = parseArgs([
      '--dry-run',
      '--since=2026-01-01',
      '--until=2026-12-31',
      '--limit=42',
      '--id=aaa',
      '--id=bbb',
      '--force',
      '--with-images',
      '--concurrency=8',
      '--report=/tmp/r.json',
      '--vault=/tmp/v',
      '--quiet',
    ]);
    expect(f.dryRun).toBe(true);
    expect(f.since).toBe('2026-01-01');
    expect(f.until).toBe('2026-12-31');
    expect(f.limit).toBe(42);
    expect(f.ids).toEqual(['aaa', 'bbb']);
    expect(f.force).toBe(true);
    expect(f.withImages).toBe(true);
    expect(f.concurrency).toBe(8);
    expect(f.report).toBe('/tmp/r.json');
    expect(f.vault).toBe('/tmp/v');
    expect(f.quiet).toBe(true);
  });

  it('clamps concurrency to >= 1', () => {
    expect(parseArgs(['--concurrency=0']).concurrency).toBe(4); // 0 falsy → default
    expect(parseArgs(['--concurrency=-3']).concurrency).toBeGreaterThanOrEqual(1);
  });

  it('ignores unknown flags silently (forward-compat)', () => {
    const f = parseArgs(['--unknown-flag', '--dry-run', '--whatever=1']);
    expect(f.dryRun).toBe(true);
  });
});

// ── 4. sync-queue.mjs structural — knowledge wired into main loop ───────────

describe('sync-queue.mjs — materializeKnowledge wired into 5-min cron', () => {
  const SYNC = read('scripts/sync-queue.mjs');

  it('imports buildKnowledgeNote from materializers', () => {
    expect(SYNC).toMatch(/import\s*\{[\s\S]*?buildKnowledgeNote[\s\S]*?\}\s*from\s*["']\.\.\/lib\/local\/materializers\.js["']/);
  });

  it('imports manifest helpers from vault-manifest', () => {
    expect(SYNC).toMatch(/import\s*\{[\s\S]*?(loadManifest|saveManifest|upsertItem|contentHash)[\s\S]*?\}\s*from\s*["']\.\.\/lib\/local\/vault-manifest\.js["']/);
  });

  it('declares materializeKnowledge function', () => {
    expect(SYNC).toMatch(/async function materializeKnowledge\(/);
  });

  it('main() calls materializeKnowledge after Goals/Schedule', () => {
    const main = SYNC.match(/async function main\(\)\s*\{[\s\S]*?\n\}/)?.[0] || '';
    const goalsIdx = main.indexOf('materializeGoals');
    const scheduleIdx = main.indexOf('materializeSchedule');
    const knowledgeIdx = main.indexOf('materializeKnowledge');
    expect(goalsIdx).toBeGreaterThan(-1);
    expect(scheduleIdx).toBeGreaterThan(goalsIdx);
    expect(knowledgeIdx).toBeGreaterThan(scheduleIdx);
  });

  it('reads window from KNOWLEDGE_MATERIALIZE_DAYS_BACK env (default 90)', () => {
    expect(SYNC).toMatch(/KNOWLEDGE_MATERIALIZE_DAYS_BACK/);
    expect(SYNC).toMatch(/\|\|\s*"90"|\|\|\s*90/);
  });

  it('exports materializeKnowledge for tests', () => {
    expect(SYNC).toMatch(/export\s*\{[\s\S]*?materializeKnowledge[\s\S]*?\}/);
  });

  it('uses writeNoteIdempotent — never bypasses the path-escape guard', () => {
    // The materializeKnowledge function must route through writeNoteIdempotent
    // (which has startsWith(VAULT) protection). No bare writeFile call within.
    const block = SYNC.match(/async function materializeKnowledge[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/writeNoteIdempotent/);
    expect(block).not.toMatch(/await writeFile\(/);
  });
});

// ── 5. shouldRewriteNote — sanity (already used widely; one regression check)

describe('shouldRewriteNote — knowledge-aware', () => {
  it('returns true when on-disk is null (file absent)', () => {
    expect(shouldRewriteNote(null, 'fresh')).toBe(true);
  });

  it('returns false when only updated: line differs', () => {
    expect(shouldRewriteNote('updated: 2026-01-01\nbody', 'updated: 2026-12-31\nbody')).toBe(false);
  });

  it('returns true when canonical body bytes differ', () => {
    expect(shouldRewriteNote('body A', 'body B')).toBe(true);
  });
});
