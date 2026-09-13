# P14/P20 scoring validation

Validated in the isolated `task_d2e180e8-57b87919` checkout on 2026-09-13.
Scope: `apps/web/app/api/lib/knowledge/article-quality/`,
`apps/web/app/api/lib/knowledge/reading-policy.js`,
`apps/web/__tests__/knowledge-quality.test.js`, and this record.
Read the repository `AGENTS.md` and architecture-contracts sections 4 and 7.
This slice implements the adapter and pure queue policy; it does not wire routes,
workers, persistence, UI, or deployment.

## Frozen source and license

Source: `/Volumes/AIMATE_WORK/Developer/CodeX/osborn-skill-catalog/skills/content/article-quality-analyzer`.
Catalog HEAD: `8ae2d4d2b56ad03ceca7de4c2ab3d86672346066`; source subtree was clean.
Published Skill/config version: `2.0.0-osborn.1`.

The original engine and its one required rating config were copied byte for byte.
The CLI is not needed by the adapter and was not included. License, skill metadata,
release provenance and profile derivation were also copied without changes.
All six source-file SHA-256 values are recorded in
[provenance.json](../../apps/web/app/api/lib/knowledge/article-quality/provenance.json).

- Engine SHA-256: `bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13`
- Config SHA-256: `19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700`

Inspected `LICENSE.txt`, `skill.json`, `release/provenance.md`,
`release/security-review.md`, `references/profile-derivation.md`, and the actual
engine/config. The code carries the MIT license and Osborn's 2026 copyright
notice, retained in the vendor directory. Skill metadata marks distribution
private/team and commercial use not cleared. Framework semantics derive from
05_knowledge_base; this is the published OSBORN implementation. Finance vocabulary
and dimension rules are described as exact; the other profiles contain disclosed
OSBORN reconstructions, not verified parity with the earlier Python source.

Final byte comparison: all six vendored files equal both the external source and
their recorded hashes. No external source files were changed. The adapter only
loads its fixed local config, validates it, and verifies engine/config byte hashes
at module initialization. It accepts no config path, executable code or LLM
scorer from callers. Scoring and policy evaluation make no network requests.

## Adapter contract

`scoreArticleRevision(revision, { title = '' })` takes the canonical revision row
shape: `id`, `body_text`, `extraction_state`, `language`, `domain`, `format`, and
`source_metadata`. The extraction caller must explicitly attest both
`source_metadata.content_kind = 'original'` and
`source_metadata.article_format = 'longform'`. These are additive metadata, not
new database columns. A Markdown/text encoding alone is insufficient evidence of
longform or original content. This module does not itself verify extraction
completeness or detect a language; it consumes trusted extraction declarations.

Applicability requires a nonempty revision ID and body, `extraction_state =
'complete'`, the original/longform attestations, text or Markdown encoding, and
one of the six exact published domains: finance, biopharma, technology,
socio-political, linguistics, mindset. Supported language declarations are `zh`,
`zh-CN`, `zh-Hans`, `zh-Hans-CN`, for the published simplified Chinese vocabulary.
Traditional Chinese and other unvalidated variants conservatively remain
`not_applicable`. No guessed domain, fuzzy category, finance fallback, HTML,
transcript, summary, translation, image post, partial extraction or unknown
metadata enters the engine. A verified user-supplied original is eligible.

Results preserve every engine output (`score`, `level`, `max_score`, `details`,
`profile`, `fast_rejected`) unchanged. The scale stays 110, S≥80/A≥60/B≥40/C<40;
reserved source bonuses are not added. Neither Hub package quality nor personal
0–100 feedback is substituted. Fast rejection remains a real applicable 0/C;
non-applicability has null score/level, and engine/config errors are not converted
to a zero score.

Results also carry revision ID, applicability/reason, scoring state,
engine/config versions and hashes, `adapter_version = pa-article-quality-1`,
`normalization_version = original-utf8-identity-1`, and freshly derived body/title
SHA-256 hashes. Caller-provided body hashes are ignored for scoring. The original
body is hashed and scored without trimming, normalization, translation or summary
replacement. The title passed to scoring is separately hashed because the vendor
uses it for blacklist and research-profile rules. No timestamps are synthesized.

## Pure reading policy contract

