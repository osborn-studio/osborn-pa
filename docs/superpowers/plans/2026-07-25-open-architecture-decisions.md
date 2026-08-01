# Private Hub and OsbornModel Architecture Decisions

**Date:** 2026-07-25

**Status:** Decisions accepted by owner; implementation remains pending unless separately marked complete.

**Context:** These decisions resolve the challenge questions raised while reviewing the combined Private Hub status and OsbornModel runtime migration document.

## Decision 1: Separate Audit, Plans, and Decisions

**Status:** Accepted

Use separate documents for:

- current evidence and status;
- Hub Catalog implementation;
- OsbornModel runtime migration;
- architecture decisions.

The Fable rev 2 document remains an audit input. It is not the execution authority.

**Reason:** Mixing live facts, implementation instructions, and unresolved questions made completion claims hard to audit and easy to stale.

## Decision 2: Use the Validator Enumeration as the Catalog Denominator

**Status:** Accepted

The current authoritative compliance denominator is the 219 IDs enumerated by the versioned Hub validator.

Recursive filesystem counts are diagnostic only. The current remote Catalog has 252 recursive `SKILL.md` files because nested supporting content is included.

**Consequence:** Every compliance report records validator ref, Catalog ref, sorted ID set, command, exit status, and output digest.

## Decision 3: Keep the Catalog Baseline in the Catalog Repository

**Status:** Accepted

Store the lifecycle inventory and monotonic collected baseline in `osborn-skill-catalog`.

The Catalog declares a supported Hub validator ref. CI checks out that ref and records it in deployment evidence.

Protect baseline changes through required review. A normal content PR may reduce the collected baseline but cannot increase or weaken it without governance approval.

**Reason:** The Catalog owns inventory; the Hub owns validator semantics. This preserves authority without hiding dynamic data in the code repository.

## Decision 4: Ship OsbornModel Route Authorization Immediately

**Status:** Accepted

Protect `/search` and `/fresh-data` before the larger migration.

Required safeguards:

- unauthenticated and invalid-token tests;
- authenticated success-path tests;
- known-caller source inventory;
- production traffic review where available;
- direct-origin post-deployment verification;
- deployment rollback only.

Do not introduce an environment flag that disables authorization.

## Decision 5: Do Not Downgrade the PA Authorization Finding

**Status:** Accepted

`disable_signup=true` is a mitigation, not proof that arbitrary authenticated sessions are harmless.

Keep the finding open until:

- existing users and identity providers are inventoried;
- owner, organization, role, and entitlement policy is defined;
- private routes enforce authorization after authentication;
- cross-user denial tests pass.

This is a precondition for multi-user Knowledge Layer rollout.

## Decision 6: Land the Supported PA Security Runtime Before Knowledge Expansion

**Status:** Accepted

Review and land PR #72 or its updated replacement before reviving multi-user Knowledge Layer work.

Do not treat the open Knowledge work as a 10-PR linear stack:

- Knowledge Layer PRs are #47-#50 and #52-#56, nine PRs.
- PR #51 is an independent default-home change.
- PR #54 and #55 branch from the same base.

After the runtime upgrade:

1. create one product acceptance matrix;
2. identify still-needed behavior;
3. re-extract small vertical PRs against current `main`;
4. close superseded historical PRs explicitly.

## Decision 7: Do Not Select the Database Path From Row Count Alone

**Status:** Accepted

RM-2 must first test:

- storage interface extraction;
- removal of raw SQLite handle coupling;
- SQLite WAL behavior;
- FTS5 trigram and CJK search parity;
- migration downtime;
- rollback boundary;
- operating cost.

Row count and file size affect transfer duration, but they do not determine application migration complexity.

## Decision 8: Permit a Bounded Single-Writer SQLite Bridge

**Status:** Accepted with conditions

A managed SQLite bridge is acceptable only if it removes the Mac dependency substantially faster and satisfies:

- durable POSIX-compatible storage;
- exactly one writer;
- automated restart;
- independent backup and restore;
- explicit outage budget;
- explicit maximum bridge duration;
- no claim of horizontal write scaling.

The actual duration and hosting platform remain open selections in ADR-RM-001.

## Decision 9: Define Edge Runtime as a Separate Trust Domain

**Status:** Accepted

Do not reuse one global backend Bearer across Edge nodes.

Each node requires:

- independent identity;
- scoped and revocable credentials;
- credential rotation;
- capability and version attestation;
- owner or organization binding;
- explicit consent for private data routing;
- health and audit records.

RM-5 cannot begin before its own security ADR.

## Decision 10: Correct the Ledger Append-Only

**Status:** Accepted

Do not edit or delete the historical `Technical debt: NONE outstanding` entry.

Append a correction that states:

- the sentence applied only to the Phase 2/2.1 closure scope;
- later audits found Hub Catalog, PA authorization, operations, and OsbornModel runtime work;
- the correction ref and evidence date.

## Decision 11: Use Layered 72-Hour Synthetic Probes

**Status:** Accepted

The Mac-off gate must include traffic:

- frequent health/readiness checks with no provider spend;
- moderate-frequency deterministic computations;
- low-frequency real search calls;
- low-frequency full job, completion, and report-fetch flows.

Set cadence and spend cap before starting. Reaching the cap pauses or fails the gate; it does not shorten the required duration.

## Decision 12: Keep Monitoring Outside the Primary Failure Domains

**Status:** Accepted

The primary availability monitor cannot run on:

- the Mac mini;
- the same backend platform;
- the same Vercel application;
- the same Cloudflare tunnel path.

Use an external service capable of authenticated multi-step synthetic checks. Platform-native logs and metrics remain the secondary diagnostic layer.

## Open Selections

The following require separate ADR evidence and are not decided by this record:

- managed container platform;
- whether RM-2 uses a temporary SQLite bridge;
- maximum bridge duration;
- monthly runtime and synthetic-probe cost ceilings;
- PostgreSQL provider and region;
- durable queue implementation;
- external synthetic monitoring provider;
- tenant, retention, deletion, and customer-data policy details;
- Edge Runtime authentication mechanism;
- public-sale legal and commercial terms.

## Decision Discipline

An accepted decision is not implementation evidence.

Each implementation must record:

- repository and exact commit;
- tests and commands;
- security review where applicable;
- deployment and rollback evidence;
- production verification where applicable;
- ledger or ADR update.
