# 第 2 阶段：第二位用户的 IMA 导入 —— 实施规格

2026-10-21。上位设计 `docs/superpowers/specs/2026-10-09-second-user-design.md` §5、§9（决定 3：她的 IMA 凭据与连接器 token 放在 A 的 Mac、同一 macOS 账号；决定 5：第 1 阶段已开通评分与语义搜索）。前置：第 1 阶段已上线（#143–#146），两位受邀用户已建账号。
审计：Codex gpt-6-astra r1 → 4 P1（capture-v2 旁路导入边界；同用户 cookie + 令牌时解析返回会话、令牌种类丢失；profile 没有与租户/来源绑定，拷错目录会把 A 的文章上传成 B 的；显式 profile 仍可回落到 A 的凭据与默认路径）+ 6 P2（A 的迁移顺序；首次运行命令选错 profile；空台账引导语义；备份排除漏掉真正的凭据目录；失败日志会带上游内容；验收依赖不存在的遥测），全部并入下文。r2 → 4 P2（KB 名校验要用元数据接口 `get_knowledge_base`；A 迁移前必须先签发并安装个人令牌；回滚方案要还原脚本/台账/旧凭据；验收计数要按结果分类而不是对台账新增数），已并入 §5、§6。r4 → 3 P2（首次配置与无回落互相死锁；安装脚本自动 bootstrap 破坏 §6 顺序；回滚共享脚本会连带破坏 B），已并入 §4、§5、§6。r5 → 2 P2（whoami 未校验 `kind`；launchd 模板固定 03 点与 A 的 02/11/18 小时门冲突），已并入 §4、§5。r6 → 1 P2（发布物清单漏传递依赖，包装脚本仍固定共享 bin 路径），已并入 §6 第 0.c/0.d 步。r7 → 1 P2（回滚方案两种表述不等价），§6 回滚段改为唯一方案：原目录保留为旧运行环境。r8 → 1 P2（`ima_api.cjs` 仍默认走共享 Hermes 路径，且其运行时读同目录 `meta.json`），已并入 §5。r9 → 1 P2（个人令牌分支漏掉导入后的自动分析触发），已并入 §3.1 第 4 项。r10 → 2 P2（自动分析条件应复用 `autoAnalysisEnabled` 而非 `featureEnabled`；回滚覆盖快照会漏导窗口内文章），已并入 §3.1、§6。r11 → 1 P2（转换失败兜底仍会用旧快照覆盖），已并入 §6 回滚段。r13 → 1 P2（正常认领路径也不写 `synced_at`，是现有 bug），已并入 §5。r14 → 1 P2（已落盘但未登记到状态文件的 Markdown 在直接回滚时漏掉），已并入 §6 回滚段。r15 → 2 P2（补建条目要写 `filename` 而非 `path`；已登记为失败但重试落盘的条目要一并核对），已并入 §6 回滚段。r12 → 1 P2（认领条目只有 `adopted_at`、无 `synced_at`，向下转换需补齐），已并入 §6 回滚段。r3 → 4 P2（`--kb-*`/旧默认值仍留回落口；旧状态文件缺 `profile` 头部无迁移规则；回滚清单漏 IMA 流水线脚本且凭据删除条件自相矛盾；同步目录示例写成 KB id 而实际按清洗后的 KB 名），已并入 §5、§6。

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

### 3.1 `ima_connector` 令牌的分发规则（在任何协议判断之前）
- `knowledge-save/route.js` 新增**第一步**：读取 bearer；若它是 `api_tokens` 行且 `kind='ima_connector'`（`resolveApiToken`，不经过会话合并），则：
  1. 若同时带会话 cookie 且会话用户 ≠ 令牌用户 → 409 `PRINCIPAL_CONFLICT`；会话用户 = 令牌用户时**仍按令牌处理**（令牌种类决定处理器，不被 `resolveUserId` 的"同用户返回会话主体"规则抹掉，r1 P1-2）。
  2. 请求带 `X-PA-Capture-Protocol` 头 → 400 `IMA_LEGACY_ONLY`（`ima_connector` 令牌永远不进 capture-v2，r1 P1-1）。
  3. 载荷必须 `channel='ima'` 且 `external.id` 非空，否则 400 `IMA_PAYLOAD_REQUIRED`；令牌用户必须持有 `knowledge_capture`，否则 403。
  4. 走 `importImaArticle(payload, { db, userId: 令牌用户 })` → `knowledge_ima_import(p_user=令牌用户)`，载荷契约与 env 令牌路径相同（`buildImaPayload` 不变）。**导入后的处理两种令牌共用**（r9 P2-1）：把现有 `if (imaConnector) { autoAnalysisEnabled … autoAnalyzeSaved }` 抽成 `afterImaImport(result, userId)`，个人令牌与 legacy 分支都调用；条件 = 导入结果为新增且 `status === 'queued'` ∧ **`autoAnalysisEnabled(userId)`**（现有函数：`BRAIN_AUTO_ANALYSIS='ima'` ∧ 用户持有 `brain_auto_analysis` grant；不用 `featureEnabled`，后者在 `ima` 模式只判 owner，r10 P2-1）→ 触发分析；重复导入（`duplicate`）不触发。测试：A 切到个人令牌后文章仍进入分析队列；A 保留导入权限但撤销 `brain_auto_analysis` grant → 入库不入队；B 无授权 → 入库但不入队；同一篇重复导入只触发一次。
