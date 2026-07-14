// __tests__/vault-watcher-units.test.js
// Phase F — unit coverage on the pure pieces of scripts/vault-watcher.mjs
// (notes section extraction + diff). The chokidar runner itself is not
// tested in vitest — that would require a real filesystem fixture; the
// integration smoke runs on Mac mini.

import { describe, expect, it } from 'vitest';
import {
  extractNotesSection,
  projectWhitelisted,
  diffWhitelisted,
} from '../scripts/vault-watcher.mjs';

describe('extractNotesSection', () => {
  it('returns empty when no ## Notes heading', () => {
    expect(extractNotesSection('# Title\n\nbody\n')).toBe('');
  });

  it('captures content under ## Notes until EOF', () => {
    const md = '# Title\n\n## Notes\n\nLine A\nLine B\n';
    expect(extractNotesSection(md)).toBe('Line A\nLine B');
  });

  it('stops at the next H2 heading', () => {
    const md = '## Notes\nfirst\n## Other\nlater\n';
    expect(extractNotesSection(md)).toBe('first');
  });

  it('trims leading + trailing blank lines but preserves internal blanks', () => {
    const md = '## Notes\n\n\npara1\n\npara2\n\n\n';
    expect(extractNotesSection(md)).toBe('para1\n\npara2');
  });

  it('returns empty for null/undefined input', () => {
    expect(extractNotesSection(null)).toBe('');
    expect(extractNotesSection(undefined)).toBe('');
  });
});

describe('projectWhitelisted', () => {
  it('picks goal whitelist fields from frontmatter + notes', () => {
    const out = projectWhitelisted(
      'goal',
      { id: 'x', title: 'rejected', status: 'done', done: true, archived: false, junk: 1 },
      'my notes',
    );
    expect(out).toEqual({ status: 'done', done: true, archived: false, notes: 'my notes' });
  });

  it('returns null for unknown entity', () => {
    expect(projectWhitelisted('cats', {}, '')).toBeNull();
  });

  it('schedule projection includes notes from body section, not frontmatter', () => {
    const out = projectWhitelisted(
      'schedule',
      { done: true, category: 'Work' },
      'body notes',
    );
    expect(out).toEqual({ done: true, category: 'Work', notes: 'body notes' });
  });

  it('knowledge projection has no notes field', () => {
    const out = projectWhitelisted(
      'knowledge',
      { status: 'archived', tags: ['ai'], starred: true },
      'body ignored for knowledge',
    );
    expect(out).toEqual({ status: 'archived', tags: ['ai'], starred: true });
  });
});

describe('diffWhitelisted', () => {
  it('empty when projections identical', () => {
    const p = { status: 'todo', done: false, notes: 'same' };
    expect(diffWhitelisted(p, p)).toEqual({});
  });

  it('picks up single-field changes', () => {
    const prev = { status: 'todo', done: false, notes: 'same' };
    const curr = { status: 'done', done: true, notes: 'same' };
    expect(diffWhitelisted(prev, curr)).toEqual({ status: 'done', done: true });
  });

  it('detects array changes order-insensitively', () => {
    expect(diffWhitelisted(
      { tags: ['ai', 'ml'] },
      { tags: ['ml', 'ai'] },
    )).toEqual({});
    expect(diffWhitelisted(
      { tags: ['ai'] },
      { tags: ['ai', 'new'] },
    )).toEqual({ tags: ['ai', 'new'] });
  });

  it('treats null and undefined as equal', () => {
    expect(diffWhitelisted({ notes: null }, { notes: undefined })).toEqual({});
  });

  it('returns full curr when prev is empty', () => {
    expect(diffWhitelisted(null, { status: 'done' })).toEqual({ status: 'done' });
  });
});
