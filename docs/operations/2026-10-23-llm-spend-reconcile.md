# LLM spend reconciliation (W4)

Spec: `docs/superpowers/specs/2026-10-23-llm-spend-reconcile-design.md`. This is the reconciliation pass that
`2026-10-11-spend-admission-rollout.md` says streams and failed settlements wait for.

## What runs

`GET /api/llm-spend-reconcile` (Vercel cron, daily 03:25 UTC, `CRON_SECRET`) calls `llm_spend_reconcile_users()` and then
`llm_spend_reconcile(p_user)` per user, for the `llm_text` and `embedding` meters only (`brain_analysis` belongs to
`/api/brain-spend-reconcile`). Per outstanding reservation, evidence is `llm_private.usage` with
`call_id = request_id` and `attempt = attempt_no - 1`:

| Evidence | Action | Counter |
|---|---|---|
| a priced usage row (one distinct cost) | settle at that cost | `settled`, `settled_micro_cny` |
| only auth / bad_request rows without cost | release | `released` |
| no usage row, older than 24 h | release (a fee waiver) | `released_unevidenced`, `released_unevidenced_micro_cny` |
| no usage row, younger than 24 h | keep | `young` |
| other usage without a cost (timeouts, 5xx, ...) | keep, forever | `unknown`, `unknown_oldest_hours` |
| two different priced costs | keep | `ambiguous` |
| usage of another user / task | keep | `mismatch` |

The response and the log carry counts only. `LLM_SPEND_RECONCILE=off` disables the route. At most 1000 reservations are
changed per user per run (`truncated: true` when more remain).

## Deploy order

1. Deploy the code first (`embed.js` now uses one id for the reservation and the usage row; harmless on its own).
2. Apply `supabase/migrations/20261023120000_llm_spend_reconcile.sql` (rollback in `supabase/rollbacks/`). It adds the
   `usage(call_id, attempt)` index, redefines `llm_usage_retention()` (usage rows that still back a `reserved` ledger row
   are kept) and installs the two functions behind the deletion hold.

Embedding reservations created before step 1 cannot be joined to their usage rows; if they are still `reserved` they are
released as unevidenced after 24 h. `released` never lowers `used`: it only drops the in-flight hold.

## What to watch

- `released_unevidenced_micro_cny`: the reservation amounts waived without any usage trace. A high or growing value means
  processes are dying between the provider call and the usage write.
- `unknown` / `unknown_oldest_hours`: ambiguous failures the client kept on purpose. For a `total` window they hold budget
  until an operator calls `spend_release`; `day` windows ignore earlier days.
- `failed` should stay 0 (it means `spend_settle` / `spend_release` refused after the row was locked).
