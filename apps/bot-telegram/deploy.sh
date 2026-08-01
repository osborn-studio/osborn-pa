#!/bin/bash
set -euo pipefail

# ⚠️ DEPRECATED（Phase 0，blueprint v2 §15）：该 GCP 栈计划退役，
# 生产 Telegram webhook 将收敛到 apps/web /api/webhook（Vercel）。
# 切换步骤见 docs/osborn-pa-cloud/38_PHASE0_TELEGRAM_CUTOVER_RUNBOOK.md。
# 除非明确要回滚到 GCP 栈，否则不要再运行本脚本。

PROJECT_ID="osbornhello-calendar-api"
REGION="us-central1"
# Secrets 一律从环境读取，禁止写回本文件（历史上曾明文提交，token 已计划轮换）
: "${TELEGRAM_TOKEN:?Set TELEGRAM_TOKEN in env (e.g. source .env.deploy)}"
: "${AUTHORIZED_CHAT_ID:?Set AUTHORIZED_CHAT_ID in env}"
: "${HUMANER_INBOX_TOKEN:?Set HUMANER_INBOX_TOKEN in env}"
# osbornpa.com API（Notion 后端）
OSBORN_PA_URL="${OSBORN_PA_URL:-https://osbornpa.com}"
HUMANER_URL="${HUMANER_URL:-${OSBORN_PA_URL}}"
# Claude Vision + NLU（图片识别 + 自然语言理解）
ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY:-}"
# OpenAI Whisper（语音转文字 STT）
OPENAI_API_KEY="${OPENAI_API_KEY:-}"

ENV="TELEGRAM_TOKEN=${TELEGRAM_TOKEN},AUTHORIZED_CHAT_ID=${AUTHORIZED_CHAT_ID},OSBORN_PA_URL=${OSBORN_PA_URL},HUMANER_URL=${HUMANER_URL},HUMANER_INBOX_TOKEN=${HUMANER_INBOX_TOKEN},ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY},OPENAI_API_KEY=${OPENAI_API_KEY}"

echo "🌊 部署开始..."
gcloud config set project ${PROJECT_ID}
gcloud services enable cloudfunctions.googleapis.com cloudbuild.googleapis.com cloudscheduler.googleapis.com run.googleapis.com 2>/dev/null || true

echo "📌 部署 webhook..."
gcloud functions deploy tidecalendar-webhook --gen2 --runtime python311 --trigger-http --allow-unauthenticated --entry-point webhook --region ${REGION} --memory 256Mi --timeout 30s --set-env-vars "${ENV}" --source .

WEBHOOK_URL=$(gcloud functions describe tidecalendar-webhook --gen2 --region ${REGION} --format="value(serviceConfig.uri)")
echo "✅ Webhook: ${WEBHOOK_URL}"

echo "📌 设置 Telegram Webhook..."
curl -s "https://api.telegram.org/bot${TELEGRAM_TOKEN}/setWebhook?url=${WEBHOOK_URL}"

echo ""
echo "📌 部署 reminder..."
gcloud functions deploy tidecalendar-reminder --gen2 --runtime python311 --trigger-http --allow-unauthenticated --entry-point daily_reminder --region ${REGION} --memory 256Mi --timeout 30s --set-env-vars "${ENV}" --source .

REMINDER_URL=$(gcloud functions describe tidecalendar-reminder --gen2 --region ${REGION} --format="value(serviceConfig.uri)")

echo "📌 设置定时任务..."
gcloud scheduler jobs delete tidecalendar-noon --location ${REGION} --quiet 2>/dev/null || true
gcloud scheduler jobs delete tidecalendar-night --location ${REGION} --quiet 2>/dev/null || true
gcloud scheduler jobs delete tidecalendar-weekly --location ${REGION} --quiet 2>/dev/null || true
gcloud scheduler jobs create http tidecalendar-noon --location ${REGION} --schedule "0 13 * * *" --uri "${REMINDER_URL}" --http-method GET --time-zone "Asia/Shanghai" --attempt-deadline 30s
gcloud scheduler jobs create http tidecalendar-night --location ${REGION} --schedule "0 22 * * *" --uri "${REMINDER_URL}" --http-method GET --time-zone "Asia/Shanghai" --attempt-deadline 30s

echo ""
echo "🎉 全部完成！"
echo "Webhook:  ${WEBHOOK_URL}"
echo "Reminder: ${REMINDER_URL}"
echo ""
echo "👉 去 Telegram 给 Bot 发 /start"
echo "👉 然后运行: gcloud functions logs read tidecalendar-webhook --gen2 --region ${REGION} --limit 5"
echo "👉 找到 chat_id=XXXXX 后导出 AUTHORIZED_CHAT_ID，再部署一次"
