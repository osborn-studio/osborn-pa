// __tests__/knowledge-pagination-first-last.test.js
// Coverage for the 2026-05-16 First/Last page buttons on the Knowledge
// pagination control (design doc 25_KNOWLEDGE_PAGINATION_FIRST_LAST_DESIGN.md).
//
// Source-level structural assertions — same idiom as the other 2026-05-*
// knowledge / pagination / dropdown guards. We don't render React in
// vitest; we lock the contract by reading the JSX source and asserting
// the expected shapes.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
// 2026-07-04 PR9: the knowledge page was split into components. The icon
// set now lives in components/knowledge/icons.jsx and the pager markup in
// components/knowledge/Pager.jsx — same structural contract, new files.
// SRC concatenates both so every assertion below keeps guarding the same
// shapes it did when everything lived in app/knowledge/page.js.
const ICONS_SRC = readFileSync(
  resolve(__dirname, '..', 'components/knowledge/icons.jsx'),
  'utf-8',
);
const PAGER_SRC = readFileSync(
  resolve(__dirname, '..', 'components/knowledge/Pager.jsx'),
  'utf-8',
);
const SRC = ICONS_SRC + '\n' + PAGER_SRC;

describe('Icons — I.First / I.Last (chevrons-left / chevrons-right)', () => {
  it('defines I.First as a JSX function', () => {
    expect(SRC).toMatch(/First:\s*\(\)\s*=>\s*<svg/);
  });

  it('defines I.Last as a JSX function', () => {
    expect(SRC).toMatch(/Last:\s*\(\)\s*=>\s*<svg/);
  });

  it('I.First renders TWO <polyline> elements (chevrons-left convention)', () => {
    // Find the I.First definition and count polylines in its line.
    const m = SRC.match(/First:\s*\(\)\s*=>\s*<svg[^<]*?(?:<[^>]+>[^<]*)*?<\/svg>/);
    expect(m).not.toBeNull();
    const block = m[0];
    const polylines = (block.match(/<polyline\b/g) || []).length;
    expect(polylines).toBe(2);
  });

  it('I.Last renders TWO <polyline> elements (chevrons-right convention)', () => {
    const m = SRC.match(/Last:\s*\(\)\s*=>\s*<svg[^<]*?(?:<[^>]+>[^<]*)*?<\/svg>/);
    expect(m).not.toBeNull();
    const block = m[0];
    const polylines = (block.match(/<polyline\b/g) || []).length;
    expect(polylines).toBe(2);
  });

  it('icons use the same stroke + size as existing I.Left / I.Right (visual continuity)', () => {
    const firstMatch = SRC.match(/First:\s*\(\)\s*=>\s*<svg[^>]+>/);
    const lastMatch = SRC.match(/Last:\s*\(\)\s*=>\s*<svg[^>]+>/);
    expect(firstMatch?.[0]).toMatch(/width="16"[\s\S]*height="16"[\s\S]*strokeWidth="2"/);
    expect(lastMatch?.[0]).toMatch(/width="16"[\s\S]*height="16"[\s\S]*strokeWidth="2"/);
  });
});

