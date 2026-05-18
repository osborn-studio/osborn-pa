// __tests__/dedup.test.js
// Coverage for app/api/lib/knowledge/dedup.js (design doc 33, 2026-05-17).

import { describe, expect, it } from 'vitest';
import {
  normalizeUrl,
  normalizeTitle,
  normalizeAuthor,
  contentHash,
  classifyPair,
  findBestMatch,
} from '../app/api/lib/knowledge/dedup.js';

// ── normalizeUrl ────────────────────────────────────────────────────────────
describe('normalizeUrl — strips tracking params', () => {
  it('drops Twitter share params (s, t) — the actual 2026-05-17 bug case', () => {
    expect(normalizeUrl('https://x.com/trq212/status/2044548257058328723?s=52'))
      .toBe('https://x.com/trq212/status/2044548257058328723');
    expect(normalizeUrl('https://x.com/foo/status/1?s=52&t=abc'))
      .toBe('https://x.com/foo/status/1');
  });

  it('drops UTM params across providers', () => {
    expect(normalizeUrl('https://example.com/x?utm_source=newsletter&utm_campaign=q2&utm_medium=email'))
      .toBe('https://example.com/x');
  });

  it('drops fbclid / gclid (Meta / Google click ids)', () => {
    expect(normalizeUrl('https://example.com/x?fbclid=AbC123')).toBe('https://example.com/x');
    expect(normalizeUrl('https://example.com/x?gclid=AbC123')).toBe('https://example.com/x');
  });

  it('preserves semantically meaningful query params', () => {
    expect(normalizeUrl('https://example.com/search?q=hello'))
      .toBe('https://example.com/search?q=hello');
    expect(normalizeUrl('https://example.com/article?id=42&page=2'))
      .toBe('https://example.com/article?id=42&page=2');
  });

  it('strips URL fragment (never sent to server)', () => {
    expect(normalizeUrl('https://example.com/a#section-2'))
      .toBe('https://example.com/a');
  });

  it('lowercases hostname but preserves path case', () => {
    expect(normalizeUrl('https://Example.COM/MyPath'))
      .toBe('https://example.com/MyPath');
  });

  it('drops single trailing slash from path (but not root)', () => {
    expect(normalizeUrl('https://example.com/article/'))
      .toBe('https://example.com/article');
    expect(normalizeUrl('https://example.com/'))
      .toBe('https://example.com/'); // root stays
  });

  it('returns input verbatim when not parseable', () => {
    expect(normalizeUrl('not a url')).toBe('not a url');
    expect(normalizeUrl('')).toBe('');
  });

  it('passes null/undefined through (no crash)', () => {
    expect(normalizeUrl(null)).toBeNull();
    expect(normalizeUrl(undefined)).toBeUndefined();
  });
});

// ── normalizeTitle ──────────────────────────────────────────────────────────
describe('normalizeTitle', () => {
  it('lowercases + collapses whitespace + trims', () => {
    expect(normalizeTitle('  Hello   World  ')).toBe('hello world');
    expect(normalizeTitle('Foo\tBar\nBaz')).toBe('foo bar baz');
  });

  it('empty/null/non-string → empty string (safe to ===)', () => {
    expect(normalizeTitle('')).toBe('');
    expect(normalizeTitle(null)).toBe('');
    expect(normalizeTitle(undefined)).toBe('');
    expect(normalizeTitle(42)).toBe('');
  });
});

// ── normalizeAuthor ─────────────────────────────────────────────────────────
describe('normalizeAuthor — strips @ + lowercases', () => {
  it('strips leading @ (Twitter handles)', () => {
    expect(normalizeAuthor('@trq212')).toBe('trq212');
    expect(normalizeAuthor('@@@trq212')).toBe('trq212');
  });

  it('lowercases', () => {
    expect(normalizeAuthor('TRQ212')).toBe('trq212');
  });
});

