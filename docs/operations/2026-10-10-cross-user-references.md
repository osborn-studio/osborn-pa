# Cross-user reference constraints (P0-a4)

Migration `supabase/migrations/20261010130000_cross_user_references.sql`; rollback `supabase/rollbacks/20261010130000_cross_user_references.sql`; test `apps/web/scripts/test-cross-user-references-db.mjs`. Design: `docs/superpowers/specs/2026-10-09-second-user-design.md` §3.1 ("跨用户引用的数据库约束", "服务端查询的双重过滤").

Rule: a child row that carries `user_id` may only reference a parent row owned by the same user. RLS policies look only at the child's `user_id`, and the service role bypasses RLS, so ownership of the referenced row has to be enforced by the schema itself.

## What leaked

With a B-owned `grain` row pointing at A's `content_item` (insertable today: the grain policy checks `grain.user_id` only and the single-column FK does not check ownership), `public.search_grains` and `public.search_grains_vector` (defined in `20261008100000_knowledge_grain_jobs.sql`, SECURITY INVOKER, called by `apps/web/app/api/lib/knowledge/search.js` with the service role) returned A's `title_norm`, `url_norm` and `canonical_id` for `p_user_id = B`: they joined `content_item` on `id` alone. Reproduced by the test against the pre-P0-a4 functions.

`knowledge_search`, `knowledge_semantic_search`, `knowledge_briefing_sources`, `knowledge_activity` and `knowledge_collected_on` already filter every joined `user_id` table by `p_user`; the test asserts (before and after the migration) that none of A's saved id, item id, canonical id, title, URL or body token appears in their output for `p_user = B`. They are not redefined.

## Inventory

Produced with `pg_constraint` on a local database with every migration applied (`apps/web/scripts/bridge/local-schema.mjs` chain): every foreign key whose child and parent tables both carry `user_id`, plus reference columns that have no foreign key at all (`*_id` columns named after a `user_id` table).

### Already owner-safe before this migration (composite FK includes `user_id`; unchanged)

`articles_queue → content_item / knowledge_content_revision`, `content_item.current_revision_id → knowledge_content_revision`, `knowledge_content_revision → content_item`, `knowledge_rule_score → knowledge_content_revision`, `knowledge_capture_receipt → content_item`, `knowledge_collection_event → knowledge_capture_receipt`, `knowledge_identity_alias → content_item`, `knowledge_reader_state → content_item / knowledge_content_revision (progress)`, `knowledge_reader_event → content_item`, `knowledge_value_feedback → content_item / knowledge_content_revision`, `knowledge_grain_job → content_item`, `knowledge_job → content_item / knowledge_content_revision (revision_id)`, `knowledge_goal_receipt → content_item`, `knowledge_legacy_import → content_item`, `knowledge_legacy_reader_receipt → content_item`, `knowledge_digest_artifact`, `knowledge_digest_private.claim`, `knowledge_materialization_receipt`, `knowledge_translation_artifact` (→ revision), `knowledge_source_month → knowledge_source_policy`, `knowledge_source_reservation → knowledge_source_month`, `goal_event_links → calendar_events / goals` (owner FKs from life completion), `life_completion_commands → calendar_events / goals`, `pa_brain_delivery → pa_bridge_outbox`, `pa_lh_private.decision → generation`, `pa_lh_private.* → account`.

### Constrained by a new composite owner FK `(user_id, <ref>) REFERENCES parent(user_id, id)` (18)

The existing single-column FK stays; the new one mirrors its `ON DELETE` action. Constraint names start with `xuser_`.

| Child | Reference | Parent | ON DELETE |
|---|---|---|---|
| `public.grain` | `content_item_id` | `public.content_item` | CASCADE |
| `public.source_asset` | `content_item_id` | `public.content_item` | CASCADE |
| `public.pa_source_version` | `content_item_id` | `public.content_item` | NO ACTION |
| `public.pa_source_version` | `supersedes_version_id` | `public.pa_source_version(version_id)` | NO ACTION |
| `public.pa_source_link` | `content_item_id` | `public.content_item` | NO ACTION |
| `public.pa_source_link` | `saved_url_id` | `public.saved_urls` | CASCADE |
| `public.pa_source_link` | `version_id` | `public.pa_source_version(version_id)` | NO ACTION |
| `public.knowledge_action_links` | `knowledge_id` | `public.saved_urls` | CASCADE |
| `public.knowledge_reading_outcome` | `saved_id` | `public.saved_urls` | CASCADE |
| `article_personal_private.note` | `saved_id` | `public.saved_urls` | CASCADE |
| `brain_machine_private.authorization_request` | `job_id` | `brain_machine_private.job` | NO ACTION |
| `brain_machine_private.claim` | `job_id` | `brain_machine_private.job` | NO ACTION |
| `brain_machine_private.feedback` | `job_id` | `brain_machine_private.job` | NO ACTION |
| `brain_machine_private.jev_grant` | `job_id` | `brain_machine_private.job` | NO ACTION |
| `public.goal_task_links` | `goal_id` | `public.goals` | CASCADE |
| `public.goal_task_links` | `task_id` | `public.tasks` | CASCADE |
| `public.knowledge_job` | `extract_published_revision_id` | `public.knowledge_content_revision` | NO ACTION |
| `public.knowledge_job` | `score_result_id` | `public.knowledge_rule_score` | NO ACTION |