describe('Pager markup — 4 buttons with correct order + handlers', () => {
  // The pager <div> wraps everything between `<div style={S.pager}>` and
  // its closing `</div>`. Non-greedy regex would trip on inner `</div>`s
  // but our pager has none — buttons + a span only. So this anchor works.
  const pagerBlock = SRC.match(/<div style=\{S\.pager\}>[\s\S]*?<\/div>/)?.[0] || '';

  it('renders all four buttons in left-to-right order', () => {
    const firstIdx = pagerBlock.indexOf('<I.First');
    const leftIdx  = pagerBlock.indexOf('<I.Left');
    const rightIdx = pagerBlock.indexOf('<I.Right');
    const lastIdx  = pagerBlock.indexOf('<I.Last');

    for (const idx of [firstIdx, leftIdx, rightIdx, lastIdx]) {
      expect(idx).toBeGreaterThan(-1);
    }
    expect(firstIdx).toBeLessThan(leftIdx);
    expect(leftIdx).toBeLessThan(rightIdx);
    expect(rightIdx).toBeLessThan(lastIdx);
  });

  it('First button: setPage(1) handler + disabled when page <= 1 + ends in <I.First', () => {
    // Each button is rendered on ONE line in the source. Extract that line.
    const lines = pagerBlock.split('\n');
    const firstLine = lines.find((l) => l.includes('<I.First'));
    expect(firstLine, 'no line contains <I.First').toBeTruthy();
    expect(firstLine).toMatch(/setPage\(1\)/);
    expect(firstLine).toMatch(/disabled=\{page <= 1\}/);
  });

  it('Last button: setPage(pages) handler + disabled when page >= pages + ends in <I.Last', () => {
    const lines = pagerBlock.split('\n');
    const lastLine = lines.find((l) => l.includes('<I.Last'));
    expect(lastLine, 'no line contains <I.Last').toBeTruthy();
    expect(lastLine).toMatch(/setPage\(pages\)/);
    expect(lastLine).toMatch(/disabled=\{page >= pages\}/);
  });

  it('Prev button (existing) still uses Math.max(1, p-1) for safety', () => {
    expect(pagerBlock).toMatch(/setPage\(p => Math\.max\(1, p-1\)\)/);
  });

  it('Next button (existing) still uses Math.min(pages, p+1) for safety', () => {
    expect(pagerBlock).toMatch(/setPage\(p => Math\.min\(pages, p\+1\)\)/);
  });

  it('every pager button has an aria-label for screen readers', () => {
    expect(pagerBlock).toMatch(/aria-label="首页"/);
    expect(pagerBlock).toMatch(/aria-label="上一页"/);
    expect(pagerBlock).toMatch(/aria-label="下一页"/);
    expect(pagerBlock).toMatch(/aria-label="末页"/);
  });

  it('every pager button has a hover title for desktop tooltip', () => {
    expect(pagerBlock).toMatch(/title="首页"/);
    expect(pagerBlock).toMatch(/title="上一页"/);
    expect(pagerBlock).toMatch(/title="下一页"/);
    expect(pagerBlock).toMatch(/title="末页"/);
  });

  it('keeps the page indicator span (no regression on the "3/12" display)', () => {
    expect(pagerBlock).toMatch(/<span style=\{S\.pgInfo\}>\{page\}\/\{pages\}<\/span>/);
  });

  it('First + Prev share the same disabled rule (both gated on page <= 1)', () => {
    // Cheap structural assertion: count `disabled={page <= 1}` occurrences in
    // the pager block — must be at least 2 (First + Prev).
    const matches = pagerBlock.match(/disabled=\{page <= 1\}/g) || [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  it('Next + Last share the same disabled rule (both gated on page >= pages)', () => {
    const matches = pagerBlock.match(/disabled=\{page >= pages\}/g) || [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Backward compatibility — existing pager behaviour unchanged', () => {
  it('I.Left and I.Right still defined (no breakage of existing buttons)', () => {
    expect(SRC).toMatch(/Left:\s*\(\)\s*=>\s*<svg/);
    expect(SRC).toMatch(/Right:\s*\(\)\s*=>\s*<svg/);
  });

  it('pager opacity-on-disabled pattern preserved (.3 dim)', () => {
    const pagerBlock = SRC.match(/<div style=\{S\.pager\}>[\s\S]*?<\/div>/)?.[0] || '';
    expect(pagerBlock).toMatch(/opacity:\s*page <= 1 \? \.3 : 1/);
    expect(pagerBlock).toMatch(/opacity:\s*page >= pages \? \.3 : 1/);
  });

  it('uses the same S.pgBtn style — no new style object introduced', () => {
    const pagerBlock = SRC.match(/<div style=\{S\.pager\}>[\s\S]*?<\/div>/)?.[0] || '';
    // All four buttons spread S.pgBtn.
    const matches = pagerBlock.match(/\.\.\.S\.pgBtn/g) || [];
    expect(matches.length).toBe(4);
  });
});