`evaluateReadingCandidate(entry, policy)` and `buildReadingQueue(entries, policy)`
consume `{ item, revision, score, reader, values, accessible, explicit_priority }`.
`values` is the current feedback array with explicit `phase` and `value`.
Access must be positively established (`accessible === true`) by the caller;
this pure module does not perform authorization or database queries.

Order is removal/access/completion exclusion, explicit priority, current valid
score, then thresholds. Explicit priority is returned in `priority`, never in
`automatic`. Automatic qualification requires the item/current revision/score IDs
to agree, a complete applicable original, matching body and declared metadata,
current engine/config/adapter/normalization identities, a complete applicable
score, an integer in 0–110, maximum 110 and the matching level. This validates a
trusted stored result; it is not a signature or re-execution of all dimensions.

Defaults are rule≥80 AND after_read≥75 when after_read is present. Absent/null is
distinct from zero; personal values must be integers in 0–100. Invalid or duplicate
after_read records fail closed. Expectation is not an after_read value. Item-level
feedback from an older revision remains a personal judgment and still applies;
old revision rule scores never qualify the current revision.

Only literal `allow_personal_override: true` lets high after_read bypass the rule
threshold into `priority`; it cannot bypass completeness, applicability, score
validity or access/removal/completion. Already qualifying items remain automatic.
Explicit priority is independently actionable even while scoring is unavailable.
Explicit completion excludes independently of rating; legacy `read_at`, progress
and opening do not complete anything. Reopening via cleared completion restores
normal evaluation.

The queue retains input ordering within its three buckets and exposes decision
reasons, score identity and policy version. Explicitly supplied valid thresholds
are respected. Invalid policies throw `INVALID_READING_POLICY`; empty results do
not reduce thresholds, infer overrides, or backfill. Inputs are not mutated.

## Tests-first evidence

Command used for each targeted run:

```sh
npm --prefix apps/web test -- __tests__/knowledge-quality.test.js
```

The full test file was written before behavior implementation.

1. Initial run, Vitest 4.1.10, 08:20:15: one failed suite, because the requested
   adapter did not exist (`Cannot find module .../article-quality/index.js`).
   Duration 92 ms; raw output saved at `/tmp/p14-p20-red.log` during execution.
2. Added only exported placeholders throwing `P14_NOT_IMPLEMENTED` /
   `P20_NOT_IMPLEMENTED`, then ran the same tests before implementation:

```text
Test Files  1 failed (1)
     Tests  134 failed (134)
Start at    08:20:26
Duration    180ms
Exit code   1
```

   Raw output: `/tmp/p14-p20-red-assertions.log`. This run collected and executed
   the behavioral tests, independently of the initial missing-module failure.
3. After vendoring and implementation, the same unmodified test file passed:

```text
Test Files  1 passed (1)
     Tests  134 passed (134)
Start at    08:21:53
Duration    111ms
Exit code   0
```

   Raw output: `/tmp/p14-p20-green.log`.

Coverage includes source/config byte pins and all retained provenance files;
real-engine 39/40, 59/60, 79/80 and 110 fixtures; 199/200, 499/500, 1999/2000,
4999/5000 body boundaries; title fast rejection; detailed additive results;
all six explicit domains; unknown language/domain/format and missing original
attestations; partial extraction; original body hash changes; stale score and
revision identities; invalid numeric scores and stale engine/config versions;
personal 0/50/74/75/100/unrated and invalid values; expectation separation;
completion independent of rating; explicit priority and opt-in override;
empty queues, explicit policy thresholds, input ordering and non-mutation.
The adapter test installs a throwing fetch stub and confirms it is not called.

## Full web verification

Command:

```sh
npm --prefix apps/web test
```

Actual result after the targeted pass:

```text
RUN         v4.1.10
Test Files  147 passed (147)
     Tests  1877 passed (1877)
Start at    08:22:06
Duration    3.63s
Exit code   0
```

Raw output: `/tmp/p14-p20-full-web.log`. No tests were skipped or disabled.
Final source-copy comparison passed; scoped whitespace checks passed.

No push, deployment, secrets inspection, instruction edits or unrelated file
changes were performed. Git metadata resolves outside the writable checkout to
`/Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA/.git/worktrees/task_d2e180e8-57b87919`.
Per the task's isolated-worktree instruction, staging/commit is left to the parent
osstack process; only the scoped files above and this validation record should be
included.
