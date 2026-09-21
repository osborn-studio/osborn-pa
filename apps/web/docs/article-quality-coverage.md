# Available article quality coverage

`app/api/lib/knowledge/article-quality/coverage.js` is a pure, additive scoring
adapter for canonical article revisions. It performs no retrieval, network/LLM
calls, translation, body rewriting, persistence, scheduling, or reader admission.
It does not change v2 `index.js`, its callers, or any existing scores.

The published `content.article-quality-analyzer` skill remains the numerical
authority. See the bundled [provenance](../app/api/lib/knowledge/article-quality/provenance.json)
and [upstream derivation record](../app/api/lib/knowledge/article-quality/vendor/release/provenance.md).
Finance rules are source-exact; the other five profiles include the published
OSBORN reconstructions. These scores are deterministic rule evidence, not a
claim of factual accuracy or universal language quality.

## Contract

```js
import {
  COVERAGE_SCORING_IDENTITY,
  scoreAvailableArticleRevision,
} from '../app/api/lib/knowledge/article-quality/coverage.js';

const result = scoreAvailableArticleRevision({
  id: 'immutable-revision-id',
  body_text: 'Actual available article text…',
  format: 'markdown', // text or markdown
  language: 'en',
  domain: 'unknown-category',
  extraction_state: 'partial',
  source_metadata: { content_kind: 'unverified', original_title: 'Source title' },
});
```

The function accepts canonical data records and returns a fresh JSON-safe result.
It ignores mutable UI titles, caller hashes, unknown fields, and caller config.
Only `source_metadata.original_title` reaches the engine, with its exact bytes;
missing/null title means the empty string, matching v2. A malformed nonstring title
is rejected. No trimming, Unicode normalization, Markdown conversion, or language
inference is applied to scoring input. Whitespace is inspected only to distinguish
a missing body. Original title/body changes produce different SHA-256 identities.
Input objects are never mutated and results retain no references to their objects.

All results carry the v2-style `revision_id`, actual `body_hash`, actual
`title_hash`, `domain`, `language`, `format`, and the six identity fields:

| Field | Value |
| --- | --- |
| engine_version / config_version | `2.0.0-osborn.1` |
| engine_hash | `bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13` |
| config_hash | `19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700` |
| adapter_version | `pa-article-quality-3` |
| normalization_version | `available-text-utf8-identity-1` |

The identity export is frozen. Importing v2 enforces its existing bundled engine
and config hash checks; the coverage adapter also checks the config bytes it
loads and validates its schema/version. Drift throws at module import, before
scores can be produced. The local source catalog is not a runtime dependency.

## Outcomes and evidence labels

| scoring_state | Numeric result | Meaning |
| --- | --- | --- |
| `complete` | Vendor score, level and details | Scoring finished on available text; does not attest extraction completion |
| `waiting_body` | `score: null`, `level: null` | No revision/ID (`missing_revision`) or no nonblank body (`missing_body`); retrieval remains outstanding |
| `not_applicable` | `score: null`, `level: null` | Explicit disallowed or invalid input; see `reason_code` |

Numeric results have `applicability: applicable` and `reason_code: null`.
Nonnumeric results have `applicability: not_applicable`, `quality_basis: none`,
`profile: null`, `fast_rejected: false`, and empty details and limitations. The
scoring state, rather than applicability alone, distinguishes awaiting retrieval.

`quality_basis: verified_original` requires **all** of: explicit original content,
complete extraction, longform article, text/Markdown encoding, a supported Chinese
language declaration, and an exact published domain. Every other numeric result
is `available_text`, including historical partial and unverified bodies. Missing
or null `content_kind` means unverified. These labels describe supplied immutable
metadata; the pure function cannot authenticate the caller's provenance assertions.

`language_coverage` is `validated` only for `zh`, `zh-CN`, `zh-Hans`, and
`zh-Hans-CN`. Every other language, including missing/unknown declarations,
receives `unvalidated` and still gets the unchanged numerical rules. Such scores
carry `unsupported_language_vocabulary`: the simplified Chinese vocabulary and
heading/citation/conclusion patterns have not been validated for that language.
Even `validated` refers to the declared language, not automatic language detection.

