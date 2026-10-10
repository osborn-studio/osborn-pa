# Codex plan audit record — P6-a account deletion (2026-10-10)

Plan audited: `docs/superpowers/plans/2026-10-10-second-user-p6a.md`.
Auditor: Codex CLI, `codex exec`, model `gpt-6-astra`, reasoning effort `medium`, sandbox read-only, run from the P6-a worktree at `origin/main 1576fb78` so every claim could be checked against migrations and code.
Rule: revise and re-run until a round reports no P1 and no P2. Every cited file:line was checked before the fix was written.

| Round | Result | Main fixes in the next revision |
|---|---|---|
| 1 | 4 P1, 4 P2 | caller-executable zero-argument predicates; independent drain floor + late usage drop + final sweep; credential issuance serialization; persisted ledger intent; extraction/scoring/coverage workers; harness auth/PostgREST changes; split fixtures; transitive ownership inventory |
| 2 | 2 P1, 4 P2 | policy-table guards in the channel; `knowledge_job` → cancelled; pre-sweep inside auth deletion; admin grant/principal writers fenced; all principal scopes cleaned; credential paths documented as 401 |
| 3 | 2 P1, 2 P2 | consistent lock order; UUID ledger operation id; finite `banned_until`; status RPC for resume |
| 4 | 1 P1, 2 P2, 1 P3 | Brain enrollment from durable evidence (audit history); audit payload redaction; deferred-FK cycle handling |
| 5 | 2 P2 | self-referencing tables; real Auth column types (`refresh_tokens.user_id` varchar) |
| 6 | 1 P2, 1 P3 | separate late-write fixtures per sweep; privileged fixture sets `step` |
| 7 | 1 P2 | materializer device grants and other credential tables revoked; service RPC hold |
| 8 | 2 P2 | generic service-path fence (all user-parameter RPCs) with shared/exclusive lock |
| 9 | 1 P1, 3 P2 | INVOKER functions; begin-exclusive/others-shared lock modes; device access lock order; `p_actor` |
| 10–11 | 2 P2 | tenant-scope holds in principal registration; INVOKER wrappers keep caller rights, inner in unexposed schema |
| 12 | 2 P2, 1 P3 | worker completions hold first; repeatable wrapping; registry entries |
| 13 | 1 P1, 1 P2 | invoker-callable hold; job-id completion wrappers |
| 14 | 2 P2 | single hold that never leaks deletion state to unauthorized callers; wrapper metadata table |
| 15 | 1 P2, 1 P3 | begin rejects workspace relationships; audit event name |
| 16 | **no P1, no P2** | — |

## Code review (`codex review --base origin/main`, gpt-6-astra, medium)

| Round | Result | Fix |
|---|---|---|
| 1 | 2 P2 | begin retires queued as well as leased grain jobs (a claim racing begin can no longer leave a stuck lease) and the drain ignores expired leases; orchestrator drain polling is bounded by time, not by the transition counter |
| 2 | **no findings** | — |

Found by the trust-boundary gate during implementation (not by review): wrappers inherited Supabase's default EXECUTE grants to anon/authenticated; fixed by revoking all three API roles and re-granting exactly the original set, now part of the wrapper pair validation.
