#!/usr/bin/env bash
# Always creates a disposable LOCAL database. Never reads SUPABASE_DB_URL/.env.
set -euo pipefail
repo_root=$(git rev-parse --show-toplevel)
cmp "$repo_root/apps/web/scripts/migrations/0026-pa-bridge.sql" "$repo_root/supabase/migrations/20260922090000_pa_bridge.sql"
pg_bin=${PA_TEST_PG_BIN:-$(pg_config --bindir)}
if [[ ! -x "$pg_bin/postgres" && -z "${PA_TEST_PG_BIN:-}" && -x /opt/homebrew/opt/postgresql@17/bin/postgres ]]; then pg_bin=/opt/homebrew/opt/postgresql@17/bin; fi
run_dir=$(mktemp -d /tmp/pa-s1-pg.XXXXXX)
cleanup() { "$pg_bin/pg_ctl" -D "$run_dir/data" stop -m fast >/dev/null 2>&1 || true; }
trap cleanup EXIT
mkdir "$run_dir/socket"
"$pg_bin/initdb" -D "$run_dir/data" -A trust --no-locale > "$run_dir/init.log"
"$pg_bin/pg_ctl" -D "$run_dir/data" -l "$run_dir/server.log" -o "-k $run_dir/socket -h '' -p 55439" start > /dev/null
psql_cmd=("$pg_bin/psql" -h "$run_dir/socket" -p 55439 -d postgres -v ON_ERROR_STOP=1)
"${psql_cmd[@]}" > "$run_dir/bootstrap.log" <<'SQL'
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
create table public.saved_urls(id uuid primary key, user_id uuid references auth.users(id), title text, content text, url text, read_at timestamptz, starred_at timestamptz, archived_at timestamptz);
SQL
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/migrations/0020-knowledge-canonical-tables.sql" > "$run_dir/0020.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/migrations/0021-knowledge-grains.sql" > "$run_dir/0021.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/migrations/0024-workspaces.sql" > "$run_dir/0024.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/migrations/0026-pa-bridge.sql" > "$run_dir/0026.log"
if [[ "${PA_TEST_S3:-}" == "1" ]]; then
 cmp "$repo_root/apps/web/scripts/migrations/0027-pa-reader-bridge.sql" "$repo_root/supabase/migrations/20260922120000_pa_reader_bridge.sql"
 "${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/migrations/0027-pa-reader-bridge.sql" > "$run_dir/0027.log"
fi
"${psql_cmd[@]}" -c "grant execute on function public.pa_bridge_scope_move_guard() to anon, authenticated" > "$run_dir/legacy-trigger-acl.log"
"${psql_cmd[@]}" -f "$repo_root/supabase/migrations/20260924140000_pa_bridge_trigger_acl.sql" > "$run_dir/trigger-acl-migration.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/bridge/postgres-test.sql" > "$run_dir/transactions.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/bridge/trigger-acl-test.sql" > "$run_dir/trigger-acl-test.log"
"${psql_cmd[@]}" -Atc "select payload from s1_export_fixture" > "$run_dir/export-snapshot.json"
"${psql_cmd[@]}" -Atc "select row_to_json(v) from pa_source_version v order by ingested_at desc limit 1" > "$run_dir/persisted-version.json"
"${psql_cmd[@]}" -Atc "select json_agg(envelope order by producer_sequence) from pa_bridge_outbox" > "$run_dir/events.json"
# Concurrent duplicate requests serialize to one event, even with independent sessions.
concurrent_sql="select pa_bridge_event('11111111-1111-4111-8111-111111111111','44444444-4444-4444-8444-444444444444','ffffffff-ffff-4fff-8fff-ffffffffffff','knowledge.starred',7)"
"${psql_cmd[@]}" -Atc "$concurrent_sql" > "$run_dir/concurrent-a.json" &
first_pid=$!
"${psql_cmd[@]}" -Atc "$concurrent_sql" > "$run_dir/concurrent-b.json" &
second_pid=$!
wait "$first_pid"; wait "$second_pid"
"${psql_cmd[@]}" -Atc "select count(*)=1 from pa_bridge_outbox where event_id='ffffffff-ffff-4fff-8fff-ffffffffffff'" | grep -qx t
node "$repo_root/apps/web/scripts/bridge/verify-postgres.mjs" "$run_dir"
if [[ "${PA_TEST_S3:-}" == "1" ]]; then
 node "$repo_root/apps/web/scripts/bridge/test-reader-jsonb.mjs" "$pg_bin/psql" "$run_dir/socket" > "$run_dir/reader-jsonb.log"
 "${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/bridge/reader-postgres-test.sql" > "$run_dir/reader-transactions.log"
 "${psql_cmd[@]}" -Atc "select json_agg(envelope order by producer_sequence) from pa_bridge_outbox where user_id='66666666-6666-4666-8666-666666666666' and producer_sequence<=5" > "$run_dir/reader-events.json"
 "${psql_cmd[@]}" -Atc "select row_to_json(v) from pa_source_version v where user_id='66666666-6666-4666-8666-666666666666'" > "$run_dir/reader-source.json"
 if [[ -n "${PA_TEST_BRAIN_ROOT:-}" ]]; then bun --no-env-file "$repo_root/apps/web/scripts/bridge/test-brain-consumer.mjs" "$PA_TEST_BRAIN_ROOT" "$run_dir"; fi
 "${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/migrations/0027-pa-reader-bridge.rollback.sql" > "$run_dir/reader-rollback.log"
fi
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/migrations/0026-pa-bridge.rollback.sql" > "$run_dir/rollback.log"
"${psql_cmd[@]}" -Atc "select not has_function_privilege('service_role','public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz)','EXECUTE')" | grep -qx t
printf 'PASS: PostgreSQL integration, standalone source pack, rollback. Evidence: %s\n' "$run_dir"
