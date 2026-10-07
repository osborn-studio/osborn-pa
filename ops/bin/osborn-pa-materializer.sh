#!/bin/bash
# osborn-pa-materializer.sh
#
# Hourly LaunchAgent wrapper for the canonical Obsidian materializer
# (apps/web/scripts/knowledge-materialize.py, scoped HTTPS transport).
# Invoked by ~/Library/LaunchAgents/com.osborn.pa-materializer.plist.
#
# Behaviour:
#   - A full audit (re-lists everything: recreates deleted notes, reports edited
#     ones) runs whenever none completed in the last 24 hours — including after
#     missed nights — and continues until done; otherwise only pending items.
#   - Never overwrites a different existing file (the materializer refuses).
#   - A bounded scan resumes next hour from its own saved cursor (pending and
#     full keep separate cursors) and restarts from the beginning once done.
#   - SSD not mounted (vault parent missing) -> one log line, exit 0.
#   - Config problems (missing/unsafe env file, unknown keys) -> exit 78.
#   - The env file is parsed, never sourced; the token never appears in
#     argv, the log or shell trace. Log rotates at 5 MB.
#
# Enrollment: ops/bin/osborn-pa-materializer-enroll.sh (run by the owner).
# Stop: launchctl bootout gui/$(id -u)/com.osborn.pa-materializer
# Revoke: operator sets pa_materializer_private.device_grant.revoked_at.

set -u
set +x
umask 077

HERE="$(cd "$(dirname "$0")" && pwd -P)"
SCRIPT="$HERE/../../apps/web/scripts/knowledge-materialize.py"
ENV_FILE="${OSBORN_PA_MATERIALIZER_ENV:-$HOME/.config/osborn-pa/materializer.env}"
LOG="${OSBORN_PA_MATERIALIZER_LOG:-$HOME/Library/Logs/osborn-pa-materializer.log}"
PYTHON="${OSBORN_PA_PYTHON:-/usr/bin/python3}"
NOW="${OSBORN_PA_MATERIALIZER_NOW:-$(date +%s)}"
STATE="${OSBORN_PA_MATERIALIZER_STATE:-$HOME/.config/osborn-pa/materializer-state}"
UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

ts() { date "+%Y-%m-%d %H:%M:%S"; }
log() { echo "[$(ts)] $*" >> "$LOG"; }
mode_of() { if [ "$(uname)" = Darwin ]; then stat -f %Lp "$1"; else stat -c %a "$1"; fi; }
owner_of() { if [ "$(uname)" = Darwin ]; then stat -f %u "$1"; else stat -c %u "$1"; fi; }

mkdir -p "$(dirname "$LOG")"
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 5242880 ]; then mv "$LOG" "$LOG.1"; fi

if [ -L "$ENV_FILE" ] || [ ! -f "$ENV_FILE" ]; then log "config: env file missing or not a regular file"; exit 78; fi
if [ "$(owner_of "$ENV_FILE")" != "$(id -u)" ] || [ "$(mode_of "$ENV_FILE")" != "600" ]; then
  log "config: env file must be owned by $(id -un) with mode 600"; exit 78
fi

VAULT=""; USER_ID=""; DEVICE_ID=""; EPOCH=""; ORIGIN=""; TOKEN=""
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in ''|'#'*) continue ;; esac
  key="${line%%=*}"; value="${line#*=}"
  [ "$key" = "$line" ] && { log "config: malformed line"; exit 78; }
  case "$key" in
    KNOWLEDGE_MATERIALIZER_VAULT) VAULT="$value" ;;
    KNOWLEDGE_MATERIALIZER_USER_ID) USER_ID="$value" ;;
    KNOWLEDGE_MATERIALIZER_DEVICE_ID) DEVICE_ID="$value" ;;
    KNOWLEDGE_MATERIALIZER_EPOCH) EPOCH="$value" ;;
    PA_MATERIALIZER_ORIGIN) ORIGIN="$value" ;;
    PA_MATERIALIZER_TOKEN) TOKEN="$value" ;;
    *) log "config: unknown key in env file"; exit 78 ;;
  esac
