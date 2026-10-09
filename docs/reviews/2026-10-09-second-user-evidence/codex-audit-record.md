# Codex audit record — second-user design (2026-10-09)

Document audited: `docs/superpowers/specs/2026-10-09-second-user-design.md`.
Auditor: Codex CLI 0.160.1, `codex exec`, model `gpt-6-astra`, reasoning effort `medium`, sandbox read-only, run from the PA checkout at `origin/main b1f3bd3b` so claims about this repo could be checked against code. Claims about osborn-brain and ima-to-obsidian were taken as given.
Rule: revise and re-run until a round reports no P1 and no P2. Every code citation in a finding was verified by hand before the fix was written.

| Round | Result | Main findings fixed in the next version |
|---|---|---|
| 1 | 6 P1, 10 P2 | inbox is a global Redis/Notion queue; legacy save writes A's vault and `articles_queue` dequeues globally; digest goes to global `TELEGRAM_CHAT_ID`; distributed `INBOX_TOKEN` cannot be recalled; protocol `/2` incomplete and conflated with the artifact recipe; membership ≠ tenant binding; token issuance/privileges; paid paths without per-user admission; isolation test misses the trust boundary; materializer single-owner; default-drop ordering; invitation flow; actor/tenant conflation; "clear" is not deletion; backed-up keys defeat erasure; production evidence missing |
| 2 | 3 P1, 3 P2, 7 partial | browser caches leak across accounts; a row trigger cannot distinguish explicit from default `user_id`; deletion blocked by immutability triggers and `pa_*` tables; `INTEGRATION_TOKEN` downgrade breaks its consumers; Telegram binding self-assertable; owner's `profiles.role` is `user` (no admin bootstrap) |
| 3 | 2 P1, 3 P2, 1 P3 | legacy browser cleanup could destroy unsynced outbox mutations; `calendar_feed` token would read A's Notion calendar; per-attempt reservation vs idempotent key; `embedBatch` bypasses admission; Telegram `/link` dispatch order; trigger count overstated |
| 4 | 5 P2 | workspace eligibility must be enforced at the DB boundary; RPC test must separate authenticated denial from privileged execution with A's object ids; `feedback_receipt` ownership path; `policy_operation` needs target `user_id`; auto-shift/notify/auto-gantt use `CRON_SECRET` |
| 5 | 3 P2 | reservation must be an upper bound with settlement rules; deletion must fence and drain grain workers; identity source naming conflict |
| 6 | 2 P2, 1 P3 | reservation serialization needs one stable lock per user/meter/window; token display vs one-time plaintext issuance; stale acknowledgement count |
| 7 | 2 P2 | Phase 1 search lacked an `llm_text` allowance; lease invalidation violated the grain job CHECK constraint |
| 8 | 1 P1, 1 P2 | B could insert a grain referencing A's article and search would join A's metadata; quota exhaustion made grain jobs terminal |
| 9 | 2 P1, 1 P2 | Discord/Feishu adapters act as A for any sender; Telegram allowlist fails open; RPC inventory must include SECURITY INVOKER functions |
| 10 | 1 P1 | Telegram authorizes the chat, not the sender; owner operations in groups |
| 11 | 1 P2 | Telegram forwards `INBOX_TOKEN` to `/api/understand`, which uses privileged auth |
| 12 | 1 P2 | A's `user_spend_limit` rows had no bootstrap before enforcement |
| 13 | 1 P2 | A's `feature_grant` rows had no bootstrap before grant-based authorization |
| 14 | **no P1, no P2** | — |

Final document version: v14. Production evidence used by the audit: `production-catalog.txt` in this directory (read-only catalog export; counts and names only).
