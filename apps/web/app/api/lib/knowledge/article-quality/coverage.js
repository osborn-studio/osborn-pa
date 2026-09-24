import { readFileSync } from 'node:fs';
import { analyze, validateConfig } from './vendor/scripts/engine.mjs';
// Importing v2 retains its fail-closed engine/config byte checks, without changing
// its eligibility rules or allowing coverage results to pass its score identity.
import { SCORING_IDENTITY, hashBody } from './index.js';

export const COVERAGE_SCORING_IDENTITY = Object.freeze({
  ...SCORING_IDENTITY,
  adapter_version: 'pa-article-quality-3',
  normalization_version: 'available-text-utf8-identity-1',
});

const configBytes = readFileSync(new URL('./vendor/assets/rating-config.json', import.meta.url));
if (hashBody(configBytes) !== COVERAGE_SCORING_IDENTITY.config_hash) {
  throw new Error('ARTICLE_QUALITY_BUNDLE_HASH_MISMATCH');
}
const config = JSON.parse(configBytes.toString('utf8'));
if (!validateConfig(config).ok || config.config_version !== COVERAGE_SCORING_IDENTITY.config_version) {
  throw new Error('ARTICLE_QUALITY_CONFIG_INVALID');
}

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const languages = new Set(['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN']);
const matching = config.dimensions.research_value.matching;
const revisionKeys = ['id', 'body_text', 'domain', 'language', 'format', 'extraction_state', 'source_metadata'];
const sourceKeys = ['original_title', 'content_kind', 'article_format'];

// Accept data records only. Never coerce arbitrary values, invoke accessors, or
// retain caller-owned objects in results. Proxy reflection errors fail closed.
function dataFields(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_record');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error('invalid_record');
  const result = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new Error('invalid_record');
    result[key] = descriptor?.value;
  }
  return result;
}

const validUnicode = value => !value.includes('\0') && value.isWellFormed();
const safeString = value => typeof value === 'string' && validUnicode(value)
  && Buffer.byteLength(value, 'utf8') <= MAX_TEXT_BYTES ? value : null;

// Mirrors vendor matchProfile exactly: case-sensitive exact, ordered lowercase
// substring fuzzy, then finance. No trimming or inferred category normalization.
function categoryMatch(domain) {
  if (domain && matching.exact_categories.includes(domain)) return 'exact';
  if (domain && matching.fuzzy.some(rule => rule.category_contains.some(term => domain.toLowerCase().includes(term)))) return 'fuzzy';
  return 'default';
}

/**
 * Pure coverage over a canonical immutable revision. Numeric completion means
 * scoring finished, never that extraction is complete or reading is admitted.
 * Missing content_kind is unverified; only source_metadata supplies the title.
 */
export function scoreAvailableArticleRevision(revision) {
  let row = {}, source = {}, invalidRecord = null;
  if (revision != null) {
    try { row = dataFields(revision, revisionKeys); }
    catch { invalidRecord = 'invalid_revision'; }
  }
  if (row.source_metadata != null) {
    try { source = dataFields(row.source_metadata, sourceKeys); }
    catch { invalidRecord = 'invalid_source_metadata'; }
  }

  const body = safeString(row.body_text);
  const title = source.original_title == null ? '' : safeString(source.original_title);
  const domain = safeString(row.domain);
  const language = safeString(row.language);
  const category_match = categoryMatch(domain);
  const language_coverage = languages.has(language) ? 'validated' : 'unvalidated';
  const metadata = {
    ...COVERAGE_SCORING_IDENTITY,
    revision_id: safeString(row.id),
    body_hash: body === null ? null : hashBody(body),
    title_hash: title === null ? null : hashBody(title),
    domain, language, format: safeString(row.format),
    language_coverage, category_match,
  };
  const nonnumeric = (scoring_state, reason_code) => ({
    ...metadata, applicability: 'not_applicable', scoring_state, reason_code,
    quality_basis: 'none', coverage_limitations: [],
    score: null, level: null, max_score: config.max_score, profile: null, fast_rejected: false, details: {},
  });
  if (invalidRecord) return nonnumeric('not_applicable', invalidRecord);
  if (row.id != null && typeof row.id !== 'string') return nonnumeric('not_applicable', 'invalid_revision_id');
  if (row.id == null || !row.id.trim()) return nonnumeric('waiting_body', 'missing_revision');
  if (row.body_text == null || (typeof row.body_text === 'string' && !row.body_text.trim())) {
    return nonnumeric('waiting_body', 'missing_body');
  }
  if (typeof row.body_text !== 'string') return nonnumeric('not_applicable', 'invalid_body');

  // Validate before calling vendor: in particular matchProfile assumes a string
  // category. Reject malformed strings before UTF-8 can replace lone surrogates.
  for (const [name, value] of [
    ['revision_id', row.id], ['domain', row.domain], ['language', row.language],
    ['format', row.format], ['extraction_state', row.extraction_state],
    ['original_title', source.original_title], ['content_kind', source.content_kind], ['article_format', source.article_format],
  ]) {
    if (value == null) continue;
    if (typeof value !== 'string') return nonnumeric('not_applicable', `invalid_${name}`);
    if (!validUnicode(value)) return nonnumeric('not_applicable', 'invalid_unicode');
    if (Buffer.byteLength(value, 'utf8') > MAX_TEXT_BYTES) return nonnumeric('not_applicable', `${name}_too_large`);
  }
  if (!validUnicode(row.body_text)) return nonnumeric('not_applicable', 'invalid_unicode');
  if (Buffer.byteLength(row.body_text, 'utf8') > MAX_TEXT_BYTES) return nonnumeric('not_applicable', 'body_too_large');
  if (!['text', 'markdown'].includes(row.format)) return nonnumeric('not_applicable', 'unsupported_format');
  if (!['original', 'unverified'].includes(source.content_kind ?? 'unverified')) {
    return nonnumeric('not_applicable', 'unsupported_content_kind');
  }
  if (row.extraction_state === 'link_only') return nonnumeric('not_applicable', 'link_only_placeholder');
  if (source.article_format != null && !['longform', 'short', 'unverified', 'unknown'].includes(source.article_format)) {
    return nonnumeric('not_applicable', 'unsupported_article_format');
  }

  const coverage_limitations = [];
  if (source.content_kind !== 'original') coverage_limitations.push('unverified_content');
  if (row.extraction_state !== 'complete') coverage_limitations.push('incomplete_extraction');
  if (source.article_format !== 'longform') coverage_limitations.push('unverified_longform');
  if (language_coverage === 'unvalidated') coverage_limitations.push('unsupported_language_vocabulary');
  if (category_match === 'fuzzy') coverage_limitations.push('fuzzy_category_match');
  if (category_match === 'default') coverage_limitations.push('default_finance_profile');
  return {
    ...metadata, applicability: 'applicable', scoring_state: 'complete', reason_code: null,
    quality_basis: coverage_limitations.length ? 'available_text' : 'verified_original', coverage_limitations,
    ...analyze(title, body, domain, config),
  };
}
