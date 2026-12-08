#!/usr/bin/env bash
# Start the product's cloud half locally, isolated (run it inside the no-network namespace; session.sh does):
#   1. PostgreSQL 17 + pgvector (own data dir under $RUN_DIR, 127.0.0.1:55439, trust auth, loopback only)
#   2. serve.mjs: a database from the repo's real migration chain, the repo's two synthetic users, PostgREST on it
#      and the repo's synthetic GoTrue (the trust-boundary stand-in)
#   3. `next build` with the stand-in's URL / keys baked in (NEXT_PUBLIC_* are compile-time), then `next start`
# Per-run secrets (JWT keys of the stand-in) live in $RUN_DIR/stack.json (0600) and are never printed.
set -euo pipefail
source "$(dirname "$0")/env.sh"
alive() { [[ -f "$RUN_DIR/web.pid" ]] && kill -0 "$(cat "$RUN_DIR/web.pid")" 2>/dev/null; }
if alive; then echo "already running $BASE_URL"; exit 0; fi
for p in "$VERIFY_PORT" "$PG_PORT"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then echo "port $p is owned by someone else (the repo's harnesses pin $PG_PORT); set VERIFY_PORT or stop it" >&2; exit 2; fi
done
[[ -x "$PG_BIN/postgres" && -x "$BIN_DIR/postgrest" && -d "$REPO_ROOT/node_modules/next" ]] || { echo "run setup.sh first" >&2; exit 1; }
rm -rf "$RUN_DIR"; mkdir -p "$RUN_DIR" "$LOG_DIR" "$EVIDENCE_ROOT"; chmod 700 "$RUN_DIR"
TZ=UTC "$PG_BIN/initdb" -D "$RUN_DIR/pg" -A trust -E UTF8 --locale=C.UTF-8 >"$LOG_DIR/initdb.log" 2>&1 || { echo "initdb failed; see $LOG_DIR/initdb.log" >&2; exit 1; }
TZ=UTC "$PG_BIN/pg_ctl" -D "$RUN_DIR/pg" -w -t 60 -l "$LOG_DIR/postgres.log" -o "-k $RUN_DIR -h 127.0.0.1 -p $PG_PORT" start >/dev/null || { echo "postgres did not start; see $LOG_DIR/postgres.log" >&2; exit 1; }
echo "postgres up on 127.0.0.1:$PG_PORT (own data dir)"
cd "$REPO_ROOT"
env -i PATH="$CHILD_PATH" HOME="$HOME" VERIFY_REPO="$REPO_ROOT" VERIFY_STACK_FILE="$STACK_FILE" POSTGREST_BIN="$BIN_DIR/postgrest" \
  setsid node "$SKILL_DIR/scripts/serve.mjs" </dev/null >>"$LOG_DIR/serve.log" 2>&1 &
echo $! > "$RUN_DIR/serve.pid"
for _ in $(seq 1 240); do [[ -s "$STACK_FILE" ]] && break; kill -0 "$(cat "$RUN_DIR/serve.pid")" 2>/dev/null || { echo "serve.mjs exited; see $LOG_DIR/serve.log" >&2; exit 1; }; sleep 0.5; done
[[ -s "$STACK_FILE" ]] || { echo "stack did not come up; see $LOG_DIR/serve.log" >&2; exit 1; }
sj() { python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));print(d[sys.argv[2]])' "$STACK_FILE" "$1"; }
SB_URL="$(sj url)"; ANON="$(sj anonKey)"; SVC="$(sj serviceKey)"
OWNER="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["A"]["id"])' "$STACK_FILE")"
app_env() { env -i PATH="$CHILD_PATH" HOME="$HOME" NO_COLOR=1 NEXT_TELEMETRY_DISABLED=1 \
  SUPABASE_URL="$SB_URL" NEXT_PUBLIC_SUPABASE_URL="$SB_URL" SUPABASE_ANON_KEY="$ANON" NEXT_PUBLIC_SUPABASE_ANON_KEY="$ANON" SUPABASE_SERVICE_ROLE_KEY="$SVC" \
  OWNER_USER_ID="$OWNER" PA_SHELL_V3=owner LOCAL_FIRST_CANONICAL=enabled SIGNUPS_ENABLED=false \
  INBOX_TOKEN=verify-inbox NEXT_PUBLIC_INBOX_TOKEN=verify-inbox "$@"; }
cd "$REPO_ROOT/apps/web"
echo "building the app against the stand-in (about 2 minutes) ..."
app_env NODE_ENV=production node "$REPO_ROOT/node_modules/next/dist/bin/next" build >"$LOG_DIR/build.log" 2>&1 || { echo "next build failed; see $LOG_DIR/build.log" >&2; exit 1; }
app_env NODE_ENV=production setsid node "$REPO_ROOT/node_modules/next/dist/bin/next" start --hostname 127.0.0.1 --port "$VERIFY_PORT" </dev/null >>"$LOG_DIR/web.log" 2>&1 &
echo $! > "$RUN_DIR/web.pid"
for _ in $(seq 1 120); do
  c="$(curl -s -o /dev/null -w '%{http_code}' -m 3 "$BASE_URL/login" || true)"; [[ "$c" == 200 ]] && { echo "ready $BASE_URL (users in $STACK_FILE)"; exit 0; }
  alive || { echo "next exited; see $LOG_DIR/web.log" >&2; exit 1; }; sleep 0.5
done
echo "next did not become ready; see $LOG_DIR/web.log" >&2; exit 1
