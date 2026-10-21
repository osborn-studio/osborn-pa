# 第 2 阶段：第二位用户的 IMA 导入 —— 实施规格

2026-10-21。上位设计 `docs/superpowers/specs/2026-10-09-second-user-design.md` §5、§9（决定 3：她的 IMA 凭据与连接器 token 放在 A 的 Mac、同一 macOS 账号；决定 5：第 1 阶段已开通评分与语义搜索）。前置：第 1 阶段已上线（#143–#146），两位受邀用户已建账号。

## 0. 现状（2026-10-21 代码地图）

两条流水线，三处代码：
1. **ima-to-obsidian**（`~/Developer/ima-to-obsidian/knowledge-scrape/`）：`daily-sync.sh` → `run-sync.py` → `scrape.mjs`，把 IMA 知识库拉成 Markdown 到 `/Volumes/AIMATE_WORK/osborn knowledge/IMA-KB-陈斌的知识库/`。`scrape.mjs` 已有 `--kb-id/--kb-name`（目标目录与状态文件随之变化），但 `VAULT_ROOT`（`:40`）、默认 KB（`:41-42`）、`ima_api.cjs` 路径（`:38`，在 `~/.hermes/skills/productivity/ima-skill/`，仓外）固定；`run-sync.py` 的状态文件（`:13`）、vault（`:14`）、A 的状态 JSON（`:21`）、写进 A vault 的状态笔记（`:41-58`）、**全局锁** `~/Library/Logs/ima-kb-sync.lock`（`:70`，第二实例会静默跳过）、凭据文件 `~/.config/ima/{client_id,api_key}`（`:79-80`）全部固定；`daily-sync.sh` 日志（`:14`）与北京时间 02/11/18 整点门（`:27`）固定；`configure-auth.py` 校验用 A 的 KB id（`:18`）、写死 `~/.config/ima/`（`:31`）。`ima_api.cjs` 已支持 `IMA_CLIENT_ID / IMA_API_KEY` 环境变量优先于文件（`:31-38`），`scrape.mjs:91` 的子进程继承环境——**因此不需要改仓外的 `ima_api.cjs`**。launchd `com.osborn.ima-kb-sync` 不在仓内。
2. **PA 连接器**（`apps/web/scripts/ima-connector.mjs` + `ops/bin/osborn-ima-connector.sh` + `ops/launchd/com.osborn.ima-connector.plist`）：脚本本身已参数化（`--sync-dir/--state-dir/--token-file/--endpoint/--since/--limit/--seed-ledger`，台账与锁按 state dir），但包装脚本写死 A 的 `SYNC_DIR/TOKEN_FILE/LOG`（`:19-23`），plist 一个标签。连接器不发 `X-PA-Capture-Protocol`，走旧入口。
3. **PA 服务端**：`knowledge-save/route.js:103,145`——IMA 导入只认环境变量 `IMA_CONNECTOR_TOKEN`，`p_user` 恒为 `OWNER_USER_ID`；旧入口主体名单（`:51-53`）没有 `api_token:ima_connector`，个人令牌会 401；capture-v2 入口虽认 `ima_connector` 但走 `persistCapture`，不走 `knowledge_ima_import`（无 media_id 去重）且受 `KNOWLEDGE_CAPTURE_V2=owner` 挡住；`issue_api_token('ima_connector')` 已存在但**没有任何页面或接口能签发**（`clipper-tokens.js:69,96` 只处理 `clipper`）。`knowledge_ima_import(p_user, p_article)`（`20260928120000`）本身完全按用户，幂等键 `(user, 'ima', media_id)`。

## 1. 目标与验收（§5.5）

- 两个导入器互不阻塞；她的文章只进她的账号；A 的 IMA 照常；她的日志只含计数与标题。
- 补一条：A 自己的 IMA 导入也改走个人 `ima_connector` 令牌，`IMA_CONNECTOR_TOKEN` 环境变量在验证后删除（§3.3 收口 legacy 凭据的延续）。

## 2. 工作包

