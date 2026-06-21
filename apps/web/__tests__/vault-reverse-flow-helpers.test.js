// __tests__/vault-reverse-flow-helpers.test.js
// Phase F — pure helper coverage: whitelist filtering, field mapping,
// conflict detection, and notes 3-way merge.

import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_WHITELIST,
  GOAL_WHITELIST,
  SCHEDULE_WHITELIST,
  applyWhitelist,
  detectConflict,
  inferEntityFromPath,
  mapGoalChanges,
  mapKnowledgeChanges,
  mapScheduleChanges,
  mergeNotes,
  shouldSkipFile,
  whitelistFor,
} from '../lib/local/vault-reverse-flow.js';

describe('whitelists (Q1 locked)', () => {
  it('knowledge has exactly status/starred/tags', () => {
    expect([...KNOWLEDGE_WHITELIST].sort()).toEqual(['starred', 'status', 'tags']);
  });
  it('goal has exactly status/done/archived/notes', () => {
    expect([...GOAL_WHITELIST].sort()).toEqual(['archived', 'done', 'notes', 'status']);
  });
  it('schedule has exactly done/notes/category', () => {
    expect([...SCHEDULE_WHITELIST].sort()).toEqual(['category', 'done', 'notes']);
  });
  it('whitelistFor returns null for unknown entity', () => {
    expect(whitelistFor('cats')).toBeNull();
  });
});

describe('applyWhitelist', () => {
  it('passes through whitelisted fields and lists rejected ones', () => {
    const { accepted, rejected } = applyWhitelist('goal', {
      status: 'done',
      notes: 'finished',
      title: 'should be rejected',
      created_at: '2026-01-01',
    });
    expect(accepted).toEqual({ status: 'done', notes: 'finished' });
    expect(rejected.sort()).toEqual(['created_at', 'title']);
  });
  it('returns empty accepted + all rejected for unknown entity', () => {
    const { accepted, rejected } = applyWhitelist('cats', { a: 1, b: 2 });
    expect(accepted).toEqual({});
    expect(rejected.sort()).toEqual(['a', 'b']);
  });
  it('handles null/undefined changes gracefully', () => {
    expect(applyWhitelist('goal', null).accepted).toEqual({});
    expect(applyWhitelist('goal', undefined).rejected).toEqual([]);
  });
});

describe('mapKnowledgeChanges', () => {
  const now = '2026-05-11T03:00:00.000Z';

  it('status:archived stamps archived_at when previously null', () => {
    const out = mapKnowledgeChanges({ status: 'archived' }, { archived_at: null }, now);
    expect(out.archived_at).toBe(now);
  });
  it('status:archived preserves existing archived_at', () => {
    const out = mapKnowledgeChanges({ status: 'archived' }, { archived_at: '2026-01-01T00:00:00Z' }, now);
    expect(out.archived_at).toBe('2026-01-01T00:00:00Z');
  });
  it('status:unread clears read_at and archived_at', () => {
    const out = mapKnowledgeChanges({ status: 'unread' }, { read_at: now, archived_at: now }, now);
    expect(out.read_at).toBeNull();
    expect(out.archived_at).toBeNull();
  });
  it('starred:true stamps starred_at', () => {
    const out = mapKnowledgeChanges({ starred: true }, { starred_at: null }, now);
    expect(out.starred_at).toBe(now);
  });
  it('starred:false clears starred_at', () => {
    const out = mapKnowledgeChanges({ starred: false }, { starred_at: now }, now);
    expect(out.starred_at).toBeNull();
  });
  it('tags replaces wholesale, not merges', () => {
    const out = mapKnowledgeChanges({ tags: ['ai', 'research'] }, { tags: ['old'] }, now);
    expect(out.tags).toEqual(['ai', 'research']);
  });
});

describe('mapGoalChanges', () => {
  it('coerces done/archived to booleans', () => {
    expect(mapGoalChanges({ done: 1, archived: 0 })).toEqual({ done: true, archived: false });
  });
  it('passes status and notes through', () => {
    expect(mapGoalChanges({ status: 'done', notes: 'shipped it' })).toEqual({
      status: 'done',
      notes: 'shipped it',
    });
  });
});

describe('mapScheduleChanges', () => {
  it('preserves category, done, notes', () => {
    expect(mapScheduleChanges({ category: 'Work', done: true, notes: 'recap' })).toEqual({
      category: 'Work',
      done: true,
      notes: 'recap',
    });
  });
});

