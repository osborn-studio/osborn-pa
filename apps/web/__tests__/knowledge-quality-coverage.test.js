import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { analyze } from '../app/api/lib/knowledge/article-quality/vendor/scripts/engine.mjs';
import { SCORING_IDENTITY, isCurrentValidScore } from '../app/api/lib/knowledge/article-quality/index.js';
import { COVERAGE_SCORING_IDENTITY, scoreAvailableArticleRevision } from '../app/api/lib/knowledge/article-quality/coverage.js';

const root = new URL('../app/api/lib/knowledge/article-quality/', import.meta.url);
const config = JSON.parse(readFileSync(new URL('vendor/assets/rating-config.json', root), 'utf8'));
const sha = value => createHash('sha256').update(value).digest('hex');
// Source fixtures adapted from the published MIT tests/analyze_article.test.mjs:
// longBody, additive eight-dimension seed, and profile-matching categories.
const longBody = (n, seed = '行业数据显示稳步增长。') => seed.repeat(Math.ceil(n / seed.length)).slice(0, n);
const sourceBody = longBody(6000, '营收增长30%，毛利率15%，来源：年度报告。一、市场分析\n- 要点一内容\n- 要点二内容\n- 要点三内容\n综上，建议关注。DCF ROI TAM Agent API。');
const revision = (overrides = {}) => ({ id: 'revision-1', body_text: sourceBody, language: 'zh-CN',
  domain: 'finance', format: 'markdown', extraction_state: 'complete',
  source_metadata: { original_title: '投资估值研报分析策略', content_kind: 'original', article_format: 'longform' }, ...overrides });
const vendorResult = rev => analyze(rev.source_metadata?.original_title ?? '', rev.body_text, rev.domain, config);
const numericKeys = ['score', 'level', 'max_score', 'fast_rejected', 'profile', 'details'];
const numericResult = result => Object.fromEntries(numericKeys.map(key => [key, result[key]]));
afterEach(() => vi.unstubAllGlobals());

