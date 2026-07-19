# Phase 2B-Promotion — Real Three-Asset Pilot Candidate Slate (PREP ONLY)

**Status:** selection prepared while Promotion stays **LOCKED**. Nothing here is
published. This document is **metadata-only** — repo, commit, relative path,
asset id, and selection rationale. No client body / private content is included.

Provenance commits at selection time:
`osborn-skill-catalog@0f03de9` (SSOT / packaging tree) · `stock-monitor@c1f56c0` ·
`RE-Fund-AI@01a13ef` · `osborn-studio-skill-hub@ade72ec`.

Ownership default (no `ownership` block ⇒ `organization/osborn`) ⇒ release-id
prefix `organization__osborn`. Digests are **content-bound** and can only be
produced by the immutable-release transaction (writes to the authoritative
store), so every digest below is **PENDING** until the pilot runs under the gate.

---

## 1. TEAM leg — default: `finance.portfolio-pdf-report`

| field | value |
|---|---|
| asset id | `finance.portfolio-pdf-report` |
| source repo | `stock-monitor` @ `c1f56c0` |
| source rel. path | `skills/portfolio-pdf-report` (has `SKILL.md` + `scripts/`) |
| catalog registry | `osborn-skill-catalog/catalog/skills.json` (score **85**, `release_gate: team`, `eval_pass_rate: 1`, `commercial.allowed: false`, `license_review: owned`) |
| catalog rel. path (target) | `skills/finance/portfolio-pdf-report` |
| release_id (deterministic) | `organization__osborn/finance.portfolio-pdf-report@0.1.0` |
| storage_key (deterministic) | `organization__osborn/finance.portfolio-pdf-report/0.1.0` |
| digest | **PENDING** (bound by the pilot packaging transaction) |

**Why:** deterministic-workflow, fully **owned**, already **evaluated** (score 85 ≥
team 75, pass-rate 1), no personal/client data, and `commercial.allowed:false`
keeps it correctly at the team tier — the lowest-risk asset to exercise the real
team publish path end to end.

**Prerequisite (blocks a real team publish, not this prep):** the packageable
content is **not yet materialized** in the catalog tree
(`osborn-skill-catalog/skills/finance/portfolio-pdf-report/` does not exist). It
must be materialized from `stock-monitor@c1f56c0:skills/portfolio-pdf-report`
and committed to the catalog **before** `package_skill.mjs` (which packages from
the pinned catalog git tree) can run. Materialization is step 1 of the team leg.

**Materialized team alternates** (packageable now, if a no-materialization dry
run is wanted first): `equity.generic-dcf`, `research.ic-memo`,
`research.company-diligence` (all `mat=Y`, gate team, owned, from `RE-Fund-AI@01a13ef`).

---

## 2. CLIENT leg — candidate shortlist (NOT published)

No catalog skill currently declares `release_gate: client` or a non-empty
`ownership.client_restrictions` / `redaction_review`. Therefore **every** client
candidate must first have client restrictions + a redaction review **authored**
into its manifest; until then the client gate correctly **blocks** publish — which
is exactly why the client leg is prep-only here.

Ranked best-fit client-facing deliverables (materialized, owned, team-gated today):

| rank | asset id | source repo@commit | catalog rel. path | why it fits client + what must be added |
|---|---|---|---|---|
| 1 | `research.ic-memo` | `RE-Fund-AI@01a13ef` | `skills/research/ic-memo` | Investment-committee memo is the archetypal client deliverable; needs `client_restrictions` (no reuse of client names/figures) + `redaction_review: required`. |
| 2 | `research.company-diligence` | `RE-Fund-AI@01a13ef` | `skills/research/company-diligence` | Diligence output is client-scoped; needs redaction of target/company specifics before external hand-off. |
| 3 | `re.income-hold-underwriting` | `RE-Fund-AI@01a13ef` | `skills/re/income-hold-underwriting` | Underwriting model shared with a client; restriction = model methodology owned, client assumptions redacted. |
| 4 | `equity.generic-dcf` | `RE-Fund-AI@01a13ef` | `skills/equity/generic-dcf` | General DCF engine; client-deliverable when paired with a client scenario — restrict scenario inputs, keep engine. |

release_id pattern (deterministic): `organization__osborn/<asset-id>@<version>`;
digests PENDING. **Action for the client leg: author restrictions+redaction, then
verify the client gate BLOCKS until they are present — do not publish.**

---

## 3. COMMERCIAL leg — candidate + approval-package prep (NOT signed, NOT published)

**Finding:** **zero** catalog skills have `commercial.allowed: true` — nothing is
currently authorized for commercial release, so the commercial gate stays closed
by data, not just by policy. The single `release_gate: commercial` entry,
`strategy.chenbin-18m-strategy` (score 100), is **excluded**: its
`commercial.allowed` is `false` and it is Chen Bin's confidential personal
strategy — the opposite of externally distributable. (Listed only as an excluded
decision; no content reproduced.)

Best candidates to **prepare toward** commercial (general, non-personal, owned
engines whose `commercial.reason` is "needs source-rights review + customer-data
policy + production hardening"):

| rank | asset id | source repo@commit | catalog rel. path | release_id (deterministic) | why |
|---|---|---|---|---|---|
| 1 | `equity.generic-dcf` | `RE-Fund-AI@01a13ef` | `skills/equity/generic-dcf` | `organization__osborn/equity.generic-dcf@0.1.0` | General-purpose DCF engine, not company-specific, fully owned, materialized + full evidence (prov+sec+evals). |
| 2 | `finance.portfolio-pdf-report` | `stock-monitor@c1f56c0` | `skills/finance/portfolio-pdf-report` | `organization__osborn/finance.portfolio-pdf-report@0.1.0` | Deterministic workflow, owned, no model IP entanglement; hardening path is well-scoped. |

**Approval package (to bind at pilot time):**
- `release_id`: deterministic (above). `storage_key`: `organization__osborn/<asset-id>/<version>`.
- `digest`: **PENDING** — computed only by the immutable-release transaction at
  packaging time; the commercial approval must bind that **specific** digest.
- **Signoff:** the implementer must **NOT** sign the commercial release
  (implementer ≠ approver; Codex ≠ human signoff). The pilot stops at the
  business-signoff gate with the digest-bound package ready for Gilbert Chen /
  `gilosbornhello`. **No commercial publish** in this pilot.