describe('detectConflict', () => {
  const baseRow = { done: false, status: 'todo', notes: 'old', updated_at: '2026-05-10T00:00:00Z' };

  it('no conflict when remote did not move', () => {
    const r = detectConflict({
      proposedFields: { done: true },
      remoteUpdatedAt: '2026-05-10T00:00:00Z',
      lastSeenUpdatedAt: '2026-05-10T00:00:00Z',
      remoteRow: baseRow,
    });
    expect(r.conflict).toBe(false);
  });

  it('no conflict when remote moved but proposed field already matches', () => {
    const r = detectConflict({
      proposedFields: { done: true },
      remoteUpdatedAt: '2026-05-11T00:00:00Z',
      lastSeenUpdatedAt: '2026-05-10T00:00:00Z',
      remoteRow: { ...baseRow, done: true },
    });
    expect(r.conflict).toBe(false);
    expect(r.remote_moved).toBe(true);
  });

  it('conflict on non-notes field divergence', () => {
    const r = detectConflict({
      proposedFields: { status: 'done', done: true },
      remoteUpdatedAt: '2026-05-11T00:00:00Z',
      lastSeenUpdatedAt: '2026-05-10T00:00:00Z',
      remoteRow: { ...baseRow, status: 'archived' },
    });
    expect(r.conflict).toBe(true);
    // baseRow has status:'todo' done:false; remote moved to status:'archived' done:false.
    // Proposed status:'done' done:true → status conflicts; done also conflicts (true vs false).
    expect(r.conflicting_fields.sort()).toEqual(['done', 'status']);
    expect(r.remote_field_values).toEqual({ status: 'archived', done: false });
  });

  it('notes-only divergence is NOT a conflict (Q4 — merge path)', () => {
    const r = detectConflict({
      proposedFields: { notes: 'mine' },
      remoteUpdatedAt: '2026-05-11T00:00:00Z',
      lastSeenUpdatedAt: '2026-05-10T00:00:00Z',
      remoteRow: { ...baseRow, notes: 'theirs' },
    });
    expect(r.conflict).toBe(false);
    expect(r.remote_moved).toBe(true);
  });

  it('missing timestamps → no conflict', () => {
    const r = detectConflict({
      proposedFields: { done: true },
      remoteUpdatedAt: null,
      lastSeenUpdatedAt: null,
      remoteRow: baseRow,
    });
    expect(r.conflict).toBe(false);
  });
});

describe('mergeNotes', () => {
  it('identical local and remote returns local', () => {
    const r = mergeNotes({ base: 'A', remote: 'A', local: 'A' });
    expect(r.conflict).toBe(false);
    expect(r.merged).toBe('A');
  });
  it('remote unchanged → adopt local', () => {
    const r = mergeNotes({ base: 'A', remote: 'A', local: 'A\nB' });
    expect(r.conflict).toBe(false);
    expect(r.merged).toBe('A\nB');
  });
  it('local unchanged → adopt remote', () => {
    const r = mergeNotes({ base: 'A', remote: 'A\nB', local: 'A' });
    expect(r.conflict).toBe(false);
    expect(r.merged).toBe('A\nB');
  });
  it('non-overlapping additions merge cleanly', () => {
    const r = mergeNotes({
      base: 'line1\nline2',
      remote: 'line1\nline2\nremoteAdd',
      local: 'localAdd\nline1\nline2',
    });
    expect(r.conflict).toBe(false);
    expect(r.merged).toContain('remoteAdd');
    expect(r.merged).toContain('localAdd');
  });
  it('overlapping edits produce Git-style markers', () => {
    const r = mergeNotes({
      base: 'shared\nold',
      remote: 'shared\nremote-edit',
      local: 'shared\nlocal-edit',
    });
    expect(r.conflict).toBe(true);
    expect(r.merged).toContain('<<<<<<< remote');
    expect(r.merged).toContain('=======');
    expect(r.merged).toContain('>>>>>>> local');
  });
  it('null base/remote/local degrade to empty strings', () => {
    const r = mergeNotes({ base: null, remote: null, local: null });
    expect(r.conflict).toBe(false);
    expect(r.merged).toBe('');
  });
});

describe('inferEntityFromPath', () => {
  it('maps top folder to entity', () => {
    expect(inferEntityFromPath('02-goals/2026/Q2/foo-abc.md')).toBe('goal');
    expect(inferEntityFromPath('03-schedule/2026-05-11/foo-abc.md')).toBe('schedule');
    expect(inferEntityFromPath('05-knowledge/foo-abc.md')).toBe('knowledge');
  });
  it('returns null for non-canonical paths', () => {
    expect(inferEntityFromPath('99-random/note.md')).toBeNull();
    expect(inferEntityFromPath('')).toBeNull();
    expect(inferEntityFromPath(null)).toBeNull();
  });
});

describe('shouldSkipFile', () => {
  it('skips non-md', () => {
    expect(shouldSkipFile('02-goals/foo.txt')).toBe(true);
  });
  it('skips iCloud conflict copies', () => {
    expect(shouldSkipFile("02-goals/Foo (Osborn's MacBook conflict).md")).toBe(true);
  });
  it('skips -conflict.md files', () => {
    expect(shouldSkipFile('02-goals/foo-conflict.md')).toBe(true);
  });
  it('skips files in _conflicts/ directory', () => {
    expect(shouldSkipFile('02-goals/_conflicts/foo.md')).toBe(true);
  });
  it('accepts normal canonical files', () => {
    expect(shouldSkipFile('02-goals/2026/Q2/foo-abc.md')).toBe(false);
  });
});
