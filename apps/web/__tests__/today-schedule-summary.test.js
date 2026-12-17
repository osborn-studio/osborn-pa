import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { deriveScheduleSummaryState, formatScheduleSummary } from '../components/today/schedule-summary.js';
import { buildCloudSafeDecision } from '../lib/life-horizon-adapter.js';
import { buildCloudSafeDecisionV2 } from '../lib/life-horizon-v2-adapter.js';
import zh from '../messages/zh-CN.json';
import en from '../messages/en.json';

const context = { date: '2026-03-08', timezone: 'America/Los_Angeles', now: '2026-03-08T16:00:00Z' };
const focusBlock = { kind: 'focus', start: '2026-03-08T01:30:00-08:00', end: '2026-03-08T03:30:00-07:00' };
const recorded = { focusMinutesKind: 'observed', focusMinutes: 60, conflicts: 2 };
const derive = scheduleSummary => deriveScheduleSummaryState({ scheduleSummary });
const tZh = createTranslator({ locale: 'zh-CN', messages: zh, namespace: 'today' });
const tEn = createTranslator({ locale: 'en', messages: en, namespace: 'today' });

describe('schedule summaries from the cloud adapters', () => {
  it.each([
    ['v1 without a source', buildCloudSafeDecision(context), { state: 'unavailable' }],
    ['v2 without a source', buildCloudSafeDecisionV2(context), { state: 'unavailable' }],
    ['v2 with an empty schedule', buildCloudSafeDecisionV2({ ...context, schedule: { blocks: [] } }),
      { state: 'empty' }],
    ['v2 with one hour across a time change', buildCloudSafeDecisionV2({ ...context, schedule: { blocks: [focusBlock] } }),
      { state: 'events', count: 1, focusMinutes: 60 }],
    ['v2 with only invalid times', buildCloudSafeDecisionV2({
      ...context, schedule: { blocks: [{ kind: 'focus', start: '09:00', end: '10:00' }] },
    }), { state: 'partial_empty' }],
  ])('%s', (_, decision, expected) => {
    const derived = deriveScheduleSummaryState(decision);
    expect(derived).toStrictEqual(expected);
    if (expected.state === 'empty') expect(formatScheduleSummary(derived, tZh)).toBe('今日没有已记录的日程。');
  });
});

describe('deriveScheduleSummaryState', () => {
  it('requires a plain summary object', () => {
    expect(deriveScheduleSummaryState()).toStrictEqual({ state: 'none' });
    expect(deriveScheduleSummaryState(null)).toStrictEqual({ state: 'none' });
    for (const summary of [undefined, null, 'x', 1, [], new Date()]) {
      expect(derive(summary)).toStrictEqual({ state: 'none' });
    }
  });

  it.each([
    [{ status: 'ready', eventCount: 0 }, { state: 'empty' }],
    [{ status: 'ready', eventCount: 3 }, { state: 'events', count: 3 }],
    [{ status: 'partial', eventCount: 2 }, { state: 'partial', count: 2 }],
    [{ status: 'partial', eventCount: 0 }, { state: 'partial_empty' }],
    [{ status: 'partial', eventCount: null }, { state: 'partial_empty' }],
    [{ status: 'partial', blocks: [{}] }, { state: 'partial_empty' }],
    [{ blocks: [{}, {}], ...recorded }, { state: 'observed', count: 2 }],
    [{ eventCount: 3, blocks: [], ...recorded }, { state: 'observed', count: 3 }],
    [{ status: undefined, eventCount: 10000 }, { state: 'observed', count: 10000 }],
  ])('interprets %j', (summary, expected) => {
    expect(derive(summary)).toStrictEqual(expected);
  });

  it.each([
    {}, { blocks: [] }, { blocks: 'x' }, { eventCount: 0, blocks: [{}] },
    { status: 'unavailable', eventCount: 3 }, { status: null, eventCount: 3 },
    { status: 'unknown', eventCount: 3 }, { status: 1, eventCount: 3 },
    { status: 'ready', blocks: [{}] }, { status: 'ready', eventCount: null },
  ])('suppresses all numbers for %j', summary => {
    const derived = derive({ ...summary, ...recorded });
    expect(derived).toStrictEqual({ state: 'unavailable' });
    expect(formatScheduleSummary(derived, tZh)).not.toMatch(/\d/);
    expect(formatScheduleSummary(derived, tEn)).not.toMatch(/\d/);
  });

  it.each([-1, 1.5, NaN, Infinity, '3', 10001])('rejects count %s even with blocks', eventCount => {
    for (const status of ['ready', 'partial', undefined]) {
      const derived = derive({ status, eventCount, blocks: [{}], ...recorded });
      expect(derived).toStrictEqual({ state: 'unavailable' });
      expect(formatScheduleSummary(derived, tZh)).not.toMatch(/\d/);
      expect(formatScheduleSummary(derived, tEn)).not.toMatch(/\d/);
    }
  });

  it.each([
    ['ready', 0, { state: 'empty' }],
    ['ready', 10000, { state: 'events', count: 10000 }],
    ['partial', 1, { state: 'partial', count: 1 }],
    ['partial', 0, { state: 'partial_empty' }],
  ])('includes measured extras for %s with count %i', (status, eventCount, expected) => {
    expect(derive({ status, eventCount, ...recorded, focusMinutes: 59.6 }))
      .toStrictEqual({ ...expected, focusMinutes: 60, conflicts: 2 });
  });

  it('checks observed minutes after rounding and validates conflicts independently', () => {
    const base = { status: 'ready', eventCount: 1, focusMinutesKind: 'observed' };
    const events = { state: 'events', count: 1 };
    for (const focusMinutes of [-1, 0, 0.49, 1440.5, NaN, Infinity, '60']) {
      expect(derive({ ...base, focusMinutes, conflicts: 1 })).toStrictEqual({ ...events, conflicts: 1 });
    }
    for (const conflicts of [-1, 0, 1.5, NaN, Infinity, '2', 10001]) {
      expect(derive({ ...base, conflicts, focusMinutes: 0.5 })).toStrictEqual({ ...events, focusMinutes: 1 });
    }
    for (const focusMinutesKind of [undefined, 'unknown', 'available']) {
      expect(derive({ ...base, focusMinutesKind, focusMinutes: 60 })).toStrictEqual(events);
    }
    expect(derive({ ...base, focusMinutes: 1440.4, conflicts: 10000 }))
      .toStrictEqual({ ...events, focusMinutes: 1440, conflicts: 10000 });
  });
});

