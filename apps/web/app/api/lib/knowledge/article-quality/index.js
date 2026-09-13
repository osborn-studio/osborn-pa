import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { analyze, validateConfig } from './vendor/scripts/engine.mjs';

export const SCORING_IDENTITY = Object.freeze({
  engine_version: '2.0.0-osborn.1',
  engine_hash: 'bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13',
  config_version: '2.0.0-osborn.1',
  config_hash: '19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700',
  adapter_version: 'pa-article-quality-2',
  normalization_version: 'original-utf8-identity-1',
});

export const hashBody = text => createHash('sha256').update(text, 'utf8').digest('hex');

// Read only the bundled, pinned files. Neither config paths nor executable code
// are accepted from the caller. Import-time validation fails closed on drift.
const engineBytes = readFileSync(new URL('./vendor/scripts/engine.mjs', import.meta.url));
const configBytes = readFileSync(new URL('./vendor/assets/rating-config.json', import.meta.url));
if (hashBody(engineBytes) !== SCORING_IDENTITY.engine_hash || hashBody(configBytes) !== SCORING_IDENTITY.config_hash) {
  throw new Error('ARTICLE_QUALITY_BUNDLE_HASH_MISMATCH');
}
const config = JSON.parse(configBytes.toString('utf8'));
if (!validateConfig(config).ok || config.config_version !== SCORING_IDENTITY.config_version) {
  throw new Error('ARTICLE_QUALITY_CONFIG_INVALID');
}

// The published vocabulary is simplified Chinese. Other variants require a
// separately versioned validation/normalization decision, never inference.
const languages = new Set(['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN']);
const formats = new Set(['text', 'markdown']);
const domains = new Set(config.dimensions.research_value.matching.exact_categories);

/**
 * Revision uses the canonical row shape (id, body_text, extraction_state,
 * language, domain, format). Trusted extraction must explicitly attest
 * source_metadata.content_kind='original' and article_format='longform'.
 * Encoding alone (e.g. markdown) does not establish an article's format.
 */
export function assessApplicability(revision) {
  let reason = null;
  if (typeof revision?.id !== 'string' || !revision.id.trim()) reason = 'missing_revision';
  else if (revision.extraction_state !== 'complete') reason = 'incomplete_original';
  else if (revision.source_metadata?.content_kind !== 'original') reason = 'original_required';
  else if (typeof revision.body_text !== 'string' || !revision.body_text.trim()) reason = 'missing_original_body';
  else if (!languages.has(revision.language)) reason = 'unsupported_language';
  else if (!domains.has(revision.domain)) reason = 'unsupported_domain';
  else if (!formats.has(revision.format) || revision.source_metadata?.article_format !== 'longform') reason = 'unsupported_format';
  return { applicability: reason ? 'not_applicable' : 'applicable', reason_code: reason };
}

/** No network, LLM, body rewriting, user config, timestamps, or state writes. */
export function scoreArticleRevision(revision, { title = '' } = {}) {
  const applicability = assessApplicability(revision);
  const frozenTitle=revision?.source_metadata?.original_title;
  const originalTitle = typeof frozenTitle==='string'?frozenTitle:typeof title === 'string' ? title : '';
  const metadata = {
    ...SCORING_IDENTITY, ...applicability,
    revision_id: revision?.id ?? null,
    // Derive from the actual input, ignoring any caller-supplied body_hash.
    body_hash: typeof revision?.body_text === 'string' ? hashBody(revision.body_text) : null,
    title_hash: hashBody(originalTitle),
    domain: revision?.domain ?? null,
    language: revision?.language ?? null,
    format: revision?.format ?? null,
  };
  if (applicability.applicability !== 'applicable') {
    return { ...metadata, scoring_state: 'not_applicable', score: null, level: null,
      max_score: config.max_score, profile: null, fast_rejected: false, details: {} };
  }
  // Exact domain allowlist above prevents the vendor's fuzzy/default finance path.
  return { ...metadata, scoring_state: 'complete',
    ...analyze(originalTitle, revision.body_text, revision.domain, config) };
}

/** Validate a stored score against the currently active frozen implementation. */
export function isCurrentValidScore(score, revision) {
  if (assessApplicability(revision).applicability !== 'applicable' || !score) return false;
  if (score.scoring_state !== 'complete' || score.applicability !== 'applicable'
    || score.revision_id !== revision.id || score.body_hash !== hashBody(revision.body_text)
    || score.title_hash !== hashBody(revision.source_metadata?.original_title ?? '')
    || score.domain !== revision.domain || score.language !== revision.language || score.format !== revision.format
    || Object.entries(SCORING_IDENTITY).some(([key, value]) => score[key] !== value)) return false;
  if (!Number.isInteger(score.score) || score.score < 0 || score.score > config.max_score || score.max_score !== config.max_score) return false;
  const { S, A, B } = config.thresholds.levels;
  const level = score.score >= S ? 'S' : score.score >= A ? 'A' : score.score >= B ? 'B' : 'C';
  return score.level === level;
}