// ── contentHash ─────────────────────────────────────────────────────────────
describe('contentHash — stable, whitespace-tolerant', () => {
  it('produces a 16-char hex string', () => {
    expect(contentHash('hello world')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('collapses whitespace before hashing (formatting drift tolerant)', () => {
    expect(contentHash('hello world')).toBe(contentHash('hello   world'));
    expect(contentHash('hello world')).toBe(contentHash('  hello\nworld  '));
  });

  it('distinct contents produce distinct hashes', () => {
    expect(contentHash('hello world')).not.toBe(contentHash('goodbye world'));
  });

  it('null/empty/non-string → null', () => {
    expect(contentHash(null)).toBeNull();
    expect(contentHash('')).toBeNull();
    expect(contentHash(42)).toBeNull();
  });
});

// ── classifyPair — the actual decision engine ───────────────────────────────
describe('classifyPair — verdict rules per design doc 33', () => {
  it('DIFFERENT title → "distinct" even if URL + author + content all match', () => {
    const a = { title: 'Article A', url: 'https://x.com/a', author: 'foo', content: 'body' };
    const b = { title: 'Article B', url: 'https://x.com/a', author: 'foo', content: 'body' };
    const v = classifyPair(a, b);
    expect(v.verdict).toBe('distinct');
    expect(v.reason).toMatch(/Different titles/);
  });

  it('SAME title + same normalized URL + same author → "duplicate"', () => {
    const a = { title: 'X tweet', url: 'https://x.com/foo/status/1', author: '@foo', content: 'body' };
    const b = { title: 'X tweet', url: 'https://x.com/foo/status/1?s=52', author: '@foo', content: 'body' };
    const v = classifyPair(a, b);
    expect(v.verdict).toBe('duplicate');
    expect(v.signals.sameTitle).toBe(true);
    expect(v.signals.sameNormalizedUrl).toBe(true);
    expect(v.signals.sameAuthor).toBe(true);
  });

  // The EXACT real-world case from the 2026-05-17 audit (X/@trq212).
  // The two rows share normalized URL but their bodies differ (each body
  // embeds its own URL string), and no `author` column was populated in
  // saved_urls. So per the spec ("need author AND/OR content match in
  // addition to title"), this is correctly AMBIGUOUS — caller asks user.
  // This is the safe default: a system that auto-resolves on title+URL
  // alone could clobber edits the user intentionally made.
  it('the X/@trq212 2026-04-16 case → AMBIGUOUS (ask user)', () => {
    const a = {
      title: 'X/@trq212 (2044548257058328723)',
      url: 'https://x.com/trq212/status/2044548257058328723',
      content: '推文链接: https://x.com/trq212/status/2044548257058328723 作者: @trq212',
    };
    const b = {
      title: 'X/@trq212 (2044548257058328723)',
      url: 'https://x.com/trq212/status/2044548257058328723?s=52',
      content: '推文链接: https://x.com/trq212/status/2044548257058328723?s=52 作者: @trq212',
    };
    const v = classifyPair(a, b);
    expect(v.verdict).toBe('ambiguous');
    expect(v.signals.sameTitle).toBe(true);
    expect(v.signals.sameNormalizedUrl).toBe(true);
    expect(v.signals.sameAuthor).toBe(false);  // no author column populated
    expect(v.signals.sameContentHash).toBe(false);  // URL embedded in body
  });

  it('SAME title + ONLY same URL (no author, content differs) → "ambiguous"', () => {
    const a = { title: 'Same Title', url: 'https://example.com/x' };
    const b = { title: 'Same Title', url: 'https://example.com/x', content: 'totally different body' };
    const v = classifyPair(a, b);
    expect(v.verdict).toBe('ambiguous');
  });

  it('SAME title + no other signals match → "distinct" (title alone is not enough)', () => {
    const a = { title: 'Same Title', url: 'https://a.com/x', author: 'alice', content: 'foo' };
    const b = { title: 'Same Title', url: 'https://b.com/y', author: 'bob', content: 'bar' };
    const v = classifyPair(a, b);
    expect(v.verdict).toBe('distinct');
    expect(v.reason).toMatch(/no corroborating/);
  });

  it('SAME title + same content hash + same author (no URL) → "duplicate"', () => {
    const a = { title: 'Note', author: 'alice', content: 'hello' };
    const b = { title: 'Note', author: 'alice', content: 'hello' };
    const v = classifyPair(a, b);
    expect(v.verdict).toBe('duplicate');
    expect(v.signals.sameContentHash).toBe(true);
    expect(v.signals.sameAuthor).toBe(true);
  });

  it('signals object always reports all 4 booleans (helps callers explain to user)', () => {
    const v = classifyPair({ title: 'A' }, { title: 'B' });
    expect(Object.keys(v.signals).sort()).toEqual(
      ['sameAuthor', 'sameContentHash', 'sameNormalizedUrl', 'sameTitle'].sort(),
    );
  });

  it('uses source_name as fallback for author', () => {
    const a = { title: 'X', url: 'https://e.com/x', source_name: 'CoolBlog', content: 'b' };
    const b = { title: 'X', url: 'https://e.com/x', source_name: 'CoolBlog', content: 'b' };
    const v = classifyPair(a, b);
    expect(v.verdict).toBe('duplicate');
    expect(v.signals.sameAuthor).toBe(true);
  });
});

// ── findBestMatch ───────────────────────────────────────────────────────────
describe('findBestMatch — picks the strongest existing match', () => {
  it('returns the first definite duplicate (callers pre-sort)', () => {
    const incoming = { title: 'T', url: 'https://e.com/x', author: 'a', content: 'b' };
    const list = [
      { id: 'distinct1', title: 'Other', url: 'https://e.com/y', author: 'a', content: 'b' },
      { id: 'dup1',      title: 'T',     url: 'https://e.com/x', author: 'a', content: 'b' },
      { id: 'dup2',      title: 'T',     url: 'https://e.com/x', author: 'a', content: 'b' },
    ];
    const r = findBestMatch(incoming, list);
    expect(r.existing.id).toBe('dup1');
    expect(r.verdict.verdict).toBe('duplicate');
  });

  it('returns ambiguous match when no duplicate exists', () => {
    const incoming = { title: 'T', url: 'https://e.com/x' };
    const list = [
      { id: 'amb', title: 'T', url: 'https://e.com/x', content: 'different body' },
    ];
    const r = findBestMatch(incoming, list);
    expect(r.existing.id).toBe('amb');
    expect(r.verdict.verdict).toBe('ambiguous');
  });

  it('returns null when nothing matches', () => {
    const r = findBestMatch({ title: 'Unique' }, [{ id: 'other', title: 'Other' }]);
    expect(r).toBeNull();
  });

  it('returns null for empty existing list', () => {
    expect(findBestMatch({ title: 'X' }, [])).toBeNull();
  });
});
