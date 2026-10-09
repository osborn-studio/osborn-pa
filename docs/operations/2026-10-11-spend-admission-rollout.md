# Spend admission rollout (P0-d, migration 20261011110000)

Design: `docs/superpowers/specs/2026-10-09-second-user-design.md` §3.5 / I8. From this deploy on, every
paid model call (text tasks and embeddings) reserves an upper bound on the calling user's meter before
the provider is contacted. The runtime **fails closed per call** when it cannot do that:

| Missing | Runtime answer | Who is affected |
|---|---|---|
| `price.input` / `price.output` on an enabled model a task uses | `SPEND_BOUND_UNAVAILABLE` (503) — no safe upper bound, the provider is not called | every user of that task, the owner included |
| `user_spend_limit` rows (`llm_text`, `embedding`) for a user | `SPEND_LIMIT_MISSING` (403) — no limit row means refuse, never unlimited | that user (grain jobs for them are skipped by the claim) |

The migration itself is structural (usage attribution column, RPC replacements, defer function) and
applies to a fresh database. The two preconditions above are therefore checked **outside** the
migration, by a read-only script, so that a deploy never silently cuts the owner off. Deploying before
running it would block owner LLM calls — that is why the check exists.

## Operator order

1. **Set prices** for every enabled model that any task uses in `/settings/llm` (seed prices are
   `null`). Prices are micro-CNY per million tokens.
2. **Check limits**: every user with a `feature_grant` needs `llm_text` and `embedding` rows in
   `user_spend_limit` (`admin_set_spend_limit`). The owner's rows were seeded by migration
   `20261010110000_user_spend`.
3. **Run the precondition check against production, read-only** (libpq environment, nothing printed
   about the connection; output names only model ids, task names and user counts):
   ```sh
   PGHOST=... PGPORT=... PGDATABASE=... PGUSER=... PGPASSWORD=... \
     node apps/web/scripts/check-spend-preconditions.mjs
   ```
   Exit 0 = proceed. Exit 1 = fix the printed problems (`LLM_MODEL_PRICES_REQUIRED`,
   `SPEND_LIMIT_ROWS_REQUIRED`) and re-run. Exit 2 = the check could not run (prerequisite
   migrations missing or no database access).
4. **Apply** `supabase/migrations/20261011110000_llm_usage_user.sql` (rollback:
   `supabase/rollbacks/20261011110000_llm_usage_user.sql`).
5. **Deploy.** No environment changes; `KNOWLEDGE_GRAIN_USER_DAILY_CAP` (default 200) is optional.

## After the deploy

- `llm_private.usage.user_id` attributes every usage row; the settings page per-user view is a
  follow-up.
- Grain jobs: claims skip users whose quota is exhausted; a quota refusal mid-job defers the article
  to the next UTC day without counting an attempt (`error_code = SPEND_LIMIT` on the job row).
- Reader search reports `search.semantic_quota` when the embedding quota is used up; `/api/knowledge/search`
  answers 429 `今日额度已用完`.
- Streams (translation) keep their reservation until a reconciliation pass settles them; such rows
  stay `reserved` in `user_spend_ledger`.
