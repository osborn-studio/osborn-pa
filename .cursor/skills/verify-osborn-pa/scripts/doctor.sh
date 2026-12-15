#!/usr/bin/env bash
# Read-only: is the instance launch.sh started worth driving? Exit 0 = yes.
set -uo pipefail
source "$(dirname "$0")/env.sh"
ok=1
say() { printf '%-5s %s\n' "$1" "$2"; if [[ "$1" == FAIL ]]; then ok=0; fi; }
web="$(cat "$RUN_DIR/web.pid" 2>/dev/null || true)"
if [[ -n "$web" ]] && kill -0 "$web" 2>/dev/null; then say OK "next pid $web"; else say FAIL "next not running (see $LOG_DIR/web.log)"; fi
owner="$(ss -ltnpH "sport = :$VERIFY_PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)"   # `next start` forks next-server, which owns the socket
if [[ -n "$web" && -n "$owner" ]] && [[ "$owner" == "$web" || "$(ps -o ppid= -p "$owner" 2>/dev/null | tr -d ' ')" == "$web" ]]; then say OK "port $VERIFY_PORT is owned by our server, bound to $(ss -ltnH "sport = :$VERIFY_PORT" | awk '{print $4}')"; else say FAIL "port $VERIFY_PORT is not owned by our server pid"; fi
if [[ -n "$web" ]] && [[ "$(readlink "/proc/$web/cwd" 2>/dev/null)" == "$REPO_ROOT/apps/web" ]]; then say OK "process runs in this checkout's apps/web"; else say FAIL "pid is not this checkout's next"; fi
sb="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["url"])' "$STACK_FILE" 2>/dev/null || true)"
if [[ "$sb" == http://127.0.0.1:* ]]; then say OK "stand-in Supabase is on loopback ($sb)"; else say FAIL "stand-in Supabase url missing or not loopback"; fi
if [[ -n "$web" ]] && tr '\0' '\n' < "/proc/$web/environ" 2>/dev/null | grep -E '^(SUPABASE_URL|NEXT_PUBLIC_SUPABASE_URL)=' | grep -vq "=http://127.0.0.1:"; then say FAIL "app env points at a non-loopback Supabase"; else say OK "app env Supabase variables are loopback only"; fi
if [[ -n "$web" ]] && tr '\0' '\n' < "/proc/$web/environ" 2>/dev/null | grep -qE '^(DASHSCOPE|OPENAI|MINIMAX|GEMINI|TELEGRAM|NOTION|FEISHU|KV_|REDIS|CRON_SECRET)'; then say FAIL "app env carries an external-service credential"; else say OK "app env has no LLM / bot / Notion / KV credential"; fi
[[ "$(curl -s -o /dev/null -w '%{http_code}' -m 5 "$BASE_URL/login" || true)" == 200 ]] && say OK "/login -> 200" || say FAIL "/login not 200"
[[ "$(curl -s -o /dev/null -w '%{http_code}' -m 5 "$sb/auth/v1/health" || true)" == 200 ]] && say OK "stand-in GoTrue health" || say FAIL "stand-in GoTrue not answering"
psql -X -qAt -h 127.0.0.1 -p "$PG_PORT" -d postgres -c "select 1 from pg_extension limit 0" >/dev/null 2>&1 && say OK "postgres answers on 127.0.0.1:$PG_PORT" || say FAIL "postgres not answering"
if ss -ltnH "sport = :$PG_PORT" 2>/dev/null | grep -q '127.0.0.1:'; then say OK "postgres listens on loopback only"; else say FAIL "postgres port not on loopback"; fi
say INFO "git head $(git -C "$REPO_ROOT" rev-parse --short HEAD), node $(node --version)"
[[ $ok == 1 ]] && echo "doctor: healthy" || { echo "doctor: unhealthy"; exit 1; }