done < "$ENV_FILE"
if [ -z "$VAULT" ] || [ -z "$USER_ID" ] || [ -z "$DEVICE_ID" ] || [ -z "$EPOCH" ] || [ -z "$ORIGIN" ] || [ -z "$TOKEN" ]; then
  log "config: env file is incomplete"; exit 78
fi

if [ ! -d "$(dirname "$VAULT")" ]; then log "vault volume not mounted, skipping"; exit 0; fi
if [ ! -f "$SCRIPT" ]; then log "FATAL: materializer script missing"; exit 1; fi

mkdir -p -m 700 "$STATE"
SCAN="${OSBORN_PA_MATERIALIZER_SCAN:-}"
if [ -z "$SCAN" ]; then
  LAST_FULL="$(head -c 20 "$STATE/full.done" 2>/dev/null)"
  [[ "$LAST_FULL" =~ ^[0-9]{1,15}$ ]] || LAST_FULL=0
  if [ -f "$STATE/full.cursor" ] || [ $((NOW - LAST_FULL)) -ge 86400 ]; then SCAN=full; else SCAN=pending; fi
fi
case "$SCAN" in full|pending) ;; *) log "config: invalid scan mode"; exit 78 ;; esac
CURSOR_FILE="$STATE/$SCAN.cursor"
AFTER=""
if [ -f "$CURSOR_FILE" ] && [ ! -L "$CURSOR_FILE" ]; then
  AFTER="$(head -c 64 "$CURSOR_FILE")"
  [[ "$AFTER" =~ $UUID_RE ]] || AFTER=""
fi
OUT="$(mktemp "$STATE/run.XXXXXX")" || { log "FATAL: cannot create run output"; exit 1; }
trap 'rm -f "$OUT"' EXIT

log "run starting (scan=$SCAN${AFTER:+, resuming})"
(
  export KNOWLEDGE_MATERIALIZER_V2=on KNOWLEDGE_MATERIALIZER_TRANSPORT=scoped KNOWLEDGE_MATERIALIZER_SCAN="$SCAN"
  export KNOWLEDGE_MATERIALIZER_VAULT="$VAULT" KNOWLEDGE_MATERIALIZER_USER_ID="$USER_ID"
  export KNOWLEDGE_MATERIALIZER_DEVICE_ID="$DEVICE_ID" KNOWLEDGE_MATERIALIZER_EPOCH="$EPOCH"
  export PA_MATERIALIZER_ORIGIN="$ORIGIN" PA_MATERIALIZER_TOKEN="$TOKEN"
  unset KNOWLEDGE_MATERIALIZER_AFTER KNOWLEDGE_MATERIALIZER_MAX SUPABASE_SERVICE_ROLE_KEY SUPABASE_URL
  [ -n "$AFTER" ] && export KNOWLEDGE_MATERIALIZER_AFTER="$AFTER"
  exec "$PYTHON" "$SCRIPT"
) > "$OUT" 2>&1
rc=$?
cat "$OUT" >> "$LOG"
# The report is the last line: "more" with a cursor -> save it; unfinished without one -> keep the
# previous cursor; finished -> clear it (and record a completed full audit).
NEXT="$(tail -n 1 "$OUT" | /usr/bin/env python3 -c 'import json,sys
try:
    r=json.loads(sys.stdin.read())
    if not isinstance(r,dict) or r.get("more") is not False:
        print(r["next_after"] if isinstance(r,dict) and isinstance(r.get("next_after"),str) else "-")
    else:
        print("")
except Exception:
    print("-")' 2>/dev/null)"
if [[ "$NEXT" =~ $UUID_RE ]]; then
  printf '%s' "$NEXT" > "$CURSOR_FILE"
elif [ "$NEXT" != "" ]; then
  # Unfinished without a usable cursor (stopped before the first item, or no report):
  # keep any existing cursor and retry from there next hour.
  :
else
  rm -f "$CURSOR_FILE"
  # A full audit that ran to the end (errors reported per item) counts as done.
  if [ "$SCAN" = full ] && { [ "$rc" -eq 0 ] || [ "$rc" -eq 2 ]; }; then printf '%s' "$NOW" > "$STATE/full.done"; fi
fi
log "run exited rc=$rc"
# rc 2 = errors or more work (reported in the JSON line above); launchd runs again next hour.
[ "$rc" -eq 2 ] && exit 0
exit "$rc"