describe('available article coverage with the exact published engine', () => {
  it.each(Object.keys(config.domain_profiles))('preserves every vendor dimension for %s', domain => {
    const keywords = Object.values(config.domain_profiles[domain].keywords).flatMap(tier => tier.list).join(' ');
    const rev = revision({ domain, body_text: `${sourceBody}\n${keywords}` });
    const result = scoreAvailableArticleRevision(rev);
    expect(numericResult(result)).toEqual(vendorResult(rev));
    expect(result).toMatchObject({ quality_basis: 'verified_original', language_coverage: 'validated', category_match: 'exact' });
    expect(Object.keys(result.details)).toHaveLength(8);
    expect(result.score).toBe(Object.values(result.details).reduce((sum, dimension) => sum + dimension.score, 0));
    expect(result.max_score).toBe(110);
  });

  it.each([
    ['clinical-trial-notes', 'fuzzy', 'biopharma'], ['ai-engineering', 'fuzzy', 'technology'],
    ['MEDICAL-AI', 'fuzzy', 'biopharma'], ['unknown-category', 'default', 'finance'],
    ['Finance', 'default', 'finance'], ['toString', 'default', 'finance'], [null, 'default', 'finance'],
  ])('discloses vendor category resolution for %s', (domain, category_match, profile) => {
    const rev = revision({ domain });
    const result = scoreAvailableArticleRevision(rev);
    expect(numericResult(result)).toEqual(vendorResult(rev));
    expect(result).toMatchObject({ profile, category_match, quality_basis: 'available_text', domain });
    if (category_match === 'default') expect(result.coverage_limitations).toContain('default_finance_profile');
  });

  it.each(['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN', 'en', 'zh-Hant', 'ar', 'unknown', null])('scores declared language %s without translating', language => {
    const rev = revision({ language, body_text: longBody(1000, 'Research on API performance: 25% growth.\n- Study data and engineering methods.\n') });
    const result = scoreAvailableArticleRevision(rev);
    expect(numericResult(result)).toEqual(vendorResult(rev));
    const validated = ['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN'].includes(language);
    expect(result.language_coverage).toBe(validated ? 'validated' : 'unvalidated');
    if (!validated) expect(result.coverage_limitations).toContain('unsupported_language_vocabulary');
  });

  it.each([
    { extraction_state: 'partial' }, { extraction_state: 'failed' },
    { source_metadata: { content_kind: 'unverified' } }, { source_metadata: {} }, { source_metadata: null },
    { source_metadata: { content_kind: 'original', article_format: 'short' } },
  ])('scores historical available text without attesting completeness: %j', override => {
    const rev = revision(override);
    const result = scoreAvailableArticleRevision(rev);
    expect(numericResult(result)).toEqual(vendorResult(rev));
    expect(result).toMatchObject({ scoring_state: 'complete', quality_basis: 'available_text' });
    expect(isCurrentValidScore(result, rev)).toBe(false);
  });

  it.each([undefined, null, {}, revision({ body_text: null }), revision({ body_text: '' }), revision({ body_text: ' \t\r\n' })])('leaves missing bodies awaiting retrieval', rev => {
    expect(scoreAvailableArticleRevision(rev)).toMatchObject({ scoring_state: 'waiting_body',
      reason_code: rev?.id ? 'missing_body' : 'missing_revision', quality_basis: 'none', score: null, level: null, details: {} });
  });

  it.each([1, 199, 200])('keeps vendor short-text boundary %i separate from missing body', length => {
    const rev = revision({ body_text: 'x'.repeat(length) });
    const result = scoreAvailableArticleRevision(rev);
    expect(numericResult(result)).toEqual(vendorResult(rev));
    expect(result.scoring_state).toBe('complete');
    expect(result.fast_rejected).toBe(length < 200);
    if (length < 200) expect(result).toMatchObject({ score: 0, level: 'C' });
  });

  it('binds exact source title and body bytes, ignoring UI title and supplied hashes', () => {
    const rev = revision({ title: '早报', body_hash: 'forged', title_hash: 'forged' });
    const before = structuredClone(rev);
    const result = scoreAvailableArticleRevision(rev);
    expect(result).toMatchObject({ body_hash: sha(rev.body_text), title_hash: sha(rev.source_metadata.original_title) });
    expect(result.fast_rejected).toBe(false);
    expect(scoreAvailableArticleRevision({ ...rev, title: 'changed' })).toEqual(result);
    const changed = scoreAvailableArticleRevision({ ...rev, body_text: `${rev.body_text}\r\n` });
    expect(changed.body_hash).not.toBe(result.body_hash);
    for (const title of ['  早报\r\n', 'e\u0301', 'é']) {
      const titled = { ...rev, source_metadata: { ...rev.source_metadata, original_title: title } };
      const scored = scoreAvailableArticleRevision(titled);
      expect(scored.title_hash).toBe(sha(title));
      expect(numericResult(scored)).toEqual(vendorResult(titled));
    }
    expect(rev).toEqual(before);
    expect(scoreAvailableArticleRevision(rev)).toEqual(result);
  });

  it.each([
    [{ format: 'html' }, 'unsupported_format'], [{ format: null }, 'unsupported_format'],
    ...['summary', 'translation', 'link_only', 'placeholder', 'mystery'].map(content_kind => [{ source_metadata: { content_kind } }, 'unsupported_content_kind']),
    [{ extraction_state: 'link_only' }, 'link_only_placeholder'],
    [{ source_metadata: { article_format: 'image_post' } }, 'unsupported_article_format'],
    [{ body_text: 123 }, 'invalid_body'], [{ body_text: '\ud800' }, 'invalid_unicode'],
    [{ body_text: 'abc\0def' }, 'invalid_unicode'],
    [{ body_text: '中'.repeat(Math.ceil(2 * 1024 * 1024 / 3)) }, 'body_too_large'],
    [{ source_metadata: { original_title: '\udfff' } }, 'invalid_unicode'],
    [{ source_metadata: { original_title: {} } }, 'invalid_original_title'],
    [{ domain: {} }, 'invalid_domain'], [{ language: [] }, 'invalid_language'],
    [{ id: {} }, 'invalid_revision_id'], [{ source_metadata: [] }, 'invalid_source_metadata'],
  ])('returns explicit nonnumeric outcomes for unsafe input: %j', (override, reason_code) => {
    const result = scoreAvailableArticleRevision(revision(override));
    expect(result).toMatchObject({ scoring_state: 'not_applicable', reason_code, quality_basis: 'none', score: null, level: null });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('accepts exactly 2 MiB and valid supplementary Unicode without normalization', () => {
    const rev = revision({ body_text: '😀'.repeat(2 * 1024 * 1024 / 4) });
    expect(scoreAvailableArticleRevision(rev)).toMatchObject({ scoring_state: 'complete', body_hash: sha(rev.body_text) });
  });

  it('rejects non-records and accessors without executing caller code or coercion', () => {
    const getter = vi.fn(() => { throw new Error('not data'); });
    const accessor = Object.defineProperty({}, 'body_text', { get: getter });
    for (const rev of [true, 1, 'body', [], new Date(), Symbol('x'), 1n, accessor, new Proxy({}, { getOwnPropertyDescriptor: getter })]) {
      expect(() => scoreAvailableArticleRevision(rev)).not.toThrow();
      expect(scoreAvailableArticleRevision(rev).score).toBeNull();
    }
    // A normal accessor descriptor is never evaluated (a proxy trap is caught).
    getter.mockClear();
    scoreAvailableArticleRevision(accessor);
    expect(getter).not.toHaveBeenCalled();
  });

  it('uses frozen original engine identities and no network during scoring', () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('network forbidden'); }));
    expect(COVERAGE_SCORING_IDENTITY).toEqual({ ...SCORING_IDENTITY,
      adapter_version: 'pa-article-quality-3', normalization_version: 'available-text-utf8-identity-1' });
    expect(Object.isFrozen(COVERAGE_SCORING_IDENTITY)).toBe(true);
    scoreAvailableArticleRevision(revision());
    expect(fetch).not.toHaveBeenCalled();
    expect(isCurrentValidScore(scoreAvailableArticleRevision(revision()), revision())).toBe(false);
  });

  it.each(['vendor/scripts/engine.mjs', 'vendor/assets/rating-config.json'])('fails closed on bundled byte drift: %s', path => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-coverage-drift-'));
    try {
      cpSync(root, dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
      writeFileSync(join(dir, path), `${readFileSync(join(dir, path), 'utf8')}\n`);
      const result = spawnSync(process.execPath, [join(dir, 'coverage.js')], { encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('ARTICLE_QUALITY_BUNDLE_HASH_MISMATCH');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
