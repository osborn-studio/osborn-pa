# IMA → PA 连接器（迁云 M5）

> **已被取代（2026-10-21，第二位用户第 2 阶段 P2-b）**：本文 §安装 描述的是单用户旧部署（共享 `~/.osborn/ima-connector/bin/`、
> 无参数的包装脚本、`com.osborn.ima-connector.plist`）。新的 `ops/bin/osborn-ima-connector.sh` **必须带 profile 参数**，
> 不能再用 `cp` 覆盖旧部署目录或沿用旧 plist，否则每次计划运行都会以状态 2 退出。新流程：
> `ops/release/build_ima_release.py` 构建版本目录 → `ops/cloud/install_ima_connector.py`（默认只写配置，`activate` 才启动）。
> 旧部署目录与旧 plist 在 A 迁移窗口内必须原样保留作回滚（第二位用户设计 §6）。


依据：owner 确认的 Brain 迁云方案（Osborn-brain-studio PR #41）第 M5 步；M6 补上专用 IMA 入库（§2a）。
M5 只交付代码、测试和安装材料，不改生产；启用在 M6。

## 1. 数据流与分工

```
IMA 知识库 ──(com.osborn.ima-kb-sync，北京时间 02:00，每天最多 10 篇)──▶
  /Volumes/AIMATE_WORK/osborn knowledge/IMA-KB-陈斌的知识库/*.md + _ima-kb-sync.json
    ──(com.osborn.ima-connector，每小时，Mac)──▶ POST https://osbornpa.com/api/knowledge-save
      ──▶ PA 规范层（规范 id、去重、摘要、标签）──▶ Brain / 本地 Obsidian 物化
```

- 连接器是采集端，保持“薄”：只忠实地把文章交给 PA，并在本地台账里记下发了什么、PA 怎么回答。
- 去重由 PA 负责：先按 `(user_id, channel="ima", external_id=IMA media id)`（有唯一索引兜底），
  再按规范化 URL（笔记按正文）。连接器的台账只用来避免重复请求，不作为是否重复的依据。
- 请求体沿用历史导入的 `buildImaPayload`（`apps/web/scripts/import-ima-note.mjs`）。

## 2a. 专用 IMA 入库（M6，owner 2026-09-28 选定）

M6 核对发现：生产的 `/api/knowledge-save` 走旧保存路径（未开 `KNOWLEDGE_LEGACY_INGEST_V2`），
它会给每篇新文章做一次模型分类，并建一个**没有正文修订**的 `content_item`，
云端 Brain 的 `enqueue` 因此拒绝（`BRAIN_NO_BODY`），之后也无法再走规范导入。
新采集管线（canonical capture）自身的放行门槛尚未满足，且开启后不可回退。
现有 1300 篇（含 IMA 1086 篇）都是经 `knowledge_legacy_import_apply` 规范导入后才可被 Brain 加工。

因此专用令牌的请求改走服务端函数 `public.knowledge_ima_import`
（迁移 `supabase/migrations/20260928120000_knowledge_ima_import.sql`，仅 service_role 可执行）。
在**一个事务**里：

1. 锁住 owner 的采集账户（与 capture / 历史导入同一把锁），先查重：external id → 规范化 URL（含 URL 别名）
   → 笔记正文；命中返回 `duplicate`；命中已删除的条目返回 `ITEM_REMOVED`，不复活。
2. 写旧表 `saved_urls` 投影（`channel=ima`、`tags={source/ima,connector/ima}`，无链接的笔记用
   `note://ima/<sha256(media id)>` + `note_clip`，`obsidian_path` 留空由 PA 定路径）。写入带精确的围栏许可，
   owner 以后启用旧表写围栏也照常工作。
3. 调用已审计的 `knowledge_legacy_import_apply`：建身份、别名、未核实正文修订、来源记录和导入回执。
   任何拒绝（正文过大、身份冲突、epoch 变化）连同第 2 步一起回滚。

结果与 1086 篇历史导入同形，Brain 的 `source` 直接接受；**不做模型分类、不联网、不打分、
不建物化或 Brain 任务**。Brain 加工仍需 owner 在 PA Reader 里逐篇点“分析”授权（owner 选定）。
其他令牌和渠道的保存路径不变。

