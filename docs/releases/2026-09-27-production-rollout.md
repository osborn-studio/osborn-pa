# PA Production Rollout (2026-09-27)

Owner-authorized release (lifts the production HOLD for this rollout). Ships `main` at `a96ebda` (merge of #78, bridge canonical body) and the 9 pending Supabase migrations.

## Before
- Production app: `tidecalendar-lyvbk5zhz` (`fa139ad`, merge of #72).
- Production database: 52 migrations, last `20260924150000` (the first eight September-23/24 migrations had already been applied by the previous release).

## Release Gates
| Gate | Evidence | Result |
|---|---|---|
| Backup | `pg_dump` custom archive of all nine application schemas (`public`, `app_state_fence_private`, `brain_machine_private`, `brain_reading_private`, `knowledge_digest_private`, `knowledge_fence_private`, `knowledge_goal_private`, `knowledge_translation_private`, `pa_lh_private`) + `supabase_migrations`: 24.6 MB, 95 tables with data | Passed |
| Rehearsal | Disposable local PG17 restored from the backup; 9 migrations applied in order, one transaction each; RLS on 71/71 public tables | Passed |
| CI | Monorepo Health and Knowledge Reader Validation green on `a96ebda` | Passed |
| Preview build | `tidecalendar-g3mnderfg` (Vercel preview of `a96ebda`) Ready | Passed |
| Running-build safety | RLS/ACL changes only close `mac_command_queue` and `sync_log` (server-side service-role writers) and new private objects | Reviewed |

## Migrations Applied
`20260924220000_brain_jev_grants` → `20260924230000_materializer_device_grants` → `20260925010000_brain_feedback_pending` → `20260925120000_brain_reading_actions` → `20260925130000_jev_grant_rls` → `20260925140000_brain_daily_actions` → `20260925150000_article_personal_notes` → `20260925230000_legacy_public_tables_rls` → `20260926090000_pa_bridge_canonical_body`. Local and remote histories match afterwards.

## Production Evidence
- Deployment `tidecalendar-45ukx8psq`, aliased to `humaner.me`.
- `/login` 200; `/` 307 to login; `/api/clipper-safari-health` `ok:true`; `/api/knowledge-list` and `/api/brain-today` 401; `POST /api/knowledge-save` without token 401; `/api/knowledge-bridge` 403; no 5xx in the initial log scan.
- Backups local and owner-only (`_release-backups/osbornpa/2026-09-27/`), not uploaded.

## Rollback
- Application: `vercel rollback https://tidecalendar-lyvbk5zhz-gilosbornhellos-projects.vercel.app`.
- Database: migrations are additive or tighten access on objects the previous build does not read; `supabase/rollbacks/20260925230000_legacy_public_tables_rls.sql` reverses the only change to pre-existing tables. Restore the archive only as a last resort.

## Open
- A single-releaser procedure for PA is still undefined; this rollout was a one-off owner authorization.
