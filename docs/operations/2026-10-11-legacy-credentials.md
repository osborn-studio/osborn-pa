# 旧共享凭据的消费者清单与轮换手册（P0-c）

依据：第二位用户设计 §3.2「legacy 凭据的处置」、§3.3「旧路径与共享凭据收口」、§3.1 `api_tokens` / `service_principal`
（`docs/superpowers/specs/2026-10-09-second-user-design.md`）。本文件随 PR P0-c（分支 `codex/p0c-legacy-capture`）交付，
不改生产；轮换与服务主体登记是 owner 的操作，本文只给出精确步骤。

## 1. 三个旧凭据今天各管什么

| 凭据 | 性质 | 解析为 | provenance | P0-c 之后 |
|---|---|---|---|---|
| `INBOX_TOKEN` | 共享的**公开**捕获口令（曾经随 `NEXT_PUBLIC_INBOX_TOKEN` 进浏览器包与书签） | A（owner） | `legacy_inbox` | 只授予捕获入口；页面不再内嵌；按 §4 轮换后旧值作废 |
| `INTEGRATION_TOKEN` | PA 自己的服务端私有口令（`privilegedBearerAuth` 的消费者） | A | `legacy_integration` | **不降级**。登记为 `service_principal(kind='owner_integration', tenant_scope={users:[A]})`；内部调用改读 `OWNER_INTEGRATION_TOKEN`（未设则回退 `INTEGRATION_TOKEN`） |
| `IMA_CONNECTOR_TOKEN` | Mac 上 IMA 连接器的专用口令，只能 `channel='ima'` 入库 | A | `legacy_ima` | 本包不动；后续迁入 `api_tokens(kind='ima_connector')` 归 A（连接器改用个人 token 后删除环境变量） |

授权判断只看 `principal_type` + `kind`；`provenance` 只用于审计与下线统计（`principal_observation`）。

## 2. 消费者清单（代码位置以本 PR 为准）

方向：**入** = 该代码校验来访者的 bearer；**出** = 该代码把 bearer 发给下游。

### 2.1 `INBOX_TOKEN`（含 `NEXT_PUBLIC_INBOX_TOKEN`）

