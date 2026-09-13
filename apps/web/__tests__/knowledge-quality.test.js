import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { scoreArticleRevision, assessApplicability, SCORING_IDENTITY } from '../app/api/lib/knowledge/article-quality/index.js';
import { evaluateReadingCandidate, buildReadingQueue, personalValue } from '../app/api/lib/knowledge/reading-policy.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const root = new URL('../app/api/lib/knowledge/article-quality/', import.meta.url);
const numbers = n => Array.from({ length: n }, (_, i) => `${i + 1}%`).join('，');
const headings = '一、甲甲甲\n二、乙乙乙\n三、丙丙丙\n';
const lists = '- 甲甲甲\n- 乙乙乙\n- 丙丙丙\n';
const body = (length, extra = '') => extra.padEnd(length, '文');
const fullBody = body(5000, `${numbers(10)}，ROI TAM Agent API FDA。来源。${headings}${lists}总结。投资 市场 数据。`);
function revision(overrides = {}) {
  return { id: 'rev-1', body_text: fullBody, extraction_state: 'complete', language: 'zh', domain: 'finance',
    format: 'markdown', source_metadata: { content_kind: 'original', article_format: 'longform' }, ...overrides };
}
function titledRevision(title,overrides={}) {
  const rev=revision(overrides);return {...rev,source_metadata:{...rev.source_metadata,original_title:title}};
}
function candidate(rev = revision()) {
  return { item: { id: 'item-1', current_revision_id: rev.id, removed_at: null }, revision: rev,
    score: scoreArticleRevision(rev), accessible: true, reader: {}, values: [] };
}
describe('immutable original title binding',()=>{
  it('scores the frozen title and rejects scores from a different original title',()=>{
    const rev=revision({source_metadata:{content_kind:'original',article_format:'longform',original_title:'早报'}});
    expect(scoreArticleRevision(rev,{title:'标题被界面改成研究报告'})).toMatchObject({score:0,fast_rejected:true});
    const entry=candidate();entry.revision.source_metadata.original_title='早报';
    expect(evaluateReadingCandidate(entry).bucket).toBe('excluded');
  });
});
const rate = value => [{ phase: 'after_read', value }];
afterEach(() => vi.unstubAllGlobals());

