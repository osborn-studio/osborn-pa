// __tests__/materializers.test.js
// Phase D coverage for the goal/schedule Markdown materializers.
// These functions are pure — no fs, no fetch — so we test the
// frontmatter shape, slug rules, canonical-path policy, and idempotency.

import { describe, it, expect } from 'vitest';
import {
  slugify,
  shortId,
  quarterLabel,
  goalQuarterAnchor,
  goalCanonicalPath,
  scheduleCanonicalPath,
  buildGoalNote,
  buildScheduleNote,
  buildKnowledgeNote,
  shouldRewriteNote,
} from '../lib/local/materializers.js';

describe('slugify', () => {
  it('falls back to "untitled" on empty input', () => {
    expect(slugify('')).toBe('untitled');
    expect(slugify(null)).toBe('untitled');
    expect(slugify('   ')).toBe('untitled');
  });

  it('strips filesystem-unsafe characters and collapses whitespace', () => {
    expect(slugify('Hello / World ?')).toBe('Hello-World');
    expect(slugify('A:B*C"D<E>F|G#H\\I/J')).toBe('ABCDEFGHIJ');
  });

  it('preserves CJK characters (vault is Chinese-first)', () => {
    expect(slugify('与投资人晨会')).toBe('与投资人晨会');
    expect(slugify('完成 大道 P0')).toBe('完成-大道-P0');
  });

  it('caps length at 40 chars', () => {
    const long = 'a'.repeat(80);
    expect([...slugify(long)]).toHaveLength(40);
  });
});

describe('buildKnowledgeNote lifecycle provenance', () => {
  it('preserves canonical, external, and action metadata', () => {
    const note = buildKnowledgeNote({
      id: 'knowledge-1',
      title: 'Agent systems',
      external_id: 'ima-42',
      source_path: '陈斌的知识库/AI/article.md',
      corpus_state: 'ready',
      action_state: 'converted',
      review_after: '2026-07-15T08:00:00.000Z',
    });
    expect(note.content).toContain('external_id: "ima-42"');
    expect(note.content).toContain('source_path: 陈斌的知识库/AI/article.md');
    expect(note.content).toContain('corpus_state: "ready"');
    expect(note.content).toContain('action_state: "converted"');
    expect(note.content).toContain('canonical_id: "knowledge-1"');
  });
});

describe('shortId', () => {
  it('strips dashes and truncates UUIDs to 8 chars', () => {
    expect(shortId('abcd1234-5678-90ab-cdef-1234567890ab')).toBe('abcd1234');
  });
  it('returns "noid" when missing', () => {
    expect(shortId(null)).toBe('noid');
  });
});

describe('quarterLabel', () => {
  it('maps months to quarters', () => {
    expect(quarterLabel('2026-01-15')).toBe('2026/Q1');
    expect(quarterLabel('2026-03-31')).toBe('2026/Q1');
    expect(quarterLabel('2026-04-01')).toBe('2026/Q2');
    expect(quarterLabel('2026-12-31')).toBe('2026/Q4');
  });
  it('returns null for malformed inputs', () => {
    expect(quarterLabel('')).toBeNull();
    expect(quarterLabel('not a date')).toBeNull();
  });
});

describe('goalQuarterAnchor', () => {
  it('prefers explicit due date over created date', () => {
    expect(goalQuarterAnchor({
      dueDate: '2026-09-01',
      createdAt: '2026-05-01',
    })).toBe('2026-09-01');
  });

  it('falls back to created date when no due/target', () => {
    expect(goalQuarterAnchor({ createdAt: '2026-04-15' })).toBe('2026-04-15');
  });

  it('falls back to "now in Asia/Shanghai" when nothing else exists', () => {
    const fixed = new Date('2026-05-10T03:00:00Z'); // 11:00 SH
    expect(goalQuarterAnchor({}, fixed)).toBe('2026-05-10');
  });
});

describe('goalCanonicalPath', () => {
  it('encodes year/quarter/slug-shortid', () => {
    const path = goalCanonicalPath({
      id: '6c1f9a3d-3333-4444-9999-000000000000',
      title: '完成大道 P0',
      dueDate: '2026-09-15',
    });
    expect(path).toBe('02-goals/2026/Q3/完成大道-P0-6c1f9a3d.md');
  });
});

describe('scheduleCanonicalPath', () => {
  it('encodes date/slug-shortid', () => {
    const path = scheduleCanonicalPath({
      id: 'aaaaabbb-1111-2222-3333-000000000000',
      title: '与投资人晨会',
      date: '2026-05-10',
    });
    expect(path).toBe('03-schedule/2026-05-10/与投资人晨会-aaaaabbb.md');
  });

  it('handles missing date gracefully', () => {
    expect(scheduleCanonicalPath({ id: 'x', title: 't' })).toBe('03-schedule/unknown/t-x.md');
  });
});

