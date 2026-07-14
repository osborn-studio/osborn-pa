# 38 — Phase 0：Telegram 单栈切换 Runbook + 止血决议

版本：v1
日期：2026-07-03
状态：待执行（代码侧已就绪，等待 token 轮换）
关联：REFACTOR_BLUEPRINT_V2 §15/§16 Phase 0、§18 PR1

## 0. 背景（审计事实）

- 生产 Telegram webhook 当前指向 **GCP Cloud Function**（`tidecalendar-webhook-*.run.app`，2026-07-03 经 getWebhookInfo 确认）；Vercel `/api/webhook` 未接收消息。
- 同一 bot token 曾明文提交在两个 repo 的 `deploy.sh`（osborn-pa 为 GitHub private repo，仍需轮换）。
- Vercel 栈相对 GCP Python 栈的差异：
  - ✅ 多出：Office 文档解析入知识库
  - ❌ 缺少：`/today` `/add` `/done` `/summary` 等 slash 命令的显式 handler（统一走 /api/understand）
  - ❌ 缺少：每日提醒（GCP scheduler 13:00/22:00 Asia/Shanghai 调 `tidecalendar-reminder`）
  - ❌ 缺少：Obsidian journal/summary 回写（`obsidian_write`，Python bot 独有）
  - ✅ 本 PR 已补：chat 白名单（`TELEGRAM_ALLOWED_CHAT_IDS`，回退 `TELEGRAM_CHAT_ID`）

## 1. 前置（owner 手动，约 5 分钟）

1. Telegram 里找 @BotFather → `/mybots` → 选中 bot → API Token → **Revoke current token**，得到新 token。旧 token 立即失效（GCP 栈随之停摆——这是预期，见回滚）。
2. Vercel（项目 tidecalendar-web）确认/设置环境变量：
   - `TELEGRAM_BOT_TOKEN` = 新 token
   - `TELEGRAM_WEBHOOK_SECRET` = 新随机串（`openssl rand -hex 24`）
   - `TELEGRAM_ALLOWED_CHAT_IDS` = `6400646873`
   - `INBOX_TOKEN`、`APP_URL=https://humaner.me` 已有则不动
3. Redeploy web 使 env 生效。

## 2. 切换（一条命令）

```bash
curl -s "https://api.telegram.org/bot<NEW_TOKEN>/setWebhook" \
  -d "url=https://humaner.me/api/webhook" \
  -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>" \
  -d "allowed_updates=[\"message\"]"
# 验证
curl -s "https://api.telegram.org/bot<NEW_TOKEN>/getWebhookInfo"
```

验收：给 bot 发一条文本 + 一条语音 + 一个 URL，分别得到 understand 回复 / STT 回显 / 知识库保存确认；用另一个 Telegram 账号发消息应无任何回复（白名单生效）。

## 3. GCP 退役（观察 48h 后）

```bash
# 停 scheduler（每日提醒随之停止，替代方案见 §5）
gcloud scheduler jobs pause tidecalendar-noon   --location us-central1
gcloud scheduler jobs pause tidecalendar-night  --location us-central1
# 观察一周无异常后删除
gcloud functions delete tidecalendar-webhook  --gen2 --region us-central1 --quiet
gcloud functions delete tidecalendar-reminder --gen2 --region us-central1 --quiet
gcloud functions delete tidecalendar-weekly   --gen2 --region us-central1 --quiet
```

## 4. 回滚

新栈异常时：`source .env.deploy && bash apps/bot-telegram/deploy.sh`（env 注入新 token）即可回到 GCP 栈——deploy.sh 已改为 env 驱动，不再含明文 secrets。

## 5. 已知功能缺口的处置

| 缺口 | 处置 | 归属 |
|---|---|---|
| slash 命令显式 handler | /api/understand 已覆盖自然语言等价问法；slash 命令语义并入 Phase 3 channel-core | Phase 3 |
| 每日提醒（13:00/22:00） | Vercel Cron 两条 → `/api/notify`（带 CRON_SECRET）；落地前暂由 GCP scheduler 继续跑（仅 pause webhook function 不 pause scheduler 亦可） | Phase 1 |
| Obsidian journal 回写 | 使用频率低，随 Phase F watcher 一并处理 | Phase F |

## 6. Notion 双写停写决议（Phase 0 决议项）

**决议**：`/api/notion-goals`、`/api/notion-schedule` 的 best-effort 双写 Notion 镜像**定于 Phase 1 收尾时停写**（RLS 翻转同批次），Notion 保留只读镜像 90 天后归档。理由：ADR-015 已确立 Supabase canonical；双写只增加故障面（设计文档 35 §5 亦标注为待审计残留）。在此之前不做代码改动，避免 Phase 0 范围蔓延。

## 7. Secrets 卫生

- 两处 deploy.sh 已去明文（本 PR + tidecalendar-bot repo 同步提交）。
- 旧 token 在 BotFather revoke 后即失效，git 历史中的明文不再构成风险。
- `HUMANER_INBOX_TOKEN`（oc-inbox-tok-2026）仍是共享 secret，轮换排入 Phase 1 per-user api_tokens 迁移（blueprint §6），当前先保持以免打断 clipper/bot。