| 包 | 仓 | 内容 |
|---|---|---|
| P2-a | PA | 服务端：个人 `ima_connector` 令牌进 IMA 导入路径；签发页面；`IMA_CONNECTOR_TOKEN` 退场 |
| P2-b | PA | 连接器：按 profile 的包装脚本与 plist 模板，首次运行引导 |
| P2-c | ima-to-obsidian | profile 化四个脚本 + `configure-auth.py --profile` + plist 模板 + 独立锁/日志/状态 |
| P2-d | 运维 | 为第二位用户建 profile、配凭据、种台账、装两个 launchd、验收 |

P2-a 与 P2-b/P2-c 可并行（不同仓/文件）；P2-d 最后。

## 3. P2-a：PA 服务端

### 3.1 旧入口接受个人 `ima_connector` 令牌
- `knowledge-save/route.js`：主体名单加 `api_token:['clipper','ima_connector']`。解析到 `ima_connector` 令牌时：`userId = 令牌的 user_id`，走现有 `importImaArticle(payload, { db, userId })`（即 `knowledge_ima_import(p_user=令牌用户)`），与 env 令牌路径**完全相同的载荷契约**（`buildImaPayload` 不变）。
- 环境变量 `IMA_CONNECTOR_TOKEN` 路径保留到 P2-d 验证完成；命中时记 `principal_observation(provenance='legacy_ima')`（已有）。P2-d 之后删除 env 与 `imaConnectorBearer()`。
- `ima_connector` 令牌**只**能走 IMA 导入分支（`channel='ima'`、`external.id` 必填）；它不能当 clipper 用：载荷缺 `external.id` 或 `channel ≠ 'ima'` → 400 `IMA_PAYLOAD_REQUIRED`。
- 授权：令牌用户必须持有 `knowledge_capture`（已是第 1 阶段默认）；否则 403。
- capture-v2 入口不动（本阶段不用）。

### 3.2 签发页面
- `/settings/clipper` 现页改为两段：`剪藏令牌`（现状）与 `IMA 连接器令牌`；`clipper-tokens.js` 的签发/列出/撤销泛化为 `kind ∈ {clipper, ima_connector}`（同一 `issue_api_token`），列表按 kind 分组，每种最多 10 个（库里已限）。令牌明文只显示一次（现状）。
- 文案说明：这个令牌交给运行连接器的机器；按 §9.3，第二位用户把它交给 A 放在 Mac 上。

### 3.3 测试
- 路由：`ima_connector` 令牌导入 → `knowledge_ima_import` 以令牌用户为 `p_user`；A 的文章不受影响；clipper 令牌发 IMA 载荷被拒；`ima_connector` 令牌发非 IMA 载荷被拒；无 `knowledge_capture` → 403；env 令牌仍为 owner 并被观测。
- 设置页：两种令牌签发/列出/撤销；信任边界基线对 `/api/knowledge-save` 的 B+ima_token 用例应为 B 自己的数据（新 fixture：B 的 `ima_connector` 令牌）。

## 4. P2-b：PA 连接器 profile 化

- `ops/bin/osborn-ima-connector.sh <profile>`：读 `~/.osborn/ima-connector/profiles/<profile>.env`（`SYNC_DIR`、`STATE_DIR`、`TOKEN_FILE`、`LOG`、可选 `LIMIT`），缺任一项即退出 2；无参数时等价于 `owner` profile（由 P2-d 为 A 生成，保持现行为）。
- `ops/launchd/com.osborn.ima-connector.plist` 改为模板 `com.osborn.ima-connector.<profile>.plist.tmpl`，安装脚本 `ops/cloud/install_ima_connector.py --profile <name> --sync-dir … --token-file …`（写 env 文件、渲染 plist、`launchctl bootstrap`，不打印令牌）。
- 首次运行：新用户在 PA 里还没有 IMA 文章，`--seed-ledger` 需要一个 id 列表；增加 `--bootstrap-empty`：仅当 state dir 无台账时允许，把台账初始化为空并记录 `bootstrapped_at`；之后照常。
- 日志只写计数与标题（现状；测试断言不含正文与 token）。

## 5. P2-c：ima-to-obsidian profile 化