describe('buildGoalNote', () => {
  const goal = {
    id: '6c1f9a3d-3333-4444-9999-000000000000',
    title: '完成大道 P0',
    column: 'in_progress',
    horizon: 'this_week',
    status: 'in_progress',
    done: false,
    archived: false,
    note: '这是一段备注\n第二行',
    createdAt: '2026-05-09T08:00:00Z',
    updatedAt: '2026-05-10T12:00:00Z',
    dueDate: '2026-09-15',
  };

  it('throws without an id', () => {
    expect(() => buildGoalNote({ title: 'no id' })).toThrow();
  });

  it('writes a complete frontmatter block matching the spec', () => {
    const { canonical_path, content } = buildGoalNote(goal);
    expect(canonical_path).toBe('02-goals/2026/Q3/完成大道-P0-6c1f9a3d.md');
    expect(content.startsWith('---\n')).toBe(true);
    expect(content).toContain('id: "6c1f9a3d-3333-4444-9999-000000000000"');
    expect(content).toContain('type: "goal"');
    expect(content).toContain('title: "完成大道 P0"');
    expect(content).toContain('column: "in_progress"');
    expect(content).toContain('horizon: "this_week"');
    expect(content).toContain('status: "in_progress"');
    expect(content).toContain('done: false');
    expect(content).toContain('archived: false');
    expect(content).toContain('source: "osbornpa.com"');
    expect(content).toContain(`canonical_path: "${canonical_path}"`);
    expect(content).toContain('created: "2026-05-09"');
    expect(content).toContain('updated: "2026-05-10"');
    expect(content).toContain('## Notes');
    expect(content).toContain('这是一段备注'); // first line of note preserved
  });

  it('is idempotent — calling twice with same input yields identical output', () => {
    const a = buildGoalNote(goal);
    const b = buildGoalNote(goal);
    expect(a.content).toBe(b.content);
    expect(a.canonical_path).toBe(b.canonical_path);
  });

  it('handles missing optional fields without crashing', () => {
    const minimal = buildGoalNote({ id: 'x', text: 'minimal', createdAt: '2026-05-10' });
    expect(minimal.canonical_path).toMatch(/^02-goals\/2026\/Q2\/minimal-x\.md$/);
    expect(minimal.content).toContain('type: "goal"');
    expect(minimal.content).toContain('column: null');
  });

  it('escapes double quotes inside the title', () => {
    const out = buildGoalNote({ id: 'x', title: 'a "quoted" goal', createdAt: '2026-05-10' });
    expect(out.content).toContain('title: "a \\"quoted\\" goal"');
  });
});

describe('buildScheduleNote', () => {
  const event = {
    id: 'aaaaabbb-1111-2222-3333-000000000000',
    title: '与投资人晨会',
    date: '2026-05-10',
    timeStart: '09:00',
    timeEnd: '10:00',
    category: 'Work',
    done: false,
    notes: '准备 deck',
    createdAt: '2026-05-09T22:00:00Z',
    updatedAt: '2026-05-10T01:00:00Z',
  };

  it('writes a complete frontmatter block matching the spec', () => {
    const { canonical_path, content } = buildScheduleNote(event);
    expect(canonical_path).toBe('03-schedule/2026-05-10/与投资人晨会-aaaaabbb.md');
    expect(content).toContain('type: "schedule_event"');
    expect(content).toContain('title: "与投资人晨会"');
    expect(content).toContain('date: "2026-05-10"');
    expect(content).toContain('start_at: "2026-05-10T09:00:00+08:00"');
    expect(content).toContain('end_at: "2026-05-10T10:00:00+08:00"');
    expect(content).toContain('timezone: "Asia/Shanghai"');
    expect(content).toContain('category: "Work"');
    expect(content).toContain('done: false');
    expect(content).toContain('source: "osbornpa.com"');
    expect(content).toContain('## Notes');
    expect(content).toContain('准备 deck');
  });

  it('is idempotent', () => {
    const a = buildScheduleNote(event);
    const b = buildScheduleNote(event);
    expect(a.content).toBe(b.content);
  });

  it('falls back when start_at/end_at already provided as ISO', () => {
    const ev = {
      id: 'zzz',
      title: 'iso event',
      date: '2026-05-10',
      start_at: '2026-05-10T09:00:00Z',
      end_at: '2026-05-10T10:00:00Z',
    };
    const out = buildScheduleNote(ev);
    expect(out.content).toContain('start_at: "2026-05-10T09:00:00Z"');
  });

  it('throws without an id', () => {
    expect(() => buildScheduleNote({ title: 'no id' })).toThrow();
  });
});

describe('shouldRewriteNote (idempotency guard)', () => {
  it('returns true when nothing on disk', () => {
    expect(shouldRewriteNote(null, 'fresh')).toBe(true);
  });

  it('returns false when only the updated: line differs', () => {
    const a = '---\nid: "x"\nupdated: "2026-05-09"\n---\nbody';
    const b = '---\nid: "x"\nupdated: "2026-05-10"\n---\nbody';
    expect(shouldRewriteNote(a, b)).toBe(false);
  });

  it('returns true when any other field differs', () => {
    const a = '---\nid: "x"\ntitle: "old"\nupdated: "2026-05-09"\n---\nbody';
    const b = '---\nid: "x"\ntitle: "new"\nupdated: "2026-05-09"\n---\nbody';
    expect(shouldRewriteNote(a, b)).toBe(true);
  });

  it('returns true when body differs', () => {
    const a = '---\nid: "x"\n---\nold body';
    const b = '---\nid: "x"\n---\nnew body';
    expect(shouldRewriteNote(a, b)).toBe(true);
  });

  it('treats CRLF and LF as equal', () => {
    const a = '---\r\nid: "x"\r\n---\r\nbody';
    const b = '---\nid: "x"\n---\nbody';
    expect(shouldRewriteNote(a, b)).toBe(false);
  });
});