HTTP 映射（`apps/web/app/api/lib/knowledge/ima-import.js`）：新建 200 `queued`（含 `canonical.item_id/revision_id`），
重复 200 `duplicate`（含 `duplicate_reason`），无正文 422 `IMA_BODY_REQUIRED`，正文过大 413 `CAPTURE_TOO_LARGE`，
身份需人工 409 `IDENTITY_REVIEW_REQUIRED` / `ITEM_REMOVED`，数据库不可用 503。连接器对应记为
ingested / duplicate / review / retry，连接器本身无需改动。
DB 测试：`apps/web/scripts/test-knowledge-ima-import-db.mjs`（本地一次性 PostgreSQL，已接入 CI）。

## 2. 专用令牌 `IMA_CONNECTOR_TOKEN`

Mac 上不能放权限最大的 `INTEGRATION_TOKEN`。`/api/knowledge-save` 新增一个只能做一件事的令牌：

| 规则 | 不满足时 |
|------|----------|
| 令牌已配置，且与 `INTEGRATION_TOKEN`、`INBOX_TOKEN` 都不同 | 不算凭据 → 401 |
| 请求体只含 `type content channel extracted external strategy` | 403 `IMA_CONNECTOR_SCOPE` |
| `channel` 必须是 `ima`，`type` 为 `url` 或 `text` | 403 |
| `external.id` 必须像 IMA media id（`[A-Za-z0-9][A-Za-z0-9_-]{0,255}`） | 403 |
| `strategy` 只能省略、`auto` 或 `skip`（不能覆盖已有条目） | 403 |
| 身份固定为 owner（`OWNER_USER_ID`），不看请求里的用户信息 | owner 未配置 → 503 |

检查都在保存之前完成；原有两种令牌的行为不变。实现见 `app/api/lib/auth/integration-auth.js`
（`imaConnectorBearer`、`imaConnectorScopeError`），测试见 `__tests__/ima-connector-token.test.js`。

## 2b. 新 IMA 文章自动分析（owner 2026-09-28 决定）

owner 决定新 IMA 文章不再逐篇点“分析”，改为常设授权；历史 1086 篇与其他渠道不在范围内。

- 开关：PA 环境变量 `BRAIN_AUTO_ANALYSIS=ima`（且 `BRAIN_MACHINE_ENABLED=owner`）。删除该变量即撤销授权。
- 触发：仅在专用令牌的请求**新建**文章（`queued`）后；重复文章不触发。
  依次调用 `brain_machine_access` 的 `source` 与 `enqueue`，模型固定 `deepseek-flash`，
  `authorization_id` 由内容修订 id 确定性生成（同一修订重试只对应一次授权、一个任务）。
- 入库已提交，分析入队的结果只作为附加字段 `analysis: {state: queued|skipped|error, job_id?, code?}` 返回，
  失败不改变入库结果；未入队的文章仍可在 Reader 手动授权。
- 费用上限仍由云端 Brain 的预算账本（累计 300 元）和 `max_jobs` 控制；实测约 0.05 元/篇。
- 代码：`apps/web/app/api/lib/brain-cloud/auto-analysis.js`；测试 `__tests__/brain-auto-analysis.test.js`、
  `__tests__/ima-connector-token.test.js`。

## 3. 连接器行为（`apps/web/scripts/ima-connector.mjs`）

- **候选**：同步状态里 `written: true` 的文章，台账里没有记录，或者到了重试时间的。
  按 `synced_at`、id 排序，每次最多处理 `--limit` 篇（默认 20，上限 200）；
  文件缺失或仍在变化的文章只是跳过，不占名额，所以不会挡住后面的文章。
  默认不按时间过滤；`--since` 仍可用来人为设定下限。
- **防止把历史全发一遍**：台账为空、又没给 `--since` 时，正式运行直接拒绝（`ledger_not_seeded`）；
  `--dry-run` 不受限制。台账先用 PA 里已有的 IMA id 播种（见 §5），这些文章会被记为 `duplicate/seeded`。
- **读取文件**：修改时间在 10 秒内的文件先跳过（`unstable`，下次再试）；读后再比一次，
  防止读到一半被改写；超过 2 MiB 的记为 review。frontmatter 缺失或 `media_id` 与状态键不一致也记为 review。
- **结果分类**：

| PA 回答 | 台账状态 | 之后 |
|---------|----------|------|
| 2xx `saved` / `queued` | `ingested` | 完成 |
| 2xx `duplicate*` | `duplicate` | 完成 |
| 401 / 403 | 不写台账 | **整轮停止**，退出码 3 |
| 408 / 425 / 429 / 5xx / 网络错误 | `retry` | 10 分钟起指数退避，最长 24 小时；第 8 次仍失败记为 `failed` |
| 其他 4xx、未知的 2xx | `review` | 等人工处理 |

