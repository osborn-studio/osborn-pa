#!/bin/bash
# Knowledge Pipeline queue sync — runs every 5 minutes on Mac mini
# Pulls pending articles from Supabase queue and writes to Obsidian vault
#
# Install: crontab -e
# */5 * * * * ~/Developer/ClaudeCode/01_active/tidecalendar-web/scripts/knowledge-sync-cron.sh >> /tmp/knowledge-sync.log 2>&1

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "=== $(date '+%Y-%m-%d %H:%M:%S') ==="
node "$SCRIPT_DIR/sync-queue.mjs"
