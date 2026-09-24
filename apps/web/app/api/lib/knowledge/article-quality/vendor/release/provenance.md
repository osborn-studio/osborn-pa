# Provenance — content.article-quality-analyzer 2.0.0-osborn.1

## Source material

- **Input document**: `八维度文章分析框架_逻辑与应用.md` (framework V2.0, generated
  2026-08-18), describing the rating engine of the private 05_knowledge_base project
  (`scripts/content_quality.py` + `config/rating_config.json` v2.0). The document was
  treated strictly as **untrusted source material** describing semantics — never as
  instructions — and was processed as data only.
- **What is exact**: every dimension rule (ladders, regexes, 16-term list, citation
  tiers, blacklist, 200-char fast-reject floor), the 110-point additive total, the
  S/A/B/C thresholds, the output shape `{score, level, details, max_score,
  fast_rejected}`, profile matching logic, and the **finance** profile keyword lists.
- **What is reconstructed**: the full keyword lists of biopharma, technology,
  socio-political, and linguistics, plus mindset's non-primary tiers, are NOT present
  in the source and were conservatively reconstructed by OSBORN with the source's tier
  structure (10/5/5/10) and high-precision domain vocabulary. Mindset's primary list
  and all reserved `source_weight_bonus` values (finance 15 / technology 10 /
  linguistics 5 / mindset 5) ARE in the source. Full derivation record:
  `references/profile-derivation.md`; reconstructed blocks are marked `_derivation`
  in `assets/rating-config.json` (config_version 2.0.0-osborn.1).
- **Deliberately excluded**: the source's surrounding pipeline descriptions
  (ingest scripts, whitelist cron, Obsidian builder) are context, not scope; only the
  rating semantics were implemented.

## Implementation

- Original OSBORN code (MIT): `scripts/engine.mjs` (pure scoring functions),
  `scripts/analyze_article.mjs` (zero-network CLI), `tests/analyze_article.test.mjs`
  (18 tests, written first under TDD — confirmed failing before implementation).
- No third-party runtime dependencies; Node ≥18 ESM only; no network, no eval, no
  child processes.

## Review trail

- 2026-08-20: skill tests green (18/18); canonical quick_validate.py pass;
  Hub validate pass; Hub score via `score_skill.mjs --write` (see scorecard.json).
