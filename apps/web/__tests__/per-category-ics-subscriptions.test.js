// __tests__/per-category-ics-subscriptions.test.js
// Coverage for the 2026-05-14 per-category iCalendar subscription feature
// (design doc 21_PER_CATEGORY_ICS_SUBSCRIPTIONS_DESIGN.md).
//
// Two flavours of test in one file:
//   1. Functional unit tests of the route's pure helpers
//      (VARIANTS / parseVariant / filterByCategory / buildIcsDocument).
//   2. Structural source-level guards that lock the SettingsPanel UI
//      contract (4 CALENDAR_FEEDS rows, copy button, color chips).

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

import {
  VARIANTS,
  parseVariant,
  filterByCategory,
  buildIcsDocument,
} from '../app/api/calendar.ics/route.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

// ── 1. VARIANTS table contract ──────────────────────────────────────────────

describe('VARIANTS — locked configuration for the four feeds', () => {
  it('has exactly four entries: all / work / family / event', () => {
    expect(Object.keys(VARIANTS).sort()).toEqual(['all', 'event', 'family', 'work']);
  });

  it('each variant has a unique KV cache key', () => {
    const keys = Object.values(VARIANTS).map((v) => v.kv);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('combined variant keeps the legacy KV key for backward compatibility', () => {
    expect(VARIANTS.all.kv).toBe('humaner:ics:cache');
  });

  it('each variant ships a calendar name, COLOR hint, X-APPLE color, and filename', () => {
    for (const v of Object.values(VARIANTS)) {
      expect(v.name).toMatch(/^OSBORN/);
      expect(v.color).toMatch(/^[a-z]+$/);
      expect(v.apple).toMatch(/^#[0-9A-F]{6}$/);
      expect(v.file).toMatch(/\.ics$/);
    }
  });

  it('the three filtered variants are coloured per Osborn 2026-05-14 spec', () => {
    expect(VARIANTS.work.color).toBe('orange');
    expect(VARIANTS.family.color).toBe('green');
    expect(VARIANTS.event.color).toBe('yellow');
  });
});

// ── 2. parseVariant ─────────────────────────────────────────────────────────

describe('parseVariant — query param resolution', () => {
  const sp = (s) => new URL(`http://x/?${s}`).searchParams;

  it('absent category → all', () => {
    const r = parseVariant(sp(''));
    expect(r).toEqual({ ok: true, key: 'all', config: VARIANTS.all });
  });

  it('explicit category=all → all', () => {
    expect(parseVariant(sp('category=all')).key).toBe('all');
  });

  it.each([
    ['work', 'work'],
    ['WORK', 'work'],
    ['Work', 'work'],
    ['family', 'family'],
    ['Family', 'family'],
    ['event', 'event'],
    ['Event', 'event'],
    [' work ', 'work'], // trims whitespace
  ])('case + whitespace tolerant: %s → %s', (input, expected) => {
    const r = parseVariant(sp(`category=${encodeURIComponent(input)}`));
    expect(r.ok).toBe(true);
    expect(r.key).toBe(expected);
  });

  it('unknown category → 400-ish ok:false with the valid list', () => {
    const r = parseVariant(sp('category=bogus'));
    expect(r.ok).toBe(false);
    expect(r.error).toBe('invalid_category');
    expect(r.valid.sort()).toEqual(['event', 'family', 'work']);
  });
});

// ── 3. filterByCategory ─────────────────────────────────────────────────────

describe('filterByCategory — case-insensitive, unknown-category aware', () => {
  const events = [
    { id: '1', title: 'a', category: 'Work' },
    { id: '2', title: 'b', category: 'work' },     // lowercase from manual entry
    { id: '3', title: 'c', category: 'Event' },
    { id: '4', title: 'd', category: 'Family' },
    { id: '5', title: 'e', category: '' },          // uncategorised
    { id: '6', title: 'f', category: 'Personal' },  // unknown bucket
    { id: '7', title: 'g' },                         // null category
  ];

  it('all → identity (no exclusion of uncategorised events)', () => {
    expect(filterByCategory(events, 'all')).toEqual(events);
  });

  it('work → both Work and work, nothing else', () => {
    expect(filterByCategory(events, 'work').map((e) => e.id)).toEqual(['1', '2']);
  });

  it('family → only Family', () => {
    expect(filterByCategory(events, 'family').map((e) => e.id)).toEqual(['4']);
  });

  it('event → only Event', () => {
    expect(filterByCategory(events, 'event').map((e) => e.id)).toEqual(['3']);
  });

  it('uncategorised + unknown buckets are EXCLUDED from filtered variants', () => {
    for (const key of ['work', 'family', 'event']) {
      const ids = filterByCategory(events, key).map((e) => e.id);
      expect(ids).not.toContain('5');
      expect(ids).not.toContain('6');
      expect(ids).not.toContain('7');
    }
  });
});

// ── 4. buildIcsDocument ─────────────────────────────────────────────────────

describe('buildIcsDocument — variant-aware calendar headers', () => {
  const sampleEvent = {
    id: 'abc',
    title: 'Morning standup',
    date: '2026-05-14',
    timeStart: '09:00',
    timeEnd: '09:30',
    category: 'Work',
    notes: '',
    done: false,
  };

  it('emits X-WR-CALNAME, COLOR, and X-APPLE-CALENDAR-COLOR for each variant', () => {
    for (const v of Object.values(VARIANTS)) {
      const ics = buildIcsDocument([sampleEvent], v);
      expect(ics).toContain(`X-WR-CALNAME:${v.name}`);
      expect(ics).toContain(`COLOR:${v.color}`);
      expect(ics).toContain(`X-APPLE-CALENDAR-COLOR:${v.apple}`);
    }
  });

  it('combined variant still names itself "OSBORN 日程" (backward compat)', () => {
    const ics = buildIcsDocument([sampleEvent], VARIANTS.all);
    expect(ics).toContain('X-WR-CALNAME:OSBORN 日程');
  });

  it('begins with BEGIN:VCALENDAR and ends with END:VCALENDAR', () => {
    const ics = buildIcsDocument([sampleEvent], VARIANTS.work);
    expect(ics.split(/\r\n/)[0]).toBe('BEGIN:VCALENDAR');
    expect(ics.split(/\r\n/).slice(-1)[0]).toBe('END:VCALENDAR');
  });

  it('renders zero-event documents cleanly (no stray empty VEVENT)', () => {
    const ics = buildIcsDocument([], VARIANTS.family);
    expect(ics).not.toContain('BEGIN:VEVENT');
    expect(ics).toContain('X-WR-CALNAME:OSBORN · Family');
  });

  it('emits one VEVENT per event', () => {
    const docs = buildIcsDocument(
      [sampleEvent, { ...sampleEvent, id: 'def', title: 'Other' }],
      VARIANTS.work,
    );
    const veventCount = (docs.match(/BEGIN:VEVENT/g) || []).length;
    expect(veventCount).toBe(2);
  });
});

// ── 5. SettingsPanel structural guards ──────────────────────────────────────

describe('SettingsPanel — UI contract for the 4-link list', () => {
  const TIDE = read('components/TideCalendar.jsx');

  it('declares CALENDAR_FEEDS with exactly four entries', () => {
    expect(TIDE).toMatch(/const CALENDAR_FEEDS\s*=\s*\[/);
    // Count `key:` fields inside the array literal.
    const block = TIDE.match(/const CALENDAR_FEEDS[\s\S]*?\];/)?.[0] || '';
    const keyMatches = block.match(/key:\s*['"][a-z]+['"]/g) || [];
    expect(keyMatches.length).toBe(4);
  });

  it('lists the four expected keys (all / work / family / event)', () => {
    const block = TIDE.match(/const CALENDAR_FEEDS[\s\S]*?\];/)?.[0] || '';
    for (const key of ['all', 'work', 'family', 'event']) {
      expect(block).toContain(`key: "${key}"`);
    }
  });

  it('fetches subscription URLs from the session-gated feed endpoint (2026-07-14 credential split)', () => {
    expect(TIDE).toMatch(/\/api\/calendar-feed-urls/);
    const ROUTE = readFileSync(
      resolve(__dirname, "../app/api/calendar-feed-urls/route.js"),
      "utf8",
    );
    expect(ROUTE).toMatch(/category=\$\{key\}/);
    expect(ROUTE).toMatch(/key === ["']all["']/);
    expect(ROUTE).toMatch(/CALENDAR_FEED_TOKEN/);
  });

  it('renders a copy button that uses navigator.clipboard.writeText', () => {
    expect(TIDE).toMatch(/navigator\.clipboard\.writeText\(/);
    expect(TIDE).toMatch(/setCopiedKey/);
  });

  it('disables the copy button until the feed URLs are loaded', () => {
    expect(TIDE).toMatch(/disabled=\{!feedUrls\}/);
  });

  it('shows a 2-second "已复制" feedback after copy', () => {
    expect(TIDE).toMatch(/已复制/);
    expect(TIDE).toMatch(/setTimeout\([\s\S]*?2000\)/);
  });

  it('each feed row gets a color chip from feed.chip', () => {
    expect(TIDE).toMatch(/background:\s*feed\.chip/);
  });
});
