#!/bin/bash
# osborn-knowledge-vault-sync.sh
#
# Mac mini cron wrapper for incremental knowledge-vault sync.
# Invoked every 5 minutes by ~/Library/LaunchAgents/com.osborn.knowledge-vault-sync.plist
# (see ops/launchd/ for the matching plist template).
#
# Behaviour:
#   - Idempotent: articles already on disk are skipped (content-hash compare)
#   - Volume-aware: if the external vault drive is unplugged, logs a single
#     "vault not mounted, skipping" line and exits 0 (no launchd backoff)
#   - Log rotation: rolls the log file at 5 MB to avoid disk creep
#
# Install:
#   1. Edit REPO + VAULT + NODE below to match your machine
#   2. cp ops/bin/osborn-knowledge-vault-sync.sh ~/bin/
#   3. chmod +x ~/bin/osborn-knowledge-vault-sync.sh
#   4. cp ops/launchd/com.osborn.knowledge-vault-sync.plist ~/Library/LaunchAgents/
#   5. launchctl load ~/Library/LaunchAgents/com.osborn.knowledge-vault-sync.plist

set -u

# ── EDIT THESE FOR YOUR MACHINE ───────────────────────────────────────────────
REPO="/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/web"
VAULT="/Volumes/AIMATE_WORK/osborn knowledge"
NODE="/opt/homebrew/bin/node"
# ──────────────────────────────────────────────────────────────────────────────

SCRIPT="scripts/knowledge-vault-backfill-http.mjs"
LOG="$HOME/Library/Logs/osborn-knowledge-vault.log"

ts() { date "+%Y-%m-%d %H:%M:%S"; }

# Rotate log when it grows past 5 MB
if [ -f "$LOG" ] && [ "$(stat -f%z "$LOG")" -gt 5242880 ]; then
  mv "$LOG" "$LOG.1"
fi

# Volume check — fail soft if external drive unplugged
if [ ! -d "$VAULT" ]; then
  echo "[$(ts)] vault not mounted at $VAULT — skipping" >> "$LOG"
  exit 0
fi

# Repo sanity check
if [ ! -d "$REPO" ] || [ ! -f "$REPO/$SCRIPT" ]; then
  echo "[$(ts)] FATAL: repo or script missing ($REPO/$SCRIPT)" >> "$LOG"
  exit 1
fi

cd "$REPO" || { echo "[$(ts)] FATAL: cd $REPO failed" >> "$LOG"; exit 1; }

echo "[$(ts)] sync run starting" >> "$LOG"
"$NODE" "$SCRIPT" --quiet --vault="$VAULT" >> "$LOG" 2>&1
rc=$?
echo "[$(ts)] sync run exited rc=$rc" >> "$LOG"
exit "$rc"