describe('formatScheduleSummary', () => {
  it.each([
    [{ state: 'none' }, 'scheduleNone', '暂无可用日程信息。', 'No schedule information yet.'],
    [{ state: 'unavailable' }, 'scheduleUnavailable', '暂未取得可用的日程数据，可打开 Workspace 查看。',
      'No usable schedule data yet. Open Workspace to check.'],
    [{ state: 'empty' }, 'scheduleEmpty', '今日没有已记录的日程。', 'No events on record for today.'],
    [{ state: 'events', count: 3 }, 'scheduleEvents', '今日 3 个事件', 'Events today: 3'],
    [{ state: 'partial', count: 2 }, 'schedulePartial', '已读取 2 个事件，部分日程不可用。',
      'Events read: 2. Some schedule data is unavailable.'],
    [{ state: 'partial_empty' }, 'schedulePartialEmpty', '日程数据不完整，不能确认今天是否空闲。',
      "Schedule data is incomplete, so we can't confirm whether today is free."],
    [{ state: 'observed', count: 2 }, 'scheduleObserved', '已读取 2 个事件。', 'Events read: 2.'],
  ])('uses %s in both catalogs', (derived, key, chinese, english) => {
    const t = vi.fn(k => k);
    expect(formatScheduleSummary(derived, t)).toBe(key);
    expect(t.mock.calls).toEqual([derived.count ? [key, { count: derived.count }] : [key]]);
    expect(formatScheduleSummary(derived, tZh)).toBe(chinese);
    expect(formatScheduleSummary(derived, tEn)).toBe(english);
  });

  it('translates the total, recorded focus and conflicts in order', () => {
    const derived = derive({ status: 'ready', eventCount: 1, ...recorded });
    const t = vi.fn(key => key);
    expect(formatScheduleSummary(derived, t)).toBe('scheduleEvents · scheduleFocusRecorded · scheduleConflicts');
    expect(t.mock.calls).toEqual([
      ['scheduleEvents', { count: 1 }],
      ['scheduleFocusRecorded', { minutes: 60 }],
      ['scheduleConflicts', { count: 2 }],
    ]);
    expect(formatScheduleSummary(derived, tZh)).toBe('今日 1 个事件 · 已记录专注 60 分钟 · 2 处冲突');
    expect(formatScheduleSummary(derived, tEn)).toBe('Events today: 1 · Focus time on record: 60 min · Conflicts: 2');
  });

  it('omits extras for missing, unavailable and legacy data', () => {
    for (const derived of [{ state: 'none' }, { state: 'unavailable' }, { state: 'observed', count: 2 }]) {
      const t = vi.fn(key => key);
      formatScheduleSummary({ ...derived, focusMinutes: 60, conflicts: 2 }, t);
      expect(t).toHaveBeenCalledTimes(1);
    }
  });

  it('has non-empty translations and never describes recorded time as available', () => {
    for (const catalog of [zh.today, en.today]) {
      for (const key of [
        'scheduleNone', 'scheduleUnavailable', 'scheduleEmpty', 'scheduleEvents', 'schedulePartial',
        'schedulePartialEmpty', 'scheduleObserved', 'scheduleFocusRecorded', 'scheduleConflicts',
      ]) {
        expect(catalog[key]?.trim(), key).toBeTruthy();
      }
    }
    for (const t of [tZh, tEn]) {
      for (const state of ['empty', 'events', 'partial', 'partial_empty']) {
        const line = formatScheduleSummary({ state, count: 1, focusMinutes: 60, conflicts: 2 }, t);
        expect(line).not.toMatch(/可用专注|available focus/i);
      }
    }
  });
});