| # | 位置 | 方向 | 用途 | 替换 | 状态 |
|---|---|---|---|---|---|
| 1 | `apps/web/app/api/lib/auth/integration-auth.js:30-31` `integrationBearerAuth` | 入 | 捕获入口的旧 bearer 门（`knowledge-save` 旧路径） | 个人 `api_token:clipper`、`service_principal:owner_integration`、同源会话（本 PR 已接入） | 保留到轮换后作为 A 的旧客户端兼容；P0-b2 退场 |
| 2 | `apps/web/app/api/lib/auth/integration-auth.js:46` `imaConnectorBearer` | 入 | 保证 IMA 专用口令不与公开口令同值 | — | 不变 |
| 3 | `apps/web/app/api/lib/auth/resolve-user.js:177` 步骤 5 | 入 | bearer → A（`legacy_inbox`） | 个人 token / 服务主体（P0-b1 已有分支） | 不变；P0-b2 退场。P0-b2-A：`resolveUserIdOrOwner` 改为 `resolveUserOrReject`（无 owner 兜底，解析不出 401、冲突 409），本步骤保留给仍接受 inbox 的调用方（upsert-from-vault、knowledge-save 旧入口） |
| 4 | `apps/web/app/api/lib/knowledge/legacy-vault-client.js:9` | — | 只用于拒绝"私有口令与公开口令同值" | — | 不变 |
| 5 | `apps/web/app/api/lib/knowledge/capture-rollout.js:21` `privateCaptureCredential` | — | 同上（capture-v2 入口） | — | 不变 |
| 6 | `apps/web/app/api/obsidian-write/writer-config.js:9`、`apps/web/app/api/app-state/route.js:76` | — | 同上 | — | 不变 |
| 7 | `apps/web/app/settings/clipper/page.js`（旧 :23 读 `INBOX_TOKEN`，:25 生成书签） | 出（页面） | 把共享口令渲染进书签 | 个人 `api_tokens(kind='clipper')`：`/api/settings/clipper-tokens` + `components/settings/ClipperTokens.jsx` | **本 PR 已替换** |
| 8 | `apps/web/app/clip/page.js`（旧 :4 `NEXT_PUBLIC_INBOX_TOKEN`） | 出（浏览器） | 用公开口令调 `/api/knowledge-save` | 同源会话（`credentials:'same-origin'`，服务端校验 `Origin`） | **本 PR 已替换** |
| 9 | `apps/web/app/summary/page.js`（旧 :55） | 出（浏览器） | 用公开口令调 `/api/notion-goals` | 同源会话（`notion-goals` 走 `ownerAdmin`：接受 `profiles.role='admin'` 的会话，P0-b2-B） | **本 PR 已替换** |
| 10 | `apps/web/app/api/webhook/route.js`（旧 :21,:58,:228） | 出 | Telegram webhook → `/api/understand`、文档 → `/api/knowledge-save` | `ownerIntegrationBearer()`（`OWNER_INTEGRATION_TOKEN` → `INTEGRATION_TOKEN`，绝不回退公开口令） | **本 PR 已替换** |
| 11 | `apps/web/app/api/discord/interactions/route.js`（旧 :49,:60） | 出 | `/api/knowledge-save`、`/api/knowledge-stats` | `ownerIntegrationAuthorization()` | **本 PR 已替换**（适配器本身的发送者绑定见 §3.4，另包） |
| 12 | `apps/web/app/api/feishu/webhook/route.js`（旧 :121,:134,:145） | 出 | `/api/understand`、`/api/knowledge-save`、`/api/knowledge-stats` | `ownerIntegrationAuthorization()` | **本 PR 已替换** |
| 13 | `apps/web/app/api/voice-command/route.js:59` | 出 | 语音命令执行器调下游 | `ownerIntegrationAuthorization()` | 未改：适配器按 §3.4 要么停用要么绑定发送者；停用前先切 bearer（后续小改） |
| 14 | `apps/web/app/api/facebook/webhook/route.js:176` | 出 | Facebook 适配器调 `/api/knowledge-save` | 同上 | 未改，同 13 |
| 15 | `apps/web/app/api/lib/knowledge/extract.js:174` | 出 | 服务端抽取回调 `/api/knowledge-extract`（本机代理） | `ownerIntegrationAuthorization()` | 未改：`knowledge-extract` 已改走 `ownerAdmin`（P0-b2-B），它接受服务主体（解析到 admin），换 bearer 即可 |
| 16 | `apps/web/app/api/sync/upsert-from-vault/route.js:52` | 入 | 本地 vault 同步上行（功能开关默认关） | `privilegedAuth` | 未改；功能关闭。P0-b2-A：仍只认 inbox bearer，但改走 `resolveUserOrReject`，读写恒按解析出的用户过滤（解析不出 401、冲突 409） |
| 17 | `apps/web/components/today/TodayCommandCenter.jsx:38,619`、`apps/web/components/knowledge/helpers.js:1` | 出（浏览器） | 早报/Reader 旧的 bearer 读路径 | 这些路由已接受会话；删除 `NEXT_PUBLIC_INBOX_TOKEN` 后这些分支自然失效（Reader 早已 session-only） | 未改；在删除 `NEXT_PUBLIC_INBOX_TOKEN` 的部署里验收 |
| 18 | `apps/web/public/clipper.js:8` | 出（浏览器） | 书签脚本读 `window.__OSBORN_TOKEN__` | 书签现在由个人 clipper token 生成 | 脚本不变（只改提示文案） |
| 19 | `apps/web/scripts/vault-watcher.mjs:65`、`knowledge-vault-backfill-http.mjs:129`、`import-ima-note.mjs:59` | 出（CLI） | 本机脚本 | `INTEGRATION_TOKEN` / 个人 token | 未改；运行时由 owner 在 `.env.local` 改值 |
| 20 | `apps/bot-telegram/main.py:15`、`deploy.sh:23`（`HUMANER_INBOX_TOKEN` 作为最后回退） | 出 | Telegram bot → `/api/knowledge-save` 等 | `OSBORN_PA_INTEGRATION_TOKEN`（已优先） | 未改；轮换时同步更新（§4 第 5 步） |
| 21 | `apps/clipper-chrome/popup.*:42,168`、`apps/clipper-safari/.../popup.*:99,168` | 出 | 扩展设置里让用户粘贴口令 | 粘贴个人 clipper token（扩展协议不变，只是口令换了） | 占位文案后续改"剪藏凭据" |
| 22 | `scripts/dev-local-verify.sh:18-20`、`scripts/export-domain-artifacts.mjs:571` | — | 本机验证/导出工具 | — | 不变 |

