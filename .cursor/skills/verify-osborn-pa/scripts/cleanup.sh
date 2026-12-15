#!/usr/bin/env bash
# Stop only what launch.sh started (next, serve.mjs and its PostgREST, PostgreSQL), then
# delete $RUN_DIR (data dir, stand-in keys); keep evidence + logs.
set -uo pipefail
source "$(dirname "$0")/env.sh"
stop() { # pid  (also its direct children: `next start` forks next-server into its own group)
  local pid="$1" kids
  kill -0 "$pid" 2>/dev/null || return 0
  kids="$(pgrep -P "$pid" || true)"
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
  [[ -n "$kids" ]] && kill -TERM $kids 2>/dev/null
  for _ in $(seq 1 40); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.25; done
  kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
}
[[ -f "$RUN_DIR/web.pid" ]] && stop "$(cat "$RUN_DIR/web.pid")"
[[ -f "$RUN_DIR/serve.pid" ]] && stop "$(cat "$RUN_DIR/serve.pid")"
[[ -f "$RUN_DIR/pg/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$RUN_DIR/pg" -m fast -w -t 30 stop >/dev/null 2>&1
rm -rf "$RUN_DIR"
# artifacts/ is written by the repo's own knowledge-reader harnesses; remove only if nothing in it is tracked
if [[ -d "$REPO_ROOT/artifacts" && -z "$(git -C "$REPO_ROOT" ls-files artifacts)" ]]; then rm -rf "$REPO_ROOT/artifacts"; fi
echo "stopped; evidence kept in $EVIDENCE_ROOT"
ls -1 "$EVIDENCE_ROOT" 2>/dev/null | tail -10
