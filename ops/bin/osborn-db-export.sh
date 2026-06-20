#!/bin/bash
# osborn-db-export.sh
#
# Mac mini cron wrapper for the daily Supabase JSON backup.
# Invoked daily by ~/Library/LaunchAgents/com.osborn.db-export.plist
# (see ops/launchd/ for the matching plist template).
#
# WHY: the Supabase project is on the Free plan (no automatic DB backups).
# This dumps goals + calendar_events + saved_urls to timestamped JSON on
# the external SSD so there is a real, restorable copy.
#
# Behaviour:
#   - Volume-aware: if the external SSD is unplugged, logs one line and
#     exits 0 (no launchd backoff)
#   - Retention: db-export.mjs prunes snapshots older than --keep days
#   - Log rotation: rolls the log file at 5 MB
#
# Install:
#   1. Edit REPO + OUT + NODE below to match your machine
#   2. cp ops/bin/osborn-db-export.sh ~/bin/
#   3. chmod +x ~/bin/osborn-db-export.sh
#   4. cp ops/launchd/com.osborn.db-export.plist ~/Library/LaunchAgents/
#   5. launchctl load ~/Library/LaunchAgents/com.osborn.db-export.plist

set -u

# ── EDIT THESE FOR YOUR MACHINE ───────────────────────────────────────────────
REPO="/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/web"
OUT="/Volumes/AIMATE_WORK/osborn-pa-backups"
NODE="/opt/homebrew/bin/node"
KEEP=30
# ──────────────────────────────────────────────────────────────────────────────

SCRIPT="scripts/db-export.mjs"
LOG="$HOME/Library/Logs/osborn-db-export.log"

ts() { date "+%Y-%m-%d %H:%M:%S"; }

# Rotate log when it grows past 5 MB
if [ -f "$LOG" ] && [ "$(stat -f%z "$LOG")" -gt 5242880 ]; then
  mv "$LOG" "$LOG.1"
fi

# Volume check — the backup target lives on the external SSD. If it's not
# mounted, skip cleanly (don't write a partial backup to the internal disk).
PARENT="$(dirname "$OUT")"
if [ ! -d "$PARENT" ]; then
  echo "[$(ts)] backup volume not mounted at $PARENT — skipping" >> "$LOG"
  exit 0
fi

# Repo sanity check
if [ ! -f "$REPO/$SCRIPT" ]; then
  echo "[$(ts)] FATAL: script missing ($REPO/$SCRIPT)" >> "$LOG"
  exit 1
fi

cd "$REPO" || { echo "[$(ts)] FATAL: cd $REPO failed" >> "$LOG"; exit 1; }

echo "[$(ts)] db-export starting" >> "$LOG"
"$NODE" "$SCRIPT" --out="$OUT" --keep="$KEEP" --quiet >> "$LOG" 2>&1
rc=$?
echo "[$(ts)] db-export exited rc=$rc" >> "$LOG"
exit "$rc"