Unique owner indexes added for the parents that lacked one: `uq_saved_urls_user_id (user_id, id)`, `uq_pa_source_version_user_id (user_id, version_id)`, `brain_machine_private.uq_brain_machine_job_user_id (user_id, id)`, `uq_tasks_user_id (user_id, id)`, `uq_knowledge_rule_score_user_id (user_id, id)`. `content_item`, `goals` and `knowledge_content_revision` already had one.

### Constrained by the owner-assertion trigger `public.assert_same_owner()` (11)

For references that have no foreign key today (a dangling id stays allowed; a parent owned by another user raises `CROSS_USER_REFERENCE`, SQLSTATE 23503) and for the `goals` self-reference, whose `ON DELETE SET NULL` cannot be mirrored by a composite FK without nulling `user_id`. Trigger names: `assert_same_owner_<column>` on the child; fires `BEFORE INSERT OR UPDATE OF <column>, user_id`. The function is SECURITY DEFINER so a parent hidden by RLS from the caller is still seen as a foreign parent, not as "no parent".

| Child | Reference | Parent |
|---|---|---|
| `public.goals` | `parent_goal_id` | `public.goals` |
| `public.content_item` | `saved_url_id` | `public.saved_urls` |
| `brain_machine_private.job` | `saved_id` | `public.saved_urls` |
| `public.grain` | `revision_id` | `public.knowledge_content_revision` |
| `public.knowledge_grain_job` | `revision_id` | `public.knowledge_content_revision` |
| `public.knowledge_grain_attempt` | `item_id` | `public.content_item` |
| `public.knowledge_grain_attempt` | `revision_id` | `public.knowledge_content_revision` |
| `public.knowledge_legacy_import` | `saved_url_id` | `public.saved_urls` |
| `public.knowledge_legacy_reader_receipt` | `saved_url_id` | `public.saved_urls` |
| `public.knowledge_goal_receipt` | `saved_url_id` | `public.saved_urls` |
| `public.knowledge_reader_state` | `legacy_status_saved_id` | `public.saved_urls` |

### Not constrained here

- `public.pa_brain_result.revision_id`: the target table is not declared by the schema (bridge pack keyed by revision); left for the bridge owner to classify.
- `*.event_id` columns (`article_personal_private.note`, `brain_machine_private.feedback`, `pa_lh_private.feedback_state`, `pa_bridge_outbox`, `pa_bridge_rejection`): client event identifiers, not references to a `user_id` table.
- `brain_reading_private`, `llm_private`, `knowledge_fence_private` and other single-table or operator-scoped tables: no child/parent `user_id` pair.

## Deploy

The migration refuses to apply (`CROSS_USER_REFERENCE_PRECHECK`) when any child row's `user_id` differs from its parent's. Before `supabase db push`, run the pre-check **read-only** against production and stop and report if any count is non-zero (do not "fix" rows in place without an owner decision: a non-zero count means a legitimate cross-user pattern exists or data was corrupted).