- 这一步放在现有 capture-v2 分发（`route.js:98-100`）**之前**，所以 `KNOWLEDGE_CAPTURE_V2` 的任何值都不影响 IMA 导入。
- `IMA_CONNECTOR_TOKEN` 环境变量路径保留到 P2-d 第 6 步验证完成；命中时记 `principal_observation(provenance='legacy_ima')`（已有）。验证后删除 env 与 `imaConnectorBearer()`；此后只有个人令牌。
- clipper 令牌发 IMA 载荷（`channel='ima'`）→ 400 `IMA_TOKEN_REQUIRED`：IMA 导入只接受 `ima_connector` 种类。
- 新只读接口 `GET /api/api-token/whoami`：仅接受 `api_token` bearer，返回 `{ user_id, kind, label, token_id }`，不返回其他数据；连接器用它做绑定校验（§4）。

### 3.2 签发页面
- `/settings/clipper` 现页改为两段：`剪藏令牌`（现状）与 `IMA 连接器令牌`；`clipper-tokens.js` 的签发/列出/撤销泛化为 `kind ∈ {clipper, ima_connector}`（同一 `issue_api_token`），列表按 kind 分组，每种最多 10 个（库里已限）。令牌明文只显示一次（现状）。
- 文案说明：这个令牌交给运行连接器的机器；按 §9.3，第二位用户把它交给 A 放在 Mac 上。

### 3.3 测试
- 路由矩阵：{B 的 ima 令牌, A 的 ima 令牌, clipper 令牌, env 令牌, 无凭据} × {无 cookie, 同用户 cookie, 异用户 cookie} × {无协议头, capture-v2 头} × {IMA 载荷, 非 IMA 载荷, 缺 external.id}：断言处理器、`p_user`、状态码；特别是"同用户 cookie + ima 令牌 + 非 IMA 载荷 → 400"，"异用户 cookie + 令牌 → 409 且无写入"，"capture-v2 头 + ima 令牌 → 400 且 `persistCapture` 未被调用"。
- 去重：A 与 B 各导入同一 `media_id` → 两条独立记录，各在各的账号；同一用户重复 → 幂等。
- 无 `knowledge_capture` 授权（撤销后）→ 403；令牌被撤销 → 401。
- `whoami`：只认 api_token bearer；会话/其他 bearer → 401；不含用户邮箱以外的任何数据（只 `user_id/kind/label/token_id`）。
- 设置页：两种令牌签发/列出/撤销；信任边界基线对 `/api/knowledge-save` 增加 B 的 `ima_connector` 令牌 fixture（B 的数据进 B 的库；带 A 的 cookie → 409）。

## 4. P2-b：PA 连接器 profile 化（含租户绑定）