describe('P14 frozen deterministic article quality adapter', () => {
  it('pins exact published bytes and retains license and provenance', () => {
    const manifest = JSON.parse(readFileSync(new URL('provenance.json', root), 'utf8'));
    expect(manifest.skill_version).toBe('2.0.0-osborn.1');
    expect(manifest.files['scripts/engine.mjs']).toBe('bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13');
    expect(manifest.files['assets/rating-config.json']).toBe('19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700');
    for (const [path, hash] of Object.entries(manifest.files)) {
      expect(sha(readFileSync(new URL(`vendor/${path}`, root)))).toBe(hash);
    }
    expect(readFileSync(new URL('vendor/LICENSE.txt', root), 'utf8')).toContain('MIT License');
    expect(readFileSync(new URL('vendor/release/provenance.md', root), 'utf8')).toContain('reconstructed');
  });

  it('preserves all engine results, 110 maximum, and reproducible version/hash metadata offline', () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('network forbidden'); }));
    const rev = revision({ body_hash: 'untrusted-client-hash' });
    const result = scoreArticleRevision(rev);
    expect(result).toEqual(scoreArticleRevision(rev));
    expect(result).toMatchObject({ scoring_state: 'complete', applicability: 'applicable', revision_id: rev.id,
      score: 110, max_score: 110, level: 'S', profile: 'finance', fast_rejected: false,
      body_hash: sha(rev.body_text), ...SCORING_IDENTITY });
    expect(result.engine_version).toBe('2.0.0-osborn.1');
    expect(result.config_version).toBe('2.0.0-osborn.1');
    expect(result.adapter_version).toBeTruthy();
    expect(result.normalization_version).toBeTruthy();
    expect(Object.keys(result.details)).toHaveLength(8);
    expect(Object.values(result.details).reduce((sum, d) => sum + d.score, 0)).toBe(110);
    expect(result.details.domain_terms.matched).toEqual(['FDA', 'Agent', 'API', 'ROI', 'TAM']);
    expect(fetch).not.toHaveBeenCalled();
    expect(rev.body_hash).toBe('untrusted-client-hash');
  });

  it.each([
    [39, 'C', body(2000, `${numbers(5)} ROI TAM 来源。`), '正文'],
    [40, 'B', body(5000, numbers(10)), '正文'],
    [59, 'B', body(5000, `${numbers(5)} ROI TAM 来源。${headings}`), '正文'],
    [60, 'A', body(5000, numbers(10)), '投资'],
    [79, 'A', body(5000, `${numbers(5)} ROI TAM 来源。${headings}`), '投资'],
    [80, 'S', body(5000, `${numbers(10)} ROI TAM Agent API FDA。来源。${headings}${lists}总结。`), '正文'],
  ])('keeps real score %i at level %s', (score, level, text, title) => {
    expect(scoreArticleRevision(titledRevision(title,{ body_text: text }))).toMatchObject({ score, level, max_score: 110 });
  });

  it.each([199, 200, 499, 500, 1999, 2000, 4999, 5000])('preserves length boundary %i', length => {
    const result = scoreArticleRevision(revision({ body_text: body(length) }));
    expect(result.fast_rejected).toBe(length < 200);
    expect(result.score).toBe(length >= 5000 ? 30 : length >= 2000 ? 20 : length >= 500 ? 10 : 0);
  });
  it('preserves blacklist rejection and title-sensitive results', () => {
    const rev = revision();
    const regular = scoreArticleRevision(rev);
    const rejected = scoreArticleRevision(titledRevision('早报'));
    expect(rejected).toMatchObject({ scoring_state: 'complete', score: 0, level: 'C', fast_rejected: true, details: {} });
    expect(rejected.title_hash).not.toBe(regular.title_hash);
    expect(rejected.body_hash).toBe(regular.body_hash);
  });
  it('does not let caller titles bypass immutable-title identity or crash on malformed metadata',()=>{
    const rev=revision();expect(scoreArticleRevision(rev,{title:'早报'}).title_hash).toBe(sha(''));
    for(const original_title of [42,{},null]) {
      const entry=candidate(titledRevision(original_title));
      expect(()=>evaluateReadingCandidate(entry)).not.toThrow();
    }
  });

  it.each(['finance', 'biopharma', 'technology', 'socio-political', 'linguistics', 'mindset'])('accepts explicit published domain %s', domain => {
    expect(scoreArticleRevision(revision({ domain })).profile).toBe(domain);
  });
  it.each(['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN'])('accepts supported Chinese declaration %s', language => {
    expect(assessApplicability(revision({ language }))).toEqual({ applicability: 'applicable', reason_code: null });
  });
  it.each([
    ['missing revision', { id: undefined }], ['empty body', { body_text: '' }], ['blank body', { body_text: ' \n' }],
    ...['partial', 'pending', 'running', 'failed', 'blocked', 'link_only', undefined].map(extraction_state => ['incomplete', { extraction_state }]),
    ...['en', 'unknown', 'zh-unknown', 'zh-Hant', undefined, null].map(language => ['unsupported language', { language }]),
    ...['unknown', 'ai-engineering', 'medical', '', 'toString', undefined, null].map(domain => ['unsupported domain', { domain }]),
    ...['html', 'transcript', 'image_text', 'longform', undefined].map(format => ['unsupported encoding', { format }]),
    ['unknown provenance', { source_metadata: {} }],
    ['summary', { source_metadata: { content_kind: 'summary', article_format: 'longform' } }],
    ['translation', { source_metadata: { content_kind: 'translation', article_format: 'longform' } }],
    ['unknown article format', { source_metadata: { content_kind: 'original' } }],
    ['image post', { source_metadata: { content_kind: 'original', article_format: 'image_post' } }],
  ])('returns not_applicable without a numeric score for %s (%j)', (_, override) => {
    expect(scoreArticleRevision(revision(override))).toMatchObject({ scoring_state: 'not_applicable', applicability: 'not_applicable',
      score: null, level: null, profile: null, details: {}, reason_code: expect.any(String) });
  });
  it('accepts a verified complete user-supplied original and preserves raw body bytes', () => {
    const rev = revision({ format: 'text', body_text: `${fullBody}\r\n`, source_metadata: {
      content_kind: 'original', article_format: 'longform', capture_method: 'user_supplied' } });
    expect(scoreArticleRevision(rev).body_hash).toBe(sha(rev.body_text));
    expect(scoreArticleRevision(rev).applicability).toBe('applicable');
    expect(scoreArticleRevision(revision()).body_hash).not.toBe(sha(rev.body_text));
  });
});