- `knowledge-scrape/profile.py`（新，Python）与 `profile.sh`（新，bash）：读 `~/.config/ima-profiles/<name>.env`，键：`IMA_KB_ID`、`IMA_KB_NAME`、`IMA_VAULT_ROOT`、`IMA_CREDENTIAL_DIR`（含 `client_id`/`api_key` 两个 0600 文件）、`IMA_LOG_PREFIX`（如 `ima-kb-sync.<name>`）、`IMA_SYNC_HOURS`（如 `03`）。`IMA_PROFILE` 未设时等价于 `owner` profile（P2-d 为 A 生成，值 = 今天的硬编码）。
- `daily-sync.sh`：`LOG_FILE=~/Library/Logs/${IMA_LOG_PREFIX}.log`；小时门用 `IMA_SYNC_HOURS`；`--now` 不变。
- `run-sync.py`：`STATUS=~/Library/Logs/${IMA_LOG_PREFIX}-status.json`；锁 `~/Library/Logs/${IMA_LOG_PREFIX}.lock`（**每 profile 一把**）；状态 JSON 路径由 `IMA_VAULT_ROOT/IMA-KB-<name>/_ima-kb-sync.json`；状态笔记写到该 profile 的 vault（`000_System/Automation/IMA同步运行状态.md`），文本用 profile 的 KB 名与日志名；凭据检查改为 `IMA_CREDENTIAL_DIR/{client_id,api_key}`，并在调用 `scrape.mjs` 时把两者作为 `IMA_CLIENT_ID/IMA_API_KEY` 注入子进程环境（不落盘、不打印）。
- `scrape.mjs`：`VAULT_ROOT = process.env.IMA_VAULT_ROOT ?? 现值`；默认 KB 由 `IMA_KB_ID/IMA_KB_NAME` 覆盖（`--kb-*` 仍优先）；`ima_api.cjs` 路径可由 `IMA_API_CJS` 覆盖（默认不变）。
- `configure-auth.py --profile <name> --kb-id <id>`：校验用传入的 KB id；写入 `IMA_CREDENTIAL_DIR`（0700/0600）；无 `--profile` 时行为不变。
- `ops/launchd/com.osborn.ima-kb-sync.<name>.plist.tmpl` + 安装脚本（渲染 `IMA_PROFILE=<name>`，北京 03:00 对应的洛杉矶整点对）。
- 测试：`node --test` / `pytest` 覆盖 profile 解析、锁名、路径推导、凭据注入（断言子进程 env 含变量且日志无值）；对 A 的 `owner` profile 做"路径逐字相同"的回归断言。

## 6. P2-d：运维顺序

1. 第二位用户在 ima.qq.com 生成 Client ID/API Key，交给 A；A 在 Mac 上 `configure-auth.py --profile <name> --kb-id <她的KB>`。
2. 她在 PA `/settings/clipper` 签发 `IMA 连接器令牌`，交给 A；A 写入 `~/.config/osborn-pa/ima-connector.<name>.token`（0600）。
3. A 用安装脚本装 `com.osborn.ima-kb-sync.<name>`（北京 03:00）与 `com.osborn.ima-connector.<name>`（每小时）；`--dry-run` 各跑一次。
4. 首次：`daily-sync.sh --now`（她的 KB 落盘到 `/Volumes/AIMATE_WORK/<name> knowledge/IMA-KB-<她的KB>/`）→ 连接器 `--bootstrap-empty --dry-run` → 实跑。
5. 验收 §1：她的资料库只多她的文章；A 的库、vault、Notion、Telegram 无变化；两个 launchd 日志各自独立；`principal_observation` 中她的导入为 `api_token:ima_connector`。
6. A 自己也切到个人令牌（`owner` profile），验证一轮后删除 `IMA_CONNECTOR_TOKEN`。

## 7. 安全
- 她的 IMA 凭据与 PA 令牌只在 A 的 Mac 上、0600、不进任何日志与备份清单（`~/.config/ima-profiles/`、`~/.config/osborn-pa/` 加入 Time Machine 排除清单与 backup 作业排除）。
- 连接器只持 `ima_connector` 令牌，服务端把它限定在 IMA 导入分支（§3.1）。
- 日志不含正文、不含令牌（测试断言）。