- 包装脚本 `ops/bin/osborn-ima-connector.sh <profile>`（**参数必填**，无默认 profile）：读 `~/.osborn/ima-connector/profiles/<profile>.env`，键 `SYNC_DIR`、`STATE_DIR`、`TOKEN_FILE`、`LOG`、`EXPECTED_USER_ID`、`EXPECTED_KB_ID`、可选 `LIMIT`；缺任一项退出 2。
- **profile 注册表** `~/.osborn/ima-connector/profiles/index.json`：安装脚本写入 `{profile → {sync_dir, state_dir, token_file}}`，并拒绝任一路径已被其他 profile 使用（r1 P1-3）。
- **绑定校验（每次运行、发任何请求之前）**：连接器调用 `GET /api/api-token/whoami`，断言 `user_id === EXPECTED_USER_ID` **且** `kind === 'ima_connector'`（r5 P2-1），否则分别以 `token_user_mismatch` / `token_kind_mismatch` 退出 3，**不改台账**；该检查在上传、`init --empty`、`--seed-ledger` 之前都执行。测试：同一用户误装 clipper 令牌 → 退出 3、台账字节不变；换成正确令牌后同一批文章全部导入（没有被标成 `review`）。读取 `<SYNC_DIR>/_ima-kb-sync.json` 的 `kb_id`（P2-c 让状态文件携带）并断言 `=== EXPECTED_KB_ID`，否则 `kb_mismatch` 退出 3。台账 `ledger.json` 加头部 `{ version: 2, bound_user_id, bound_kb_id, bound_sync_dir, bootstrapped_at }`，首次运行写入，之后每次比对，任一不同即拒绝运行（防拷错台账）。版本 1 台账（A 的现有台账）在 P2-d 迁移时补头部。
- **初始化**：`ima-connector.mjs init --empty`（新子命令，独占锁、真实写入，不受 `--dry-run` 影响）：仅当 state dir 没有台账时创建 `{ version: 2, …, entries: {} }`；`--seed-ledger` 保留给有存量的用户。普通运行遇到"无台账"仍然 `ledger_not_seeded`；`--dry-run` 永不写入（r1 P2-7）。
- 日志契约：只写 `{profile, run_id, counts, titles≤120字}` 与允许列表错误码（`token_user_mismatch / kb_mismatch / ledger_not_seeded / http_<status> / network`），不写响应体与令牌；测试向假服务器响应里注入哨兵字符串并断言日志与台账都不含它。
- plist 模板 `ops/launchd/com.osborn.ima-connector.<profile>.plist.tmpl` + `ops/cloud/install_ima_connector.py --profile <name> --sync-dir … --token-file … --expected-user-id … --expected-kb-id …`：**默认只**写 env、校验注册表、渲染 plist 到 `~/Library/LaunchAgents/`（不 bootstrap，r4 P2-2）；`--self-check` 只跑一次 `--dry-run`（不写台账、不上传）；显式子命令 `activate --profile <name>` 才 `launchctl bootstrap`（已加载则先 `bootout` 再 `bootstrap`，幂等），`deactivate` 对称；重复安装覆盖同名 profile 的 env/plist 但拒绝改动 `SYNC_DIR/STATE_DIR`（防止换目录继承台账）。不打印令牌。IMA 侧 `install_ima_profile.py` 同样默认不激活，`activate` 子命令才 bootstrap。

## 5. P2-c：ima-to-obsidian profile 化