### 2.2 `INTEGRATION_TOKEN`

| # | 位置 | 方向 | 用途 | 替换 | 状态 |
|---|---|---|---|---|---|
| 1 | `integration-auth.js` `privilegedBearerAuth` → `ownerAdmin`（P0-b2-B；`privilegedAuth` 已 `@deprecated`，只剩 P0-b2-A 正在迁走的按 grant 路由） | 入 | ownerAdmin 路由：inbox、notion.js 全部路由（notion-goals、notion-schedule、reschedule、understand、life/calendar\|goals\|energy\|links\|reviews）、obsidian-write、vault-image、portal-agents\|history\|save\|translate、voice-command、voice-diary、calendar-feed-urls、knowledge-sync、knowledge-extract、knowledge-tts、feishu/webhook 的 GET 调试读（POST 仍只认飞书校验 token） | `ownerAdmin`：私有 bearer 直接放行；会话与 `service_principal:owner_integration` 都要求 `profiles.role='admin'`（不再比较 `OWNER_USER_ID`）；无主体 401，非 admin 403；公开口令与 `CRON_SECRET` 不被识别 | **P0-b2-B 已切换**；bearer 比较保留到服务主体登记并验证后 |
| 2 | `resolve-user.js:178` 步骤 4 | 入 | bearer → A（`legacy_integration`） | `service_principal` 分支（步骤 3） | 不变；P0-b2 退场。P0-b2-A：无 owner 兜底，`resolveUserOrReject` 解析不出即 401 |
| 3 | `legacy-vault-client.js:6` | 出 | 直写 `/api/obsidian-write` | `OWNER_INTEGRATION_TOKEN` 优先 | **本 PR 已替换** |
| 4 | `webhook/route.js`、`discord/…`、`feishu/…` | 出 | 见 2.1 #10-12 | `ownerIntegrationBearer()` | **本 PR 已替换** |
| 5 | `voice-command/route.js:59`、`extract.js:174`、`knowledge-digest/route.js:17`、`app-state/route.js:75` | 入/出 | 见 2.1 #13-15；digest 与 app-state 为入站比较 | 入站：voice-command 已走 `ownerAdmin`（P0-b2-B）；digest、app-state 未改 / 出站：`ownerIntegrationAuthorization()` | 出站未改 |
| 6 | `capture-rollout.js:20` `privateCaptureCredential` | 入 | capture-v2 入口的私有 bearer | `service_principal:owner_integration`（已在 `CAPTURE_PRINCIPALS`） | 不变 |
| 7 | `scripts/capture-delivery-cli.mjs:67`、`knowledge-mcp/src/client.js:9`、`import-ima-note.mjs:59`、`knowledge-vault-backfill-http.mjs:129` | 出（CLI） | 本机工具 | `OWNER_INTEGRATION_TOKEN` 的明文（同一主体） | 未改；owner 在 `.env.local` 改值 |
| 8 | `apps/bot-telegram/main.py:15` `OSBORN_PA_INTEGRATION_TOKEN` | 出 | Telegram bot | 同上 | 未改 |