`category_match` follows the vendor's exact, fuzzy, then default order. Exact
matching is case-sensitive; fuzzy matching lowercases the category and tries
biopharma substrings before technology substrings. Missing/unknown categories
use finance and disclose `default_finance_profile`. Fuzzy matches disclose
`fuzzy_category_match`. No alternative category classifier runs here. On a fast
rejection the vendor returns `profile: null`; `category_match` still describes
how that category would resolve, without altering the vendor result.

`coverage_limitations` additionally reports `unverified_content`,
`incomplete_extraction`, and/or `unverified_longform` in stable order. An empty
array on a numeric result means the verified-original conditions all hold.

The engine still computes eight dimensions, a maximum of 110, and levels
S ≥80, A ≥60, B ≥40, C <40. A **nonempty** body shorter than 200 JavaScript
characters or a blacklisted source title validly returns `0/C`,
`fast_rejected: true`, and empty details. An empty capture never gets an invented
zero. Thresholds, vocabulary, length semantics, and default finance are unchanged.

## Rejection and resource boundaries

Only `original` and `unverified` content kinds are eligible. Explicit summary,
translation, link-only, placeholder, and unknown kinds return
`unsupported_content_kind`. An explicit `extraction_state: link_only` with a body
returns `link_only_placeholder`. HTML and other encodings return
`unsupported_format`. Article format may be missing/null, `unknown`, `unverified`,
`short`, or `longform`; other explicit formats return `unsupported_article_format`.
Only longform can qualify as verified original. No heuristic guesses whether
unverified text is a full original article; upstream must preserve explicit kinds.

Bodies over 2 MiB **UTF-8 bytes** return `body_too_large`, without truncation.
Exactly 2 MiB is accepted. NUL and unpaired UTF-16 surrogates return
`invalid_unicode`, avoiding PostgreSQL incompatibility and replacement during
UTF-8 hashing. The same Unicode and 2 MiB per-field bounds apply to supplied
identity/provenance strings (`<field>_too_large`). Unsupported types return
`invalid_<field>`; invalid records/accessors return `invalid_revision` or
`invalid_source_metadata`. Values are never string-coerced or evaluated.

Missing/blank revision IDs and bodies take precedence over normal field checks
after record/type validation. Invalid/oversized strings have null hashes or null
identity fields; valid strings, including empty bodies on waiting results, retain
their actual hashes. No raw body or title is echoed in the result.

## Remaining integration gates

This file alone does not deliver corpus-wide coverage. Parent Graph+Loop work must
wire the new identity into revision jobs, storage, backfill and observability, and
provide bounded retrieval for bodyless captures. No new database table or job is
created here, and no v2 score should be overwritten. Worker commits must bind the
actual body/title hashes and immutable revision metadata atomically, guard against
stale revisions, and persist/serve provenance labels alongside numerical values.

Reader/UI integration must explicitly display available-text and language/category
limitations and distinguish `waiting_body` from rated `0/C`. Existing trusted
automatic reading admission remains unchanged: even a coverage result labeled
verified original has a different adapter identity and fails v2 score validation.
A future reader change needs its own reviewed contract and tests; a numeric score
or `complete` scoring state alone must never grant trusted admission.

SQL, worker/backfill/reader changes, Graph+Loop execution, deployment, production
verification, and any full-suite/build checks remain outside this bounded layer.

## Focused verification

From `apps/web`, using existing installed dependencies:

```sh
../../node_modules/.bin/vitest run __tests__/knowledge-quality-coverage.test.js
```

The focused suite checks all six profiles against the actual pinned `analyze`
output using fixtures adapted from the published source tests and profile config;
it does not guess aggregate scores. It covers Chinese/English and other language
declarations, exact/fuzzy/default matching, historical unverified/partial text,
short-body and title fast rejection versus empty captures, immutable byte hashes,
malformed inputs, Unicode and UTF-8 caps, fetch prohibition, v2 admission identity
separation, and import rejection for engine/config drift in temporary bundle copies.