- `knowledge-scrape/profile.py`（新，Python）与 `profile.sh`（新，bash）：读 `~/.config/ima-profiles/<name>.env`，键：`IMA_KB_ID`、`IMA_KB_NAME`、`IMA_VAULT_ROOT`、`IMA_LOG_PREFIX`（如 `ima-kb-sync.<name>`）、`IMA_SYNC_HOURS`（如 `03`）。凭据目录**固定**为 `~/.config/ima-profiles/<name>/`（`client_id`、`api_key` 两个 0600 文件），不可配置（r1 P2-8）。
- **两种加载模式**（r4 P2-1）：`loadProfile(mode)`——`config` 模式只校验 profile env 的键完整（`configure-auth.py`、`--print-sync-dir`、`install_*` 使用，不要求凭据存在、不访问 IMA）；`run` 模式在此之上要求凭据文件存在且非空（`daily-sync.sh / run-sync.py / scrape.mjs` 抓取路径使用）。`configure-auth.py --profile <name>` 以 `config` 模式加载，用本次输入的 Client ID/API Key 调 IMA 校验 profile 的 KB，成功后写入凭据目录；它是唯一允许在凭据缺失时运行的脚本。测试：从空凭据目录开始的完整初始化（建 profile → configure-auth → 首次同步）跑通。
- **无回落**（r1 P1-4）：`IMA_PROFILE` 未设 → 所有脚本立即退出 2（"profile required"）；P2-d 为 A 生成 `owner` profile 并把 launchd 改为显式 `IMA_PROFILE=owner`。显式 profile 的每个键都必填，凭据文件必须存在且非空；`run-sync.py` 只在校验通过后把 `IMA_CLIENT_ID/IMA_API_KEY` 注入子进程环境（值非空，`ima_api.cjs` 因而不会回落到 `~/.config/ima/`）；`scrape.mjs` 直接调用时同样要求 `IMA_PROFILE` 且 `IMA_CLIENT_ID/IMA_API_KEY` 非空，否则退出 2。`~/.config/ima/` 旧目录在 P2-d 第 6 步后删除。
- **KB 绑定**：`scrape.mjs` 启动时调元数据接口 `get_knowledge_base`（`ids:[IMA_KB_ID]` → `infos[0].name`）校验 KB 存在且名称 = `IMA_KB_NAME`，不符退出 3（空 KB 也能通过，因为不依赖内容列表）；状态文件 `_ima-kb-sync.json` 增加头部 `{ kb_id, kb_name, profile }`，与 profile 不符则拒绝写入（供连接器比对，§4）。
- **认领条目补 `synced_at`**（r13 P2-1，修现有 bug）：`scrape.mjs:296` 文件认领分支除 `adopted_at` 外同时写 `synced_at`（取 Markdown frontmatter 时间字段，否则文件 mtime，ISO 8601；与 §6 回滚段的 `downgrade_state.py` 共用同一个 `recoverSyncedAt(file)` 函数）；启动时对状态文件里 `written=true && !Date.parse(synced_at)` 的存量条目做同样修复（原子写回，`--dry-run` 只报告）。连接器 `selectCandidates()` 不改（仍要求可解析的 `synced_at`）。测试：落盘后、状态提交前中断 → 重跑认领 → 不回滚直接运行连接器 → 该条目被选中并成功导入，重复运行幂等；存量无 `synced_at` 条目在下一次运行后可被导入。
- **旧状态文件迁移**（r3 P2-2）：A 现有 `_ima-kb-sync.json` 没有 `profile` 头部。规则：`scrape.mjs` 遇到**无头部**的状态文件时，只有在 `state.kb_id == profile.IMA_KB_ID && state.kb_name == profile.IMA_KB_NAME && 文件所在目录 == syncDirFor(profile)` 三者同时成立时，才原子（同目录临时文件 + rename）补写 `{kb_id, kb_name, profile}` 头部并保留全部 `items`；任一不符或头部存在但 `profile` 不同 → 退出 3（`state_profile_mismatch`），绝不认领。P2-d 第 0.d 步的 `--dry-run` 会报告将补头部，实跑补写。测试：存量状态文件迁移成功、KB 不符拒绝、已有不同 profile 头部拒绝、`items` 逐字保留。
- `daily-sync.sh`：`LOG_FILE=~/Library/Logs/${IMA_LOG_PREFIX}.log`；小时门用 `IMA_SYNC_HOURS`；`--now` 不变。
- `run-sync.py`：`STATUS=~/Library/Logs/${IMA_LOG_PREFIX}-status.json`；锁 `~/Library/Logs/${IMA_LOG_PREFIX}.lock`（**每 profile 一把**）；状态 JSON 路径由 `IMA_VAULT_ROOT/IMA-KB-<name>/_ima-kb-sync.json`；状态笔记写到该 profile 的 vault（`000_System/Automation/IMA同步运行状态.md`），文本用 profile 的 KB 名与日志名；凭据检查改为 `IMA_CREDENTIAL_DIR/{client_id,api_key}`，并在调用 `scrape.mjs` 时把两者作为 `IMA_CLIENT_ID/IMA_API_KEY` 注入子进程环境（不落盘、不打印）。
- `scrape.mjs`（r3 P2-1，**单一配置来源**）：启动即 `loadProfile()`（与 `profile.py` 同一解析规则，读 `IMA_PROFILE` 指向的 env），`VAULT_ROOT`、KB id、KB 名**只**来自 profile，删除旧的硬编码默认值；`--kb-id/--kb-name` 参数保留但必须与 profile 相等，否则退出 2（`profile_kb_conflict`），不再有 CLI 优先；元数据校验、抓取、目录推导、状态头部都使用同一个已校验的 `profile` 对象。目录推导抽成导出函数 `syncDirFor(vaultRoot, kbName)`（现有清洗规则原样搬入，不改行为）并提供 `--print-sync-dir`，供安装脚本复用（§6 第 2 步）。`ima_api.cjs` 路径（r8 P2-1）：**默认改为发布目录内的副本** `$(dirname scrape.mjs)/ima_api.cjs`，不再默认指向共享 Hermes 路径；`IMA_API_CJS` 只作显式覆盖。`ima_api.cjs` 运行时读取同目录 `meta.json`（版本号，静态 import 扫描看不到），因此发布清单必须显式包含 `meta.json` 并参与 sha256 校验，发布脚本对「运行时读取的同目录文件」维护一个显式附加列表（`meta.json` 为首项）。验证：在共享 Hermes 路径不可访问、更新检查缓存为空的干净环境下跑一次完整调用链（版本不得为 `unknown`，上游返回有效版本时不触发更新错误）。
- `configure-auth.py --profile <name>`：`--profile` **必填**；校验用 profile 的 KB id（不接受 `--kb-id`）；写入该 profile 的凭据目录（0700/0600）。
- `ops/launchd/com.osborn.ima-kb-sync.<name>.plist.tmpl` + 安装脚本：渲染 `IMA_PROFILE=<name>`，`StartCalendarInterval` 由该 profile 的 `IMA_SYNC_HOURS`（北京小时列表，如 `02,11,18` 或 `03`）生成——每个北京小时输出 PST 与 PDT 两个洛杉矶整点，共 `2 × N` 个触发项；`daily-sync.sh` 的小时门在真实触发时再按北京时间过滤，所以多出的触发项只是空跑（r5 P2-2）。owner profile 保留 `02,11,18`（§0 现状），B 用 `03`。测试：对 PST 与 PDT 两个日期各断言生成的触发时刻换算回北京时间都落在 `IMA_SYNC_HOURS` 内，且每个小时门至少有一个触发项命中。
- **日志契约**（r1 P2-9）：`scrape.mjs` 的错误路径（`:93,104,258,304,474,534`）改为允许列表错误码 + 标题（≤120 字）+ 计数；上游错误体、子进程 stderr、图片 URL、堆栈只进 `--verbose` 的本地调试输出，**不进**日志文件与状态文件；`run-sync.py` 不再原样转发子进程输出，只转发允许列表行。测试：向假 IMA API 的错误体、畸形 JSON、子进程 stderr 注入哨兵，断言日志与状态文件不含。
- 测试：`node --test` / `pytest` 覆盖 profile 解析、缺键/空凭据拒绝、锁名、路径推导、凭据注入（断言子进程 env 含变量且日志无值）、KB 绑定失败；对 A 的 `owner` profile 做"路径逐字相同"的回归断言（从当前安装升级）。

