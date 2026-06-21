// apps/web/lib/local/vault-reverse-flow.js
// Phase F implementation helpers — pure functions for whitelist filtering,
// field mapping, and 3-way merge. Importable by both the API route and the
// watcher script so the contract stays in one place.
//
// Design contract: docs/osborn-pa-cloud/17_PHASE_F_REVERSE_FLOW_DESIGN.md §4-5
// PR #2 Q1-Q5 answers approved by Osborn on 2026-05-10.

import diff3 from 'diff3';

// ── Whitelists (Q1 — locked, no v0 expansion) ───────────────────────────────

export const KNOWLEDGE_WHITELIST = Object.freeze(['status', 'starred', 'tags']);
export const GOAL_WHITELIST = Object.freeze(['status', 'done', 'archived', 'notes']);
export const SCHEDULE_WHITELIST = Object.freeze(['done', 'notes', 'category']);

export const VALID_ENTITIES = Object.freeze(['knowledge', 'goal', 'schedule']);

export function whitelistFor(entity) {
  if (entity === 'knowledge') return KNOWLEDGE_WHITELIST;
  if (entity === 'goal') return GOAL_WHITELIST;
  if (entity === 'schedule') return SCHEDULE_WHITELIST;
  return null;
}

/**
 * Filter incoming changes to the whitelist for `entity`. Returns
 * { accepted, rejected }. Never throws.
 */
export function applyWhitelist(entity, changes) {
  const allowed = whitelistFor(entity);
  if (!allowed) return { accepted: {}, rejected: Object.keys(changes || {}) };
  const accepted = {};
  const rejected = [];
  for (const [key, value] of Object.entries(changes || {})) {
    if (allowed.includes(key)) accepted[key] = value;
    else rejected.push(key);
  }
  return { accepted, rejected };
}

// ── Field mapping (status → timestamp etc.) ─────────────────────────────────
//
// Knowledge:
//   status: 'unread'   → read_at = null,      archived_at = null
//   status: 'read'     → read_at = <now>,     archived_at = null   (only if was null)
//   status: 'archived' → archived_at = <now>                       (only if was null)
//   starred: true      → starred_at = <now>   (only if was null)
//   starred: false     → starred_at = null
//
// Goal/schedule pass `done`, `archived` through as the booleans they are;
// the canonical-{goals,schedule}.js services already maintain done_at /
// archived_at timestamps when those flip.

export function mapKnowledgeChanges(accepted, existingRow, nowIso) {
  const out = {};
  if ('status' in accepted) {
    const s = accepted.status;
    if (s === 'unread') {
      out.read_at = null;
      out.archived_at = null;
    } else if (s === 'read') {
      out.read_at = existingRow?.read_at || nowIso;
      out.archived_at = null;
    } else if (s === 'archived') {
      out.archived_at = existingRow?.archived_at || nowIso;
    }
  }
  if ('starred' in accepted) {
    if (accepted.starred === true || accepted.starred === 'true') {
      out.starred_at = existingRow?.starred_at || nowIso;
    } else {
      out.starred_at = null;
    }
  }
  if ('tags' in accepted) {
    // Replace wholesale, not merge.
    out.tags = Array.isArray(accepted.tags) ? accepted.tags : [];
  }
  return out;
}

export function mapGoalChanges(accepted) {
  const out = {};
  if ('status' in accepted) out.status = accepted.status;
  if ('done' in accepted) out.done = Boolean(accepted.done);
  if ('archived' in accepted) out.archived = Boolean(accepted.archived);
  if ('notes' in accepted) out.notes = accepted.notes ?? null;
  return out;
}

export function mapScheduleChanges(accepted) {
  const out = {};
  if ('done' in accepted) out.done = Boolean(accepted.done);
  if ('notes' in accepted) out.notes = accepted.notes ?? null;
  if ('category' in accepted) out.category = accepted.category;
  return out;
}

// ── Conflict detection (Q3 — server-wins) ───────────────────────────────────
//
// We compare the watcher's `last_seen_updated_at` against the row's
// current updated_at. If the row moved AND a non-notes field differs from
// the proposed mutation, it's a conflict. Notes-only conflicts route into
// 3-way merge (Q4).

