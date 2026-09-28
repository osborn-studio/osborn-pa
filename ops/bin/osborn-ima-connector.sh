#!/bin/bash
# osborn-ima-connector.sh — launchd wrapper for the IMA → PA connector (cloud migration M5).
#
# Runs the deployed copy of apps/web/scripts/ima-connector.mjs (plus import-ima-note.mjs, its only
# local import) from ~/.osborn/ima-connector/bin, so the job does not depend on which branch a
# working checkout has open. The connector reads the IMA sync folder on the external SSD; launchd
# jobs reach it only through /bin/bash, which the owner granted Full Disk Access (2026-09-27).
#
# Behaviour:
#   - SSD unplugged → one log line, exit 0 (retried next hour).
#   - Token file missing → one log line, exit 1 (not provisioned; see docs/operations/2026-09-28-ima-connector.md).
#   - Otherwise runs the connector; its JSON summary is appended to the log. Exit 3 = stopped on 401/403.
#
# Install: see docs/operations/2026-09-28-ima-connector.md.

set -u

HOME_DIR="${HOME:?}"
BASE="$HOME_DIR/.osborn/ima-connector"
SYNC_DIR="/Volumes/AIMATE_WORK/osborn knowledge/IMA-KB-陈斌的知识库"
TOKEN_FILE="$HOME_DIR/.config/osborn-pa/ima-connector.token"
NODE="${NODE:-/opt/homebrew/bin/node}"
LOG="$HOME_DIR/Library/Logs/osborn-ima-connector.log"

ts() { date -u "+%Y-%m-%dT%H:%M:%SZ"; }

if [ -f "$LOG" ] && [ "$(stat -f%z "$LOG")" -gt 5242880 ]; then
  mv "$LOG" "$LOG.1"
fi

if ! mount | grep -q AIMATE_WORK || [ ! -f "$SYNC_DIR/_ima-kb-sync.json" ]; then
  echo "[$(ts)] IMA sync folder not available — skipping" >> "$LOG"
  exit 0
fi

if [ ! -f "$TOKEN_FILE" ]; then
  echo "[$(ts)] token file missing ($TOKEN_FILE) — connector not provisioned" >> "$LOG"
  exit 1
fi

"$NODE" "$BASE/bin/ima-connector.mjs" \
  --sync-dir "$SYNC_DIR" \
  --state-dir "$BASE/state" \
  --token-file "$TOKEN_FILE" \
  --limit 20 >> "$LOG" 2>&1
rc=$?
echo "[$(ts)] connector exited rc=$rc" >> "$LOG"
exit "$rc"