## 6. P2-d：运维顺序（含 A 的迁移与回滚，r1 P2-5/P2-6）

0. **A 先迁移**（顺序严格）：
   a. A 在 `/settings/clipper` 签发自己的 `IMA 连接器令牌`，写入 `~/.config/osborn-pa/ima-connector.owner.token`（0600）；`ima-connector.mjs whoami --token-file …` 断言 `user_id = A、kind = ima_connector`。
   b. 生成 `owner` profile：IMA `~/.config/ima-profiles/owner.env`（现有 KB/vault/日志名）+ 把 `~/.config/ima/{client_id,api_key}` 复制到 `~/.config/ima-profiles/owner/`；连接器 `profiles/owner.env` 指向现有 `SYNC_DIR/state`，`TOKEN_FILE` = 上一步的个人令牌，`EXPECTED_USER_ID = A`。
   c. `launchctl bootout` 旧标签 `com.osborn.ima-kb-sync`、`com.osborn.ima-connector`；旧 plist 移到 `~/Library/LaunchAgents/_retired/`；**两条流水线**的旧版本整体快照到 `~/.osborn/rollback/<date>/`（r3 P2-3）：**完整发布物**（r6 P2-1）——PA 连接器：`osborn-ima-connector.sh`、`ima-connector.mjs`、`import-ima-note.mjs` 及其 `import` 的全部模块；IMA 流水线：`daily-sync.sh`、`run-sync.py`、`scrape.mjs`、`configure-auth.py`、`ima_api.cjs`、`retry-policy.mjs`、`sync-safety.mjs`、`naming.mjs`、`profile.py/.sh` 及 `package.json + package-lock.json`；发布脚本 `ops/release/build_ima_release.py` 用 `node --print` 解析每个入口的静态 `import` 图自动生成清单，`npm ci --omit=dev` 到发布目录内的 `node_modules`，产出 `MANIFEST.json`（每个文件的发布内路径 + sha256 + 版本号）；台账复制一份 `ledger.v1.json`，状态文件复制一份 `_ima-kb-sync.v1.json`，再分别补 v2 头部 / `profile` 头部。
   d. 部署完整发布物到**按版本隔离的目录** `~/.osborn/releases/<version>/`（按 `MANIFEST.json` 逐文件 sha256 校验；每个 profile 的 plist 固定引用自己的版本目录；**包装脚本从自身所在目录解析入口**——`osborn-ima-connector.sh` 用 `$(dirname "$0")/ima-connector.mjs`，`daily-sync.sh` 同理，删除对 `~/.osborn/ima-connector/bin/` 等共享路径的引用，r4 P2-3 / r6 P2-1）→ 验证：把发布目录复制到一个脱离原 checkout、无共享 bin 的空目录里以 `--dry-run` 启动成功；A 回滚期间用 `ps`/日志断言 B 的两个任务实际执行路径仍在新版本目录 → `install_ima_connector.py --profile owner … --self-check`（dry-run）→ `IMA_PROFILE=owner daily-sync.sh --now --dry-run` → bootstrap `*.owner` 两个标签。
   e. 验证一轮真实运行（A 的新文章只以个人令牌进入；Vercel 日志无 `legacy_ima` 观测）。
   **回滚（窗口内，唯一方案，r7 P2-1）**：A 的原部署目录 `~/.osborn/ima-connector/bin/` 与 IMA 流水线原目录在迁移期间**原样保留、不得改写**（它们就是旧运行环境；0.c 的快照只是额外保险，`MANIFEST.json` 用来在回滚前校验原目录未被改动）；新发布物只进 `~/.osborn/releases/<version>/`，owner 与 B 的新 plist 都只引用版本目录。回滚 A = bootout `*.owner` 标签 → 按 `MANIFEST.json` 校验原目录（不符则从快照恢复）→ **向下转换**而不是覆盖（r10 P2-2）：`ops/release/downgrade_state.py` 读停机时刻的最新 `_ima-kb-sync.json` 与 `ledger.json`，**先扫描同步目录**里全部 Markdown（r14 P2-1；`scrape.mjs` 每 5 条才保存状态，所以可能有已落盘未登记的文件）：按 frontmatter `media_id` 对照 `items` 做**全量一致性核对**（r15）：未登记的文件补建条目 `{written:true, filename:<同步目录内文件名，与旧格式一致>, synced_at: recoverSyncedAt(file), adopted_at: now}`（旧连接器 `selectCandidates()` 读的是 `item.filename`，不是 `path`）；已登记但 `written!=true` 的条目（`retry-policy.mjs` 保留的失败记录）若目录里存在同 `media_id` 的文件 → 改为 `written:true` 并补 `filename/synced_at`、清除失败字段；同一 `media_id` 多个文件 → 转换失败；然后去掉 v2/`profile` 头部、保留全部 `items`/`entries` 及其 `synced_at`/`adopted_at`/结果类别字段；对 `written=true` 但 `synced_at` 缺失或不可解析的条目（`scrape.mjs:296` 文件认领分支产物，落盘后、状态提交前中断即会出现）**补齐 `synced_at`**：优先取该条目对应 Markdown 的 frontmatter 时间字段并校验可解析，否则取该文件的 mtime（ISO 8601），两者都不可得 → 转换失败（r12 P2-1）；写成旧格式；**转换失败 → 停止回滚**（保留最新状态与台账，不启动旧任务，人工处理），不允许用迁移前 `*.v1.json` 快照覆盖（r11 P2-1；快照只用于 `MANIFEST.json` 校验不符时恢复原目录脚本，与状态/台账无关）→ bootstrap `_retired/` 里的旧 plist（固定引用原目录、不带 `IMA_PROFILE`）→ 跑一次旧 `daily-sync.sh --now` 与旧连接器确认。演练新增：(a) 同步落盘后、连接器上传前回滚，断言这些文章最终全部导入（不会因 `written=true` 且无 `synced_at` 被永久跳过）；(b) 强制 `downgrade_state.py` 失败 → 回滚停止、旧任务未启动、状态文件未被改动；(c) 落盘后、状态提交前中断 → 新 `scrape.mjs` 认领 → 回滚 → 旧连接器 `selectCandidates()` 选中并成功上传该条目；(d) 落盘后、状态提交前中断 → **不**运行新脚本、直接回滚 → `downgrade_state.py` 从目录补建条目 → **用旧版连接器**验证 `selectCandidates()` 选中并上传成功；(e) 已有失败记录 → 重试落盘 → 状态提交前中断 → 直接回滚 → 旧连接器成功导入。不存在「只改 plist 指向」的回滚；B 的任务不受影响，因为她从未使用原目录。回滚前提是旧凭据 `~/.config/ima/` 与 Vercel `IMA_CONNECTOR_TOKEN` 仍在，所以二者与原目录的删除条件统一为**第 6 步：验证通过且窗口（7 天）结束**，三者缺一不删。演练两次：(1) 只有 A 时迁 → 滚 → 再迁；(2) A、B 都已启用后回滚 A——用 `ps` 与日志同时断言 A 实际执行的入口与模块路径都在原目录、B 的都在新版本目录。记录在运维笔记。