export function detectConflict({ proposedFields, remoteUpdatedAt, lastSeenUpdatedAt, remoteRow }) {
  if (!remoteUpdatedAt || !lastSeenUpdatedAt) return { conflict: false };
  const remote = new Date(remoteUpdatedAt).getTime();
  const seen = new Date(lastSeenUpdatedAt).getTime();
  if (!(remote > seen)) return { conflict: false };

  // Remote moved. Check whether any non-notes field of ours differs.
  const conflictingFields = [];
  for (const key of Object.keys(proposedFields || {})) {
    if (key === 'notes') continue; // notes goes through merge separately
    if (!fieldsEqual(proposedFields[key], remoteRow?.[key])) {
      conflictingFields.push(key);
    }
  }
  if (conflictingFields.length === 0) {
    return { conflict: false, remote_moved: true };
  }
  return {
    conflict: true,
    remote_moved: true,
    conflicting_fields: conflictingFields,
    remote_field_values: pluckSubset(remoteRow, conflictingFields),
  };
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
  return false;
}

function pluckSubset(obj, keys) {
  const out = {};
  if (!obj) return out;
  for (const k of keys) out[k] = obj[k];
  return out;
}

// ── Notes 3-way merge (Q4) ──────────────────────────────────────────────────
//
// Use the diff3 library to merge local + remote against a shared base
// (last_seen_notes provided by the watcher). On clean merge return the
// resulting string. On conflict, return a string with Git-style
// `<<<<<<< remote ======= local >>>>>>>` markers so Obsidian users can
// resolve in their natural editor.

export function mergeNotes({ base, remote, local }) {
  const baseStr = base ?? '';
  const remoteStr = remote ?? '';
  const localStr = local ?? '';

  if (remoteStr === localStr) return { merged: localStr, conflict: false };
  if (baseStr === remoteStr) return { merged: localStr, conflict: false };
  if (baseStr === localStr) return { merged: remoteStr, conflict: false };

  const toLines = (s) => s.split(/\r?\n/);
  const baseLines = toLines(baseStr);
  const remoteLines = toLines(remoteStr);
  const localLines = toLines(localStr);

  const regions = diff3(remoteLines, baseLines, localLines);
  const outLines = [];
  let hadConflict = false;
  for (const region of regions) {
    if (region.ok) {
      outLines.push(...region.ok);
    } else if (region.conflict) {
      hadConflict = true;
      outLines.push('<<<<<<< remote');
      outLines.push(...(region.conflict.a || []));
      outLines.push('=======');
      outLines.push(...(region.conflict.b || []));
      outLines.push('>>>>>>> local');
    }
  }
  return { merged: outLines.join('\n'), conflict: hadConflict };
}

// ── Path → entity inference (used by the watcher) ───────────────────────────
//
// 02-goals/...     → goal
// 03-schedule/...  → schedule
// 05-knowledge/... → knowledge
// anything else    → null (watcher skips)

export function inferEntityFromPath(relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  const top = relPath.split('/')[0] || '';
  if (top === '02-goals') return 'goal';
  if (top === '03-schedule') return 'schedule';
  if (top === '05-knowledge') return 'knowledge';
  return null;
}

// ── Skip rules (Q2/Q3 — iCloud / Obsidian Sync conflict files) ──────────────

export function shouldSkipFile(relPath) {
  if (!relPath) return true;
  if (!relPath.endsWith('.md')) return true;
  // iCloud conflict copies usually look like "Foo (Osborn's MacBook conflict).md".
  if (/\bconflict\b/i.test(relPath)) return true;
  // Obsidian Sync conflict files: "Foo 2.md" or "Foo-1.md" — but those are
  // ambiguous, so we only filter the most explicit pattern: ending in
  // `-conflict.md` or matching `-\d+\.md$` AND being inside _conflicts/ dir.
  if (/-conflict\.md$/i.test(relPath)) return true;
  if (relPath.includes('/_conflicts/')) return true;
  return false;
}