- 输出一行 JSON 摘要：`posted ingested duplicate retry review failed`，以及 `would_post`、
  `review_items`（id 和原因）、`unstable`、`missing`、`changed_after_ingest`（配合 `--recheck-ingested`；只比较连接器自己读过、记有 sha256 的条目，播种条目没有基准，不参与）。
- 同一时间只允许一个实例（状态目录里的 `.lock`，进程已不存在时自动回收）；台账原子写入。
- 令牌文件权限必须是 0600，否则拒绝（`token_file_not_private`）。

## 4. 真实数据演练（2026-09-27，仅 dry run，未联网）

- 从 PA 生产库导出 `saved_urls` 中 `channel='ima'` 的 external_id：**1086** 个，播种到临时台账。
- 本地同步状态中已写入、而 PA 没有的文章：**73** 篇（按本地同步时间：2026-05 共 63 篇，2026-09 共 10 篇）。
  这说明不能按时间设下限：5 月同步到本地、但不在 9-21 导入批次里的文章会被漏掉。
- `--dry-run --limit 200` 结果：`would_post` **69**，`review_items` **4**，均为 `media_id_mismatch`。
- 这 4 篇的原因在 IMA 同步脚本：文件名只由标题生成，同名文章写到同一个文件，后写的覆盖先写的。
  目前有 28 个文件名被 2～3 篇文章共用。连接器拒绝把另一篇文章的内容用错误的 id 发给 PA，这是预期行为；
  修复属于 `~/Developer/ima-to-obsidian`（已另开任务），修好后这 4 篇会自动重新成为候选。
- 未播种的正式运行被拒绝（`ledger_not_seeded`），launchd 包装脚本在临时 HOME 下验证过。

## 5. M6 启用步骤（需 owner 决定后执行）

**费用**：入库本身不调用模型（§2a）。模型费用只发生在 owner 点“分析”之后的云端 Brain，
受 Brain 预算账本约束。

0. 先在生产库应用迁移 `20260928120000_knowledge_ima_import.sql` 并部署本版 PA。
1. owner 生成令牌并写入本机文件（令牌不要出现在终端输出、plist 或仓库里）：
   ```bash
   mkdir -p ~/.config/osborn-pa && (umask 077; openssl rand -hex 32 > ~/.config/osborn-pa/ima-connector.token)
   ```
2. owner 把同一个值配置为 Vercel 生产环境变量 `IMA_CONNECTOR_TOKEN`，并确认 `OWNER_USER_ID` 已配置，然后重新部署。
3. 部署内置盘上的副本（与 M4 备份拉取同理：launchd 不依赖某个工作区当前所在的分支）：
   ```bash
   mkdir -p ~/.osborn/ima-connector/bin && cp apps/web/scripts/ima-connector.mjs apps/web/scripts/import-ima-note.mjs ops/bin/osborn-ima-connector.sh ~/.osborn/ima-connector/bin/
   ```
4. 播种：按 §4 的查询导出 PA 的 IMA id 到文件，然后
   `node ~/.osborn/ima-connector/bin/ima-connector.mjs --state-dir ~/.osborn/ima-connector/state --seed-ledger <ids.txt>`。
5. 演练：同样的 `--state-dir`，加 `--sync-dir "<IMA 目录>" --dry-run --limit 200 --endpoint https://osbornpa.com/api/knowledge-save`，
   核对 `would_post` 数量。
6. 先小批量正式运行一次（`--limit 1`），在 PA 里确认这篇有 canonical item 和正文修订、
   Reader 能打开且“分析”可用（Brain `source` 返回 ok）；再装定时任务：
   ```bash
   cp ops/launchd/com.osborn.ima-connector.plist ~/Library/LaunchAgents/ && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.osborn.ima-connector.plist
   ```
   日志：`~/Library/Logs/osborn-ima-connector.log`。

## 6. 回滚

- 停任务：`launchctl bootout gui/$(id -u)/com.osborn.ima-connector`，删除 plist。
- 撤令牌：删除 Vercel 上的 `IMA_CONNECTOR_TOKEN` 并重新部署；专用令牌随即失效（401），连接器停在退出码 3。
  删除本机令牌文件。
- 撤入口：执行 `supabase/rollbacks/20260928120000_knowledge_ima_import.sql`（只删函数）。
- 已进入 PA 的文章是正常的 `channel=ima` 条目，与历史导入同形，无需回滚；台账可保留作记录。
