# Domain Profile Derivation

The source framework document (`八维度文章分析框架_逻辑与应用.md`, V2.0, 2026-08-18)
describes six domain profiles but only prints the **finance** keyword lists in full.
This note records, profile by profile, what came from the source verbatim and what was
reconstructed by OSBORN.

## Verbatim from the source

- **finance (default profile)** — primary 投资/估值/财务/分析/策略/研报 (10),
  secondary 市场/竞争/格局/趋势 (5), tertiary 数据/统计/增长/规模 (5),
  research bonus 投资/估值/财务 (10). Exact match; treated as normative.
- **mindset primary tier** — the source names its 主词: 提问/思维/思考/认知/逻辑/
  模型/框架/苏格拉底. Taken verbatim.
- **Reserved `source_weight_bonus` values** — finance 15, technology 10,
  linguistics 5, mindset 5. The source states this field is **not scored** in V2.0
  (enabling it would exceed 110); the values are preserved in config as documentation.
- **Profile set and matching rules** — six profiles exist; category exact match →
  fuzzy match (biopharma/clinical/drug/medical/pharma → biopharma;
  tech/ai/code/engineering → technology) → default finance.

## Conservative reconstruction (NOT from the source)

The full keyword lists for **biopharma, technology, socio-political, linguistics**,
and the non-primary mindset tiers were not present in the source. They are
conservative OSBORN reconstructions: each profile keeps the source's tier structure
(primary 10 / secondary 5 / tertiary 5 / research bonus 10, any-hit per tier) and uses
standard domain vocabulary, biased toward fewer, high-precision terms to avoid
inflating scores relative to finance. Every reconstructed block carries an
`_derivation` marker in `assets/rating-config.json`.

Because these lists are reconstructions, scores under the five non-finance profiles
are **not** guaranteed to match the upstream engine's outputs; only the finance
profile and all dimension-level rules are. Teams needing upstream parity for another
domain should replace that profile's lists with the source `rating_config.json` values
and keep the same tier structure.

## Dimension rules (all exact)

Every dimension ladder, threshold, blacklist term, regex, and the 16-term
cross-domain term list in `assets/rating-config.json` are transcribed exactly from the
source document's tables: depth 5000/2000/500 (30/20/10/0), data indicators
10/5/1 (10/7/3/0), domain terms 5/2/1 (8/5/2/0), citations tier1 7 / tier2 4,
headings 3/1 (10/5/0), lists 3/1 (8/4/0), conclusion any-hit 7, research value
10+5+5+10, levels S≥80 / A≥60 / B≥40 / C<40, total 110, fast-reject <200 chars or
blacklisted title.