```sql
-- Every count must be 0. Same pairs and join keys as the migration's pre-check.
SELECT 'grain.content_item_id' AS pair, count(*) FROM public.grain c JOIN public.content_item p ON p.id = c.content_item_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'source_asset.content_item_id', count(*) FROM public.source_asset c JOIN public.content_item p ON p.id = c.content_item_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'pa_source_version.content_item_id', count(*) FROM public.pa_source_version c JOIN public.content_item p ON p.id = c.content_item_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'pa_source_version.supersedes_version_id', count(*) FROM public.pa_source_version c JOIN public.pa_source_version p ON p.version_id = c.supersedes_version_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'pa_source_link.content_item_id', count(*) FROM public.pa_source_link c JOIN public.content_item p ON p.id = c.content_item_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'pa_source_link.saved_url_id', count(*) FROM public.pa_source_link c JOIN public.saved_urls p ON p.id = c.saved_url_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'pa_source_link.version_id', count(*) FROM public.pa_source_link c JOIN public.pa_source_version p ON p.version_id = c.version_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_action_links.knowledge_id', count(*) FROM public.knowledge_action_links c JOIN public.saved_urls p ON p.id = c.knowledge_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_reading_outcome.saved_id', count(*) FROM public.knowledge_reading_outcome c JOIN public.saved_urls p ON p.id = c.saved_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'article_personal_private.note.saved_id', count(*) FROM article_personal_private.note c JOIN public.saved_urls p ON p.id = c.saved_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'brain_machine_private.authorization_request.job_id', count(*) FROM brain_machine_private.authorization_request c JOIN brain_machine_private.job p ON p.id = c.job_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'brain_machine_private.claim.job_id', count(*) FROM brain_machine_private.claim c JOIN brain_machine_private.job p ON p.id = c.job_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'brain_machine_private.feedback.job_id', count(*) FROM brain_machine_private.feedback c JOIN brain_machine_private.job p ON p.id = c.job_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'brain_machine_private.jev_grant.job_id', count(*) FROM brain_machine_private.jev_grant c JOIN brain_machine_private.job p ON p.id = c.job_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'goal_task_links.goal_id', count(*) FROM public.goal_task_links c JOIN public.goals p ON p.id = c.goal_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'goal_task_links.task_id', count(*) FROM public.goal_task_links c JOIN public.tasks p ON p.id = c.task_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_job.extract_published_revision_id', count(*) FROM public.knowledge_job c JOIN public.knowledge_content_revision p ON p.id = c.extract_published_revision_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_job.score_result_id', count(*) FROM public.knowledge_job c JOIN public.knowledge_rule_score p ON p.id = c.score_result_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'goals.parent_goal_id', count(*) FROM public.goals c JOIN public.goals p ON p.id = c.parent_goal_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'content_item.saved_url_id', count(*) FROM public.content_item c JOIN public.saved_urls p ON p.id = c.saved_url_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'brain_machine_private.job.saved_id', count(*) FROM brain_machine_private.job c JOIN public.saved_urls p ON p.id = c.saved_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'grain.revision_id', count(*) FROM public.grain c JOIN public.knowledge_content_revision p ON p.id = c.revision_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_grain_job.revision_id', count(*) FROM public.knowledge_grain_job c JOIN public.knowledge_content_revision p ON p.id = c.revision_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_grain_attempt.item_id', count(*) FROM public.knowledge_grain_attempt c JOIN public.content_item p ON p.id = c.item_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_grain_attempt.revision_id', count(*) FROM public.knowledge_grain_attempt c JOIN public.knowledge_content_revision p ON p.id = c.revision_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_legacy_import.saved_url_id', count(*) FROM public.knowledge_legacy_import c JOIN public.saved_urls p ON p.id = c.saved_url_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_legacy_reader_receipt.saved_url_id', count(*) FROM public.knowledge_legacy_reader_receipt c JOIN public.saved_urls p ON p.id = c.saved_url_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_goal_receipt.saved_url_id', count(*) FROM public.knowledge_goal_receipt c JOIN public.saved_urls p ON p.id = c.saved_url_id WHERE c.user_id <> p.user_id
UNION ALL SELECT 'knowledge_reader_state.legacy_status_saved_id', count(*) FROM public.knowledge_reader_state c JOIN public.saved_urls p ON p.id = c.legacy_status_saved_id WHERE c.user_id <> p.user_id
ORDER BY 2 DESC, 1;
```

Then:

1. Apply `20261010130000_cross_user_references.sql` (`supabase db push`). It adds the unique indexes and FKs with validation in one transaction; on a personal-scale database this is seconds. A `CROSS_USER_REFERENCE_PRECHECK` error means the read-only pre-check was skipped or data changed: stop and report.
2. Deploy the application. No environment or client changes; RPC signatures and result shapes are unchanged (`search_grains` / `search_grains_vector` only gain `c.user_id = p_user_id`).
3. Rollback, if needed: `supabase/rollbacks/20261010130000_cross_user_references.sql` drops only the `xuser_*` FKs, `assert_same_owner_*` triggers, the function, the five new indexes, and restores the two function bodies.

Writes that now fail with `CROSS_USER_REFERENCE` or an `xuser_*` FK violation are cross-user references by a caller; they are bugs in the caller, never something to work around by dropping the constraint.
