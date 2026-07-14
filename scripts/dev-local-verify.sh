#!/bin/zsh
# dev-local-verify.sh — run the web app against the LOCAL Supabase stack only.
# Every production-pointing or side-effect credential from apps/web/.env.local
# is overridden here (process env wins over .env.local in Next.js), so the
# IMA idempotency verification can never touch production or external APIs.
set -euo pipefail

LOCAL_ENV="/private/tmp/claude-501/-Volumes-AIMATE-WORK-Developer-ClaudeCode-01-active/4c8c7ffb-9634-4c0a-84ad-c7d45cd437a2/scratchpad/local-supabase.env"
get() { grep -E "^$1=" "$LOCAL_ENV" | head -1 | cut -d= -f2- | tr -d '"'; }

export SUPABASE_URL="$(get API_URL)"
export NEXT_PUBLIC_SUPABASE_URL="$(get API_URL)"
export SUPABASE_ANON_KEY="$(get ANON_KEY)"
export NEXT_PUBLIC_SUPABASE_ANON_KEY="$(get ANON_KEY)"
export SUPABASE_SERVICE_ROLE_KEY="$(get SERVICE_ROLE_KEY)"
export SUPABASE_DB_URL="$(get DB_URL)"
export OWNER_USER_ID="$(cat /private/tmp/claude-501/-Volumes-AIMATE-WORK-Developer-ClaudeCode-01-active/4c8c7ffb-9634-4c0a-84ad-c7d45cd437a2/scratchpad/local-owner-id.txt)"
export INBOX_TOKEN="local-verify-inbox-token"
export NEXT_PUBLIC_INBOX_TOKEN="local-verify-inbox-token"
export INTEGRATION_TOKEN="local-verify-integration-token"
export CALENDAR_FEED_TOKEN="local-verify-feed-token"
export APP_URL="http://localhost:3100"
export OSBORN_PA_URL="http://localhost:3100"

# Neutralize external side effects (LLM, bots, KV, Notion, Feishu).
export DASHSCOPE_API_KEY="" DASHSCOPE_TEXT_API_KEY="" DASHSCOPE_VL_API_KEY=""
export GEMINI_API_KEY="" OPENAI_API_KEY="" MINIMAX_API_KEY="" MINIMAX_GROUP_ID=""
export TELEGRAM_BOT_TOKEN="" TELEGRAM_CHAT_ID="" TELEGRAM_WEBHOOK_SECRET=""
export FEISHU_APP_ID="" FEISHU_APP_SECRET="" FEISHU_VERIFICATION_TOKEN=""
export NOTION_TOKEN="" NOTION_GOALS_DATABASE_ID="" NOTION_SCHEDULE_DATABASE_ID=""
export KV_REST_API_TOKEN="" KV_REST_API_READ_ONLY_TOKEN="" KV_REST_API_URL="" KV_URL="" REDIS_URL=""
export CRON_SECRET="local-verify-cron"

cd "$(dirname "$0")/.."
exec npm run dev --workspace human-calendar -- --port 3100