describe('P20 pure reading policy', () => {
  it.each([[0, 'rated'], [50, 'rated'], [75, 'rated'], [100, 'rated'], [undefined, 'absent'], [null, 'absent']])(
    'represents personal %s distinctly as %s', (value, state) => {
      expect(personalValue(value)).toEqual({ state, value: state === 'absent' ? null : value });
    });
  it.each([-1, 101, 75.5, '75', false, NaN, Infinity, {}])('rejects invalid personal value %s', value => {
    expect(personalValue(value)).toEqual({ state: 'invalid', value: null });
    expect(evaluateReadingCandidate({ ...candidate(), values: rate(value) }).bucket).toBe('excluded');
  });
  it.each([[0, 'excluded'], [50, 'excluded'], [74, 'excluded'], [75, 'automatic'], [100, 'automatic'], [undefined, 'automatic']])(
    'requires after_read %s to reach 75 when rated', (value, bucket) => {
      expect(evaluateReadingCandidate({ ...candidate(), values: value === undefined ? [] : rate(value) }).bucket).toBe(bucket);
    });
  it.each([[79, 'excluded'], [80, 'automatic'], [110, 'automatic']])('uses absolute rule score %s/110', (score, bucket) => {
    const entry = candidate();
    entry.score = { ...entry.score, score, level: score >= 80 ? 'S' : 'A' };
    expect(evaluateReadingCandidate(entry).bucket).toBe(bucket);
  });
  it('never substitutes expectation for after_read in either direction', () => {
    expect(evaluateReadingCandidate({ ...candidate(), values: [{ phase: 'expectation', value: 0 }] }).bucket).toBe('automatic');
    expect(evaluateReadingCandidate({ ...candidate(), values: [...rate(50), { phase: 'expectation', value: 100 }] }).bucket).toBe('excluded');
  });
  it.each([
    ['stale revision', e => { e.item.current_revision_id = 'rev-2'; }],
    ['stale score', e => { e.score.revision_id = 'rev-old'; }],
    ['changed body', e => { e.revision.body_text += '修订'; }],
    ['stale body hash', e => { e.score.body_hash = sha('old body'); }],
    ['partial', e => { e.revision.extraction_state = 'partial'; }],
    ['unknown domain', e => { e.revision.domain = null; }],
    ['unknown language', e => { e.revision.language = null; }],
    ['no score', e => { e.score = null; }],
    ...['pending', 'running', 'failed', 'stale', undefined].map(state => ['incomplete score', e => { e.score.scoring_state = state; }]),
    ['not applicable', e => { e.score.applicability = 'not_applicable'; }],
    ...['engine_version', 'engine_hash', 'config_version', 'config_hash', 'adapter_version', 'normalization_version'].map(key => [key, e => { e.score[key] = 'old'; }]),
    ...[-1, 111, NaN, Infinity, null, '80', 80.5].map(score => ['invalid rule number', e => { e.score.score = score; }]),
    ['wrong scale', e => { e.score.max_score = 100; }],
    ['wrong level', e => { e.score.level = 'A'; }],
  ])('excludes %s even with an enabled personal override', (_, mutate) => {
    const entry = candidate(); mutate(entry); entry.values = rate(100);
    expect(evaluateReadingCandidate(entry, { allow_personal_override: true }).bucket).toBe('excluded');
  });
  it.each(['removed', 'inaccessible', 'completed'])('excludes %s before priority and personal override', kind => {
    const entry = { ...candidate(), explicit_priority: true, values: rate(100) };
    if (kind === 'removed') entry.item.removed_at = '2026-09-13T00:00:00Z';
    if (kind === 'inaccessible') entry.accessible = false;
    if (kind === 'completed') entry.reader.completed_at = '2026-09-13T00:00:00Z';
    expect(evaluateReadingCandidate(entry, { allow_personal_override: true }).bucket).toBe('excluded');
  });
  it('requires positively established accessibility', () => {
    expect(evaluateReadingCandidate({ ...candidate(), accessible: undefined }).bucket).toBe('excluded');
  });
  it.each([0, 50, 75, undefined])('completion is independent of personal %s and legacy read_at', value => {
    const entry = { ...candidate(), values: value === undefined ? [] : rate(value) };
    expect(evaluateReadingCandidate({ ...entry, reader: { completed_at: '2026-09-13' } }).reason_code).toBe('completed');
    expect(evaluateReadingCandidate({ ...entry, reader: { completed_at: null, read_at: '2026-09-13', progress_anchor: 'end' } }).bucket)
      .toBe(value === 0 || value === 50 ? 'excluded' : 'automatic');
  });
  it('routes explicit priority separately even without a rule score', () => {
    expect(evaluateReadingCandidate({ ...candidate(), score: null, explicit_priority: true })).toMatchObject({
      bucket: 'priority', reason_code: 'explicit_priority' });
    expect(evaluateReadingCandidate({ ...candidate(), score: null, explicit_priority: 'true' }).bucket).toBe('excluded');
  });
  it('allows high after_read to override only the rule threshold when explicitly enabled', () => {
    const entry = candidate(revision({ body_text: body(5000) }));
    entry.values = rate(75);
    expect(evaluateReadingCandidate(entry).bucket).toBe('excluded');
    expect(evaluateReadingCandidate(entry, { allow_personal_override: 'true' }).bucket).toBe('excluded');
    expect(evaluateReadingCandidate(entry, { allow_personal_override: true })).toMatchObject({ bucket: 'priority', reason_code: 'personal_override' });
    expect(evaluateReadingCandidate({ ...entry, values: rate(50) }, { allow_personal_override: true }).bucket).toBe('excluded');
    expect(evaluateReadingCandidate({ ...entry, values: [{ phase: 'expectation', value: 100 }] }, { allow_personal_override: true }).bucket).toBe('excluded');
  });
  it('does not promote already automatically qualified items to personal priority', () => {
    expect(evaluateReadingCandidate({ ...candidate(), values: rate(100) }, { allow_personal_override: true }).bucket).toBe('automatic');
  });
  it('retains item-level after_read from an older revision without conflating it with a stale rule score', () => {
    expect(evaluateReadingCandidate({ ...candidate(), values: [{ phase: 'after_read', value: 50, revision_id: 'old' }] }).bucket).toBe('excluded');
  });
  it('fails closed on ambiguous duplicate after_read feedback', () => {
    expect(evaluateReadingCandidate({ ...candidate(), values: [...rate(0), ...rate(100)] }).bucket).toBe('excluded');
  });
  it('returns an empty queue without relaxing thresholds or mutating inputs', () => {
    const entries = [candidate(revision({ body_text: body(5000) })), { ...candidate(), values: rate(50) }];
    const policy = { version: 3, rule_min: 80, value_min: 75, allow_personal_override: false };
    const before = structuredClone({ entries, policy });
    const queue = buildReadingQueue(entries, policy);
    expect(queue).toMatchObject({ automatic: [], priority: [], policy });
    expect(queue.excluded).toHaveLength(2);
    expect(buildReadingQueue(entries, policy)).toEqual(queue);
    expect({ entries, policy }).toEqual(before);
    expect(buildReadingQueue([]).policy).toMatchObject({ rule_min: 80, value_min: 75 });
  });
  it('honors explicit policy thresholds and preserves input order within separate buckets', () => {
    const a = candidate(revision({ body_text: body(5000) })); a.item.id = 'a'; a.values = rate(50);
    const b = candidate(); b.item.id = 'b';
    const c = { ...candidate(), explicit_priority: true }; c.item.id = 'c';
    const queue = buildReadingQueue([a, c, b], { rule_min: 30, value_min: 50 });
    expect(queue.automatic.map(x => x.item.id)).toEqual(['a', 'b']);
    expect(queue.priority.map(x => x.item.id)).toEqual(['c']);
    expect(queue.automatic[0].reading_decision).toMatchObject({ reason_code: 'thresholds_met', score_version: SCORING_IDENTITY });
  });
  it.each([{ rule_min: -1 }, { rule_min: 111 }, { value_min: 101 }, { value_min: '75' }, { rule_min: null }])(
    'rejects malformed policy rather than silently changing thresholds %j', policy => {
      expect(() => buildReadingQueue([], policy)).toThrow('INVALID_READING_POLICY');
    });
});