### 2.3 `IMA_CONNECTOR_TOKEN`

| # | 位置 | 方向 | 用途 | 替换 | 状态 |
|---|---|---|---|---|---|
| 1 | `integration-auth.js:44` `imaConnectorBearer` + `knowledge-save/route.js` | 入 | 只允许 `channel='ima'` 导入，解析为 A，`legacy_ima` | `api_token(kind='ima_connector')` 归 A（resolver 与 capture 入口已接受） | 未改；连接器切到个人 token 后删除环境变量 |
| 2 | `apps/web/scripts/ima-connector.mjs:14`（token 文件） | 出 | Mac 连接器 | 个人 `ima_connector` token（`/settings/clipper` 之外另签发，kind 不同） | 未改 |

## 3. 登记 `owner_integration` 服务主体（owner 操作，一次）

目标：把 `INTEGRATION_TOKEN` 的"身份"搬进数据库，之后内部调用的 bearer 可以独立轮换，resolver 把它识别为
`service_principal:owner_integration`（P0-b1 分支）。`ownerAdmin`（P0-b2-B 起替代 `privilegedAuth`，并要求该主体解析到 `profiles.role='admin'` 的用户）、`resolveAuthorizedUser`、`resolveUserOrReject`（P0-b2-A 前为 `resolveUserIdOrOwner`）
在接受私有 bearer 的地方默认也接受它（`integrationToken: null` 同时关闭两者；显式 `principals` 优先），所以
`/api/understand` 这类"门 + 二次解析"的路由对两种凭据的答案相同；`knowledge-save` 旧入口同样接受。

1. 生成一个 43 字符 base64url 的新值（32 字节随机）：`openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`。**不要重用 `INTEGRATION_TOKEN`**（它不是这个形状，resolver 不会去查表）。
2. 算哈希：`printf '%s' "<明文>" | shasum -a 256 | cut -d' ' -f1`。
3. 以 admin 身份（`profiles.role='admin'`，即 A 的会话，或 service_role）执行：
   ```sql
   select public.admin_register_service_principal(
     'owner_integration', '<sha256 hex>', '{"users":["<OWNER_USER_ID>"]}'::jsonb, 'vercel owner_integration 2026-10');
   ```
   返回 `{"ok":true,"id":...}`；`ok:false, code:ACCESS_PRINCIPAL_EXISTS` 表示同一哈希已登记。
4. Vercel：新增 `OWNER_INTEGRATION_TOKEN=<明文>`。**先登记、后设置**：设置后内部调用立即改用它；未登记会得到 401。
5. 验证（生产，无内容）：
   - `curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer <明文>" -X POST https://osbornpa.com/api/knowledge-sync` → `200`（或 410/503 表示消费者状态，不是 401）。
   - 同一命令带随机 43 字符 → `401`。
   - `select kind, last_used_at from public.service_principal where kind='owner_integration';` 的 `last_used_at` 已更新。
6. 观察 7 天 `admin_principal_observation_summary()` 中 `legacy_integration` 归零后，再把 `INTEGRATION_TOKEN` 从环境删除（本机 CLI 同步改用明文；P0-b2 删除 resolver 步骤 4）。回滚：删掉 `OWNER_INTEGRATION_TOKEN` 即回到 `INTEGRATION_TOKEN`。

## 4. `INBOX_TOKEN` 轮换手册（owner 操作；发出任何邀请之前必须完成）

本 PR 之后，PA 里没有任何页面或服务端调用再**发送** `INBOX_TOKEN`；它只剩"入站比较"。所以轮换不会弄坏页面，只会让仍在用旧值的客户端得到 401。

