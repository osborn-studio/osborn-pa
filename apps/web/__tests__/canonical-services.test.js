// __tests__/canonical-services.test.js
// Phase C — wire-format mappers for the canonical Goal / Schedule services.
// We test the pure mapping functions against representative Supabase rows
// so any future schema drift fails loudly before hitting production.

import { describe, it, expect } from 'vitest';
import { rowToWireFormat as goalRow } from '../app/api/lib/services/canonical-goals.js';
import { rowToWireFormat as scheduleRow } from '../app/api/lib/services/canonical-schedule.js';

describe('canonical-goals.rowToWireFormat', () => {
  it('maps a Supabase goal row to the wire shape /api/notion-goals returns', () => {
    const row = {
      id: 'gg-uuid',
      title: '完成 P0',
      column_name: 'today',
      done: false,
      done_at: null,
      archived: false,
      archived_at: null,
      status: 'todo',
      notes: 'context',
      notion_page_id: 'notion-abc',
      created_at: '2026-05-01T00:00:00Z',
      updated_at: '2026-05-10T00:00:00Z',
    };
    const wire = goalRow(row);
    expect(wire).toEqual({
      id: 'gg-uuid',
      text: '完成 P0',
      column: 'today',
      done: false,
      doneAt: null,
      archived: false,
      archivedAt: null,
      status: 'todo',
      note: 'context',
      color: null,
      createdAt: '2026-05-01T00:00:00Z',
      updatedAt: '2026-05-10T00:00:00Z',
      notionPageId: 'notion-abc',
    });
  });

  it('falls back for missing column_name and notes', () => {
    const wire = goalRow({ id: 'g', title: 't', column_name: null, notes: null });
    expect(wire.column).toBe('today');
    expect(wire.note).toBe('');
    expect(wire.notionPageId).toBeNull();
  });

  it('coerces done/archived to booleans', () => {
    const wire = goalRow({ id: 'g', title: 't', done: 1, archived: 0 });
    expect(wire.done).toBe(true);
    expect(wire.archived).toBe(false);
  });
});

describe('canonical-schedule.rowToWireFormat', () => {
  it('maps a Supabase event row, splitting start_at/end_at into clock times', () => {
    const row = {
      id: 'ev-uuid',
      title: '与投资人晨会',
      date: '2026-05-10',
      start_at: '2026-05-10T09:00:00+08:00',
      end_at: '2026-05-10T10:00:00+08:00',
      timezone: 'Asia/Shanghai',
      category: 'Work',
      done: false,
      notes: '准备 deck',
      status: 'scheduled',
      notion_page_id: 'notion-xyz',
      created_at: '2026-05-01T00:00:00Z',
      updated_at: '2026-05-10T00:00:00Z',
    };
    const wire = scheduleRow(row);
    expect(wire.id).toBe('ev-uuid');
    expect(wire.title).toBe('与投资人晨会');
    expect(wire.date).toBe('2026-05-10');
    expect(wire.timeStart).toBe('09:00');
    expect(wire.timeEnd).toBe('10:00');
    expect(wire.timezone).toBe('Asia/Shanghai');
    expect(wire.category).toBe('Work');
    expect(wire.done).toBe(false);
    expect(wire.notes).toBe('准备 deck');
    expect(wire.notionPageId).toBe('notion-xyz');
  });

  it('returns null timeStart/timeEnd when start_at/end_at missing', () => {
    const wire = scheduleRow({ id: 'e', title: 'all-day', date: '2026-05-10', start_at: null, end_at: null });
    expect(wire.timeStart).toBeNull();
    expect(wire.timeEnd).toBeNull();
  });

  it('defaults timezone to Asia/Shanghai', () => {
    const wire = scheduleRow({ id: 'e', title: 't', timezone: null });
    expect(wire.timezone).toBe('Asia/Shanghai');
  });
});
