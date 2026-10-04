#!/usr/bin/env bash
set -euo pipefail
repo_root=$(git rev-parse --show-toplevel)
pg_bin=${PA_TEST_PG_BIN:-}
if [[ -z "$pg_bin" ]]; then
 if command -v pg_config >/dev/null 2>&1; then pg_bin=$(pg_config --bindir); fi
 if [[ ! -x "$pg_bin/postgres" ]]; then pg_bin=/opt/homebrew/opt/postgresql@17/bin; fi
fi
# Reject ambient DB configuration; this harness owns a socket-only temporary cluster.
for name in $(compgen -e); do case "$name" in PG*|SUPABASE*|DATABASE_URL) echo 'Refusing inherited database configuration' >&2; exit 1;; esac; done
run_dir=$(mktemp -d /tmp/pa-revocation.XXXXXX)
echo "Owned temporary PA database: $run_dir" >&2
cleanup() {
 original_status=$?
 if [[ -f "$run_dir/data/postmaster.pid" ]]; then
  if ! "$pg_bin/pg_ctl" -D "$run_dir/data" -m fast -w stop >/dev/null 2>&1; then
   "$pg_bin/pg_ctl" -D "$run_dir/data" -m immediate -w stop >/dev/null 2>&1 || { echo "Cleanup failed; retained $run_dir" >&2; exit 1; }
  fi
 fi
 return "$original_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$run_dir/socket"
"$pg_bin/initdb" -D "$run_dir/data" -A trust --no-locale > "$run_dir/init.log"
"$pg_bin/pg_ctl" -D "$run_dir/data" -l "$run_dir/server.log" -o "-k $run_dir/socket -h '' -p 55439" -w start >/dev/null
psql_cmd=("$pg_bin/psql" -X -h "$run_dir/socket" -p 55439 -d postgres -v ON_ERROR_STOP=1)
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

"${psql_cmd[@]}" -f "$repo_root/supabase/migrations/20260922120000_pa_reader_bridge.sql" > "$run_dir/reader.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/revocation/candidate-producer.sql" > "$run_dir/schema.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/revocation/producer-test.sql" > "$run_dir/tests.log"
python3 -I "$repo_root/apps/web/scripts/revocation/concurrency-test.py" "$pg_bin/psql" "$run_dir/socket" > "$run_dir/concurrency.log"
"${psql_cmd[@]}" -Atc "select pa_revocation_candidate.page('11111111-1111-4111-8111-111111111111',null,0,100)" > "$run_dir/page.json"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/revocation/candidate-reader.sql" > "$run_dir/reader-schema.log"
python3 -I "$repo_root/apps/web/scripts/revocation/reader-test.py" "$pg_bin/psql" "$run_dir/socket" > "$run_dir/reader-test.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/revocation/candidate-export.sql" > "$run_dir/export-schema.log"
"${psql_cmd[@]}" -f "$repo_root/apps/web/scripts/revocation/export-test.sql" > "$run_dir/export-test.log"
"${psql_cmd[@]}" -qAt -f "$repo_root/apps/web/scripts/revocation/export-wire-fixture.sql" > "$run_dir/export-wire.json"
echo "PASS: candidate producer snapshots, atomic sequence, rollback, replay, withdrawal, pagination and scoped reader. Evidence: $run_dir"
