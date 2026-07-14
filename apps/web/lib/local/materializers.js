// apps/web/lib/local/materializers.js
// Phase D — pure functions that build Markdown + frontmatter for the
// Goal and Schedule Obsidian mirrors. Side-effect free so they're easy
// to unit-test; the actual file write happens in scripts/sync-queue.mjs.
//
// Frontmatter contracts come from 16_LOCAL_FIRST_ARCHITECTURE.md §4.3.
// Canonical paths come from 07_STORAGE_AND_FILE_STRUCTURE.md.

const ASIA_SHANGHAI = 'Asia/Shanghai';

// ── path + slug helpers ─────────────────────────────────────────────────────

/**
 * Convert an arbitrary title into a filesystem-safe slug, capped at 40 chars.
 * Preserves CJK characters because the vault is Chinese-first.
 */
export function slugify(input) {
  if (!input) return 'untitled';
  const cleaned = String(input)
    .trim()
    .replace(/[​-‍﻿]/g, '') // zero-width chars
    .replace(/[\\/:*?"<>|#]/g, '')          // Win/Obsidian unsafe
    .replace(/[\s ]+/g, '-')           // whitespace → hyphen
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  const truncated = [...cleaned].slice(0, 40).join('');
  return truncated || 'untitled';
}

/** Short form of an id used in filenames so collisions across same-titled rows are impossible. */
export function shortId(id) {
  if (!id) return 'noid';
  const s = String(id).replace(/-/g, '');
  return s.length > 8 ? s.slice(0, 8) : s;
}

/** Quarter label for a given date. ISO date YYYY-MM-DD only. */
export function quarterLabel(isoDate) {
  if (!isoDate) return null;
  const m = String(isoDate).match(/^(\d{4})-(\d{2})/);
  if (!m) return null;
  const year = m[1];
  const month = parseInt(m[2], 10);
  const q = Math.ceil(month / 3);
  return `${year}/Q${q}`;
}

/**
 * Decide which year/quarter directory a goal lives in.
 *
 * Priority:
 *   1. goal.dueDate / due_at         (when explicit deadline exists)
 *   2. goal.targetDate / target_date
 *   3. goal.createdAt / created_at
 *   4. fallback: current date in Asia/Shanghai
 */
export function goalQuarterAnchor(goal, now = new Date()) {
  const candidates = [
    goal?.dueDate,
    goal?.due_at,
    goal?.targetDate,
    goal?.target_date,
    goal?.createdAt,
    goal?.created_at,
  ];
  for (const c of candidates) {
    if (!c) continue;
    const iso = String(c).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  }
  // Fallback — Asia/Shanghai today as ISO date.
  const sh = new Date(now.toLocaleString('en-US', { timeZone: ASIA_SHANGHAI }));
  const y = sh.getFullYear();
  const m = String(sh.getMonth() + 1).padStart(2, '0');
  const d = String(sh.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function goalCanonicalPath(goal, now) {
  const anchor = goalQuarterAnchor(goal, now);
  const q = quarterLabel(anchor);
  const slug = slugify(goal?.title || goal?.text || 'goal');
  const sid = shortId(goal?.id);
  return `02-goals/${q}/${slug}-${sid}.md`;
}

export function scheduleCanonicalPath(event) {
  const date = (event?.date || '').slice(0, 10) || 'unknown';
  const slug = slugify(event?.title || 'event');
  const sid = shortId(event?.id);
  return `03-schedule/${date}/${slug}-${sid}.md`;
}

// ── frontmatter helpers ─────────────────────────────────────────────────────

function escapeYAMLString(value) {
  if (value == null) return '';
  const s = String(value);
  // Single-line, escape internal double quotes.
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ').trim()}"`;
}

function frontmatterEntry(key, value) {
  if (value === null || value === undefined) return `${key}: null`;
  if (typeof value === 'boolean') return `${key}: ${value}`;
  if (typeof value === 'number') return `${key}: ${value}`;
  if (Array.isArray(value)) {
    if (value.length === 0) return `${key}: []`;
    return `${key}: [${value.map(escapeYAMLString).join(', ')}]`;
  }
  return `${key}: ${escapeYAMLString(value)}`;
}

function buildFrontmatter(rows) {
  const lines = ['---'];
  for (const [k, v] of rows) lines.push(frontmatterEntry(k, v));
  lines.push('---');
  return lines.join('\n');
}

// ── Markdown builders ───────────────────────────────────────────────────────

/**
 * Build a goal note.
 *
 * Returns { canonical_path, content } so the caller can write to
 *   <vault>/<canonical_path>
 *
 * Frontmatter shape per 16_LOCAL_FIRST_ARCHITECTURE.md §4.3:
 *   id, type=goal, title, column, horizon, status, done, source,
 *   canonical_path, created, updated.
 *
 * Notes section preserves any free-form note already on the goal.
 */
export function buildGoalNote(goal, { now = new Date() } = {}) {
  if (!goal || !goal.id) {
    throw new Error('buildGoalNote: goal.id is required');
  }
  const canonical_path = goalCanonicalPath(goal, now);
  const created = (goal.createdAt || goal.created_at || '').slice(0, 10) || now.toISOString().slice(0, 10);
  const updated = (goal.updatedAt || goal.updated_at || '').slice(0, 10) || now.toISOString().slice(0, 10);

  const fm = buildFrontmatter([
    ['id', goal.id],
    ['type', 'goal'],
    ['title', goal.title || goal.text || ''],
    ['column', goal.column || null],
    ['horizon', goal.horizon || null],
    ['status', goal.status || (goal.done ? 'done' : 'todo')],
    ['done', !!goal.done],
    ['archived', !!goal.archived],
    ['source', 'humaner.me'],
    ['canonical_path', canonical_path],
    ['created', created],
    ['updated', updated],
  ]);

  const noteBody = (goal.note || '').trim();
  const body = noteBody ? `\n## Notes\n\n${noteBody}\n` : `\n## Notes\n\n`;
  const content = `${fm}\n${body}`;
  return { canonical_path, content };
}

/**
 * Build a schedule event note.
 *
 * Frontmatter:
 *   id, type=schedule_event, title, date, start_at, end_at, timezone,
 *   category, done, source, canonical_path, created, updated.
 */
export function buildScheduleNote(event, { now = new Date() } = {}) {
  if (!event || !event.id) {
    throw new Error('buildScheduleNote: event.id is required');
  }
  const canonical_path = scheduleCanonicalPath(event);
  const created = (event.createdAt || event.created_at || '').slice(0, 10) || now.toISOString().slice(0, 10);
  const updated = (event.updatedAt || event.updated_at || '').slice(0, 10) || now.toISOString().slice(0, 10);

  const start_at = event.start_at
    || (event.timeStart && event.date ? `${event.date}T${event.timeStart}:00+08:00` : null);
  const end_at = event.end_at
    || (event.timeEnd && event.date ? `${event.date}T${event.timeEnd}:00+08:00` : null);

  const fm = buildFrontmatter([
    ['id', event.id],
    ['type', 'schedule_event'],
    ['title', event.title || ''],
    ['date', event.date || null],
    ['start_at', start_at],
    ['end_at', end_at],
    ['timezone', event.timezone || ASIA_SHANGHAI],
    ['category', event.category || null],
    ['done', !!event.done],
    ['source', 'humaner.me'],
    ['canonical_path', canonical_path],
    ['created', created],
    ['updated', updated],
  ]);

  const notes = (event.notes || '').trim();
  const body = notes ? `\n## Notes\n\n${notes}\n` : `\n## Notes\n\n`;
  const content = `${fm}\n${body}`;
  return { canonical_path, content };
}

// ── Knowledge → vault note (2026-05-14, design doc 23) ─────────────────────
// Mirror of the Goal/Schedule pattern above for OSBORN Knowledge rows
// (saved_urls). Lifted out of sync-queue.mjs's inline buildVaultMarkdown so
// the same path/frontmatter contract is shared by:
//   * scripts/sync-queue.mjs       (every-5-min drift sync)
//   * scripts/knowledge-vault-backfill.mjs (one-shot exporter)
//   * any future API route that needs to pre-stage a note before write
//
// Pure: no side effects, no fs, no fetch — easy to unit test.
//
// Path convention:
//   * row.obsidian_path wins when present (legacy + queue-written rows
//     already carry it)
//   * Fallback for legacy rows missing obsidian_path:
//     `05-knowledge/<slug>-<shortid>.md`
//   * Path traversal is sanitized (no leading /, no `../` segments)
import { buildKnowledgeMarkdown } from '../../app/api/lib/knowledge/markdown.js';

export function sanitizeVaultRelPath(p) {
  if (!p || typeof p !== 'string') return null;
  // Strip leading slashes + collapse `../` segments. We keep CJK + spaces.
  const segments = p
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..');
  if (segments.length === 0) return null;
  return segments.join('/');
}

/**
 * 2026-05-16 (design doc 29) — when writing into a dedicated Knowledge
 * vault (OBSIDIAN_VAULT vs. KNOWLEDGE_VAULT_PATH), the entire vault IS
 * the knowledge surface, so the `05-knowledge/` folder prefix becomes
 * redundant. This helper strips it; non-prefixed paths pass through
 * unchanged.
 */
export function stripKnowledgeFolderPrefix(p) {
  if (!p || typeof p !== 'string') return p;
  return p.replace(/^05-knowledge\//, '');
}

/**
 * Build a vault-bound Knowledge note from a saved_urls row.
 *
 * @param {Object} row — saved_urls Supabase row
 * @param {Object} [opts]
 * @param {'shared'|'dedicated'} [opts.vault='shared']
 *   - 'shared'    → canonical_path keeps the `05-knowledge/` folder prefix
 *                   so it co-habits with goals/schedule inside osborn-vault
 *   - 'dedicated' → the prefix is stripped; the article lives at the root
 *                   of a dedicated Knowledge vault (design doc 29)
 *
 * Backward-compat: omitting `opts` keeps today's behaviour exactly.
 */
export function buildKnowledgeNote(row, opts = {}) {
  if (!row || !row.id) {
    throw new Error('buildKnowledgeNote: row.id is required');
  }
  const vault = opts.vault === 'dedicated' ? 'dedicated' : 'shared';
  const id = row.id;
  const title = row.title || '(无标题)';
  const slug = slugify(title);
  const sid = shortId(id);

  // Path policy split:
  //   shared    → 05-knowledge/<slug>-<id>.md   (or obsidian_path verbatim)
  //   dedicated → <slug>-<id>.md                (or obsidian_path with prefix stripped)
  const sharedFallback = `05-knowledge/${slug}-${sid}.md`;
  const dedicatedFallback = `${slug}-${sid}.md`;
  const fallback = vault === 'dedicated' ? dedicatedFallback : sharedFallback;
  const fromDb = sanitizeVaultRelPath(row.obsidian_path);
  const canonical_path =
    vault === 'dedicated'
      ? (stripKnowledgeFolderPrefix(fromDb) || fallback)
      : (fromDb || fallback);

  const status = row.read_at ? 'read' : 'unread';
  const saved = row.created_at
    ? String(row.created_at).slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  const content = buildKnowledgeMarkdown({
    id,
    canonicalId: row.id,
    externalId: row.external_id || null,
    type: 'knowledge-item',
    title,
    summary: row.summary || '',
    content: row.content || '',
    tags: row.tags || [],
    source: row.url || null,
    sourcePath: row.source_path || null,
    sourceName: row.source_name || null,
    saved,
    status,
    channel: row.channel || null,
    sourceType: row.source_type || null,
    canonicalPath: canonical_path,
    corpusState: row.corpus_state || 'pending',
    actionState: row.action_state || 'pending',
    reviewAfter: row.review_after || null,
  });

  return { canonical_path, content };
}

/**
 * Decide whether a file on disk and a freshly-built note differ in any way
 * that should trigger a rewrite. We strip the `updated:` frontmatter line so
 * a worker that runs every 5 minutes does not bump file mtime when nothing
 * actually changed in the canonical record.
 *
 * Both inputs are strings — pure function so tests don't need fs.
 */
export function shouldRewriteNote(currentOnDisk, freshContent) {
  if (currentOnDisk == null) return true;
  const norm = (s) =>
    String(s)
      .replace(/\r\n/g, '\n')
      .replace(/^updated:.*$/m, 'updated: -');
  return norm(currentOnDisk) !== norm(freshContent);
}

export const _internals = { ASIA_SHANGHAI };