1. 第二位用户在 ima.qq.com 生成 Client ID/API Key，交给 A；A 先建 profile：`install_ima_profile.py --profile <name> --kb-id <她的KB> --kb-name <名> --vault-root "/Volumes/AIMATE_WORK/<name> knowledge"`（创建 vault 根目录、profile env、凭据目录 0700），再 `configure-auth.py --profile <name>`（校验用 profile 的 KB id，写入 profile 凭据目录）。
2. 她在 PA `/settings/clipper` 签发 `IMA 连接器令牌`，交给 A；A `install_ima_connector.py --profile <name> --ima-profile <name> --token-file ~/.config/osborn-pa/ima-connector.<name>.token --expected-user-id <她的uuid>`（令牌文件 0600）。`--sync-dir` 与 `--expected-kb-id` **不手填**（r3 P2-4）：安装脚本读 IMA profile，`EXPECTED_KB_ID = IMA_KB_ID`，`SYNC_DIR = syncDirFor(IMA_VAULT_ROOT, IMA_KB_NAME)`（调用 `scrape.mjs --print-sync-dir` 复用同一清洗规则，不在 Python 里重写）；安装脚本断言该目录存在或在第 3 步首次同步后存在。测试：含空格 / 斜杠 / 全角字符的 KB 名，安装脚本得到的目录与 `scrape.mjs` 实际写入目录逐字相同。
3. 首次：`IMA_PROFILE=<name> daily-sync.sh --now`（落盘并写状态头部）→ `osborn-ima-connector.sh <name>` 前先 `ima-connector.mjs init --empty`（显式 profile 路径）→ 包装脚本 `--dry-run` → 实跑。
4. 装两个 launchd：`com.osborn.ima-kb-sync.<name>`（北京 03:00）、`com.osborn.ima-connector.<name>`（每小时）。
5. 验收 §1：连接器每次运行输出结果报告 `{inserted:[ids], duplicate:[ids], failed:[codes]}`（台账条目也记录结果类别）；断言 `inserted` 的每个 id 在 PA 中 `user_id = 她` 且 `channel='ima'`（只读 SQL 按 id 查），`duplicate` 不新增行；A 的库、vault、Notion、Telegram 前后计数相同；两个 launchd 日志各自独立。`last_used_at` 与 `principal_observation` 都不作为证据（前者被 `whoami` 更新，后者只记 legacy）。
6. A 的 `owner` profile 已在第 0 步切到个人令牌；**验证通过且 7 天窗口结束**后，同一天删除 Vercel 的 `IMA_CONNECTOR_TOKEN`、本机 `~/.config/ima/`，并在 PA 下线 legacy 分支（§3.1 的 `IMA_LEGACY_ONLY` 保留为已下线的拒绝码）。同一天删除原部署目录 `~/.osborn/ima-connector/bin/` 与 IMA 流水线原目录；之后 `rollback/<date>/` 快照不再可用于回滚，归档即可。

## 7. 安全
- 她的 IMA 凭据与 PA 令牌只在 A 的 Mac 上、0600、不进任何日志与备份清单：凭据目录固定在 `~/.config/ima-profiles/<name>/`，令牌固定在 `~/.config/osborn-pa/`；安装脚本对这两个目录 `tmutil addexclusion` 并用 `tmutil isexcluded` 验证，写入前校验权限（已有目录也修正到 0700/0600），临时文件只在同目录内生成后 rename。
- 连接器只持 `ima_connector` 令牌，服务端把它限定在 IMA 导入分支（§3.1）。
- 日志不含正文、不含令牌（测试断言）。