1. **盘点仍持有旧值的客户端**：Chrome/Safari 剪藏扩展的设置、旧书签、Telegram bot 的 `HUMANER_INBOX_TOKEN`（仅当 `OSBORN_PA_INTEGRATION_TOKEN` 未设时才用到）、本机 `vault-watcher.mjs` 的 `.env.local`。
2. **先给自己签发个人凭据**：登录 `https://osbornpa.com/settings/clipper` → "生成新的剪藏凭据"（书签一个、每个扩展一个）。明文只显示这一次：把书签拖到书签栏；把"API URL + 凭据"填到 Chrome/Safari 扩展设置里。扩展协议没变，只是口令换了。
3. **生成新值**：`openssl rand -hex 32`。
4. **Vercel**：
   - `INBOX_TOKEN` 改为新值；
   - **删除 `NEXT_PUBLIC_INBOX_TOKEN`**（`/clip`、`/summary`、`/settings/clipper` 已不再读它；Reader 早已 session-only）；
   - 重新部署。
5. **Telegram bot**：若 `OSBORN_PA_INTEGRATION_TOKEN` 已设置，bot 不用 `INBOX_TOKEN`，无需改；否则把 `HUMANER_INBOX_TOKEN` 改成新值并重新部署（`apps/bot-telegram/deploy.sh`）。推荐趁机设置 `OSBORN_PA_INTEGRATION_TOKEN`。
6. **本机脚本**：`vault-watcher.mjs` 若仍在运行，`.env.local` 的 `INBOX_TOKEN` 改为新值（或改走 `INTEGRATION_TOKEN`）。
7. **验证**：
   - 旧值：`curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer <旧值>" -H 'Content-Type: application/json' -d '{"type":"text","content":"rotation probe","channel":"telegram"}' https://osbornpa.com/api/knowledge-save` → `401`（没有任何行写入）。
   - 个人凭据：同一命令换成 `/settings/clipper` 签发的明文 → `200`，返回体 `canonical.id` 非空；`/settings/clipper` 的"最近使用"更新。
   - 浏览器：登录后 `/clip` 粘贴一个链接 → "已保存"；退出登录后 → "请先登录"。
   - 旧书签点击 → 横幅"书签未带剪藏凭据"或 401；换成新书签正常。
8. 完成后在验收记录里写明日期；旧值不再出现在任何环境变量、脚本或设置里。

## 5. 非 owner 的行为（本 PR 的服务端规则）

- `knowledge-save` 解析用户后，若不是 A（`OWNER_USER_ID`），`createKnowledgeService.save` 直接走 `saveLegacyCapture`（`knowledge_capture_legacy`）：不直写 vault、不进 `articles_queue`、不调分类/标题模型。`saveKnowledge` 内部还有第二道闸（`ownerSideEffects`），忘传时按环境自行推导。
- `knowledge-sync` 的 `dequeue` 只取 `status='pending' AND user_id = OWNER_USER_ID` 的行；若队列里出现非 owner 的 `pending` 行，日志记一条计数（不含内容）。
- 规范入库（`knowledge_capture`）本身会给每个用户写一行 `status='waiting_for_body'` 的 `articles_queue`，并回 `materialization.sync_status='pending_sync'`：这是规范层按用户的物化合同（owner 的 capture-v2 入库同样如此），由该用户自己绑定的物化传输消费（P5），`knowledge-sync` 永远不取它。所以"非 owner 走 canonical"的含义是：不直写 owner 的 vault、不写旧的 `pending` 行、不调模型；不是"不留物化合同"。
- 判定失败即关闭：解析出用户但 `OWNER_USER_ID` 缺失或格式不对时，该用户按非 owner 处理；只有"没有解析出用户"的旧单租户路径保持原样（I1 由 P0-b2 收口）。
- 自动分析：`BRAIN_AUTO_ANALYSIS==='ima' && has_feature(userId,'brain_auto_analysis')`；A 持有该 grant（P0-a 引导），其他人默认关。
- `null` 用户（`OWNER_USER_ID` 未配置的单租户旧部署）不算"非 owner"，旧路径不变；I1 由 P0-b2 收口。
