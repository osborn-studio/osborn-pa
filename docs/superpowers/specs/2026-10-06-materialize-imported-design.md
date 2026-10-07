# 规范层落地 Obsidian：导入正文 + 定时运行（闭环 Top 10 第 2 项，第一阶段）

2026-10-06。owner 决定（四项均选推荐方案）：
1. **未核实的导入正文也落地**（frontmatter 已标明 `extractor_version` / `extraction_state`，正文前加提示）；
2. 写入现有库下**新建的空子目录** `/Volumes/AIMATE_WORK/osborn knowledge/PA-Canonical/`；
3. **IMA 文章全部落地**，ima-kb-sync 的 `IMA-KB-*` 目录暂留，稳定后再收拢；
4. **launchd 定时运行 + 可撤销的长期设备授权**。

Codex 设计审查（gpt-6.1-sol）后收窄为第一阶段：**只新增、不替换、不删除**；缓存/自动替换/清理另行设计。

## 现状（生产与本机，2026-10-06，只读）

- 1398 个条目，1345 个有正文修订，**全部** `capture-unverified-v1 / partial`；53 个无正文。
- 落地回执 0；带 `canonical_item_id` 的 `articles_queue` 行只有 2 条，均为同版本 `waiting_for_body`；`synced` 规范投影 0；
  旧写围栏策略行 0（单用户，未激活）。
- 本机旧写入者：退役标记 2026-09-20；launchd 旧 vault-sync 未加载；**crontab 仍有 `*/5 … tidecalendar-web/scripts/knowledge-sync-cron.sh`**，
  其 `sync-queue.mjs` 没有退役检查，目前每次被 macOS 拒绝（Operation not permitted）而未执行。
- 现有规范落地只接受 `public-web-extractor-v1 / complete`；设备授权 ≤24h；脚本手动；每次全量快照。

## 设计

### A. 合格修订（迁移 `20261006150000_knowledge_materialization_imported`）

- `snapshot` / `list` 合格条件增加：**`capture-unverified-v1` + `partial`，且该条目在当前 `row_version` 没有任何 `articles_queue` 行**。
  后一条保持 ACK 投影不变量（同版本 `waiting_for_body` 不被提升，ACK 不会因 `MATERIALIZATION_QUEUE_CONFLICT` 回滚而留下未确认文件）；
  这样的条目暂不落地（目前 2 个），留待队列协调。
- 渲染：`public-web` 文档**逐字节不变**；未核实文档沿用同一 `canonical-markdown-v1` 结构，正文前提示为
  「> 正文来自导入或剪藏，尚未经 PA 核实；以 PA 为准。」（此类文档此前从未渲染，没有既有投影或回执，不涉及哈希升级）。
  不加 `aliases`（避免改变既有渲染；可读文件名另议）。
- `ack` 不改（内部重渲染 snapshot，fence permit 流程不变）。
- **新增 `knowledge_materialization_list_pending(p_user,p_epoch,p_device,p_after,p_limit)`**：合格且**本设备没有与当前
  `revision_id/row_version/canonical_path/capture_epoch` 一致的回执**的条目 id（字符串数组，最多 100）。原 `list` 不变（兼容旧客户端，用于全量审计）。

### B. 长期设备授权（同一迁移）

- `device_grant` 有效期上限 24 小时 → **90 天**；仍只有数据库操作员能登记；service_role 只能消费。
- `device_access` 增加操作 `list_pending`（参数 `p_user,p_epoch,p_device,p_after,p_limit`，`p_device` 必须等于授权设备），
  `list`/`list_pending` 上限 100。撤销：设置 `revoked_at`；已获准的进行中调用完成后，后续调用被拒绝（`MATERIALIZATION_GRANT_INACTIVE`）。
  已返回的正文和本地文件不可追回。数据库撤销是权威动作；Vercel 变量是第二道门槛（两者窗口取交集）。
- `/api/knowledge-materialization`：环境窗口上限 90 天；支持 `list_pending`；`list` 上限 100；错误码白名单增加
  `MATERIALIZATION_GRANT_INACTIVE`（Python 同步），便于诊断撤销/过期。

### C. 本地落地程序（`knowledge-materialize.py`）

- 接受 `extraction_state` 为 `complete` 或 `partial` 的快照；其余校验、**no-replace 写入**、绑定、锁、O_NOFOLLOW 全部不变。
  已存在且字节不同 → `LOCAL_CONTENT_CONFLICT`（修订变化/用户编辑都不覆盖）。
- 扫描模式 `KNOWLEDGE_MATERIALIZER_SCAN`：`pending`（只处理 `list_pending`，每小时）或 `full`（原 `list` 全量审计，每天一次，
  检测本地删除/编辑：删除会重建，编辑报冲突）。单次快照上限 `KNOWLEDGE_MATERIALIZER_MAX`（pending 默认 500，full 默认 2000；上限 5000）。
  pending 在一次运行内按 id 游标前进；持续失败项每次都会重试但不阻塞其后条目（游标越过失败项）。
- 输出与退出码不变（错误或仍有工作 → 2）。

### D. 定时运行与授权登记（`ops/`）

- `ops/bin/osborn-pa-materializer-enroll.sh`（**owner 本人运行**，umask 077）：本地生成令牌与设备 id，写
  `~/.config/osborn-pa/materializer.env`（0600，不覆盖已存在文件），只打印令牌 SHA-256、设备 id、有效期；令牌不进对话、不进命令行参数。
- 操作员（经 owner 授权）：登记 `device_grant`（哈希/用户/设备/epoch/90 天）、设置 Vercel `PA_MATERIALIZER_*`（只含哈希与标识）、重新部署。
- `ops/bin/osborn-pa-materializer.sh` + `ops/launchd/com.osborn.pa-materializer.plist`（每小时）：
  SSD 已挂载、env 文件为当前用户所有的普通文件且 0600、无符号链接，才运行；距上次完整审计满 24 小时（含错过的夜间运行）或审计未完成时运行 `full`，其余 `pending`；各模式游标独立续扫；
  不开 shell trace，不导出无关变量；日志 `~/Library/Logs/osborn-pa-materializer.log`（输出不含正文/路径）。
- 上线前提（部署记录中留证据）：**删除旧 crontab 行**（需 owner 确认）、目标子目录为新建空目录、旧写入者无一指向该子目录。
- 停止：`launchctl bootout`；撤销：`revoked_at` + 删除 Vercel 变量；轮换：新登记 → 更新 env → 撤销旧授权（设备 id 不变）。
  epoch 变化：授权失效、运行失败，需显式重新登记，不自动重基准。

## 不在本阶段

- 53 个无正文条目（37 篇 IMA 公众号需从 IMA 重拉正文；16 个书签是否落地为链接笔记）。
- 修订更新后的替换、路径变化后的旧文件清理、本地缓存（需可恢复的操作日志协议）。
- 可读文件名（1184 篇为 `<uuid>.md`）、IMA-KB 目录收拢、2 个同版本 waiting 行的队列协调。

## 测试

- DB（`test-knowledge-materialization-db.mjs` 扩展）：导入修订合格并渲染未核实提示；public-web 文档字节不变（既有断言）；
  同版本有队列行的导入条目不合格；公网 partial/无正文/已删除不合格；`list_pending` 在 ACK 后排除、修订/路径/版本变化后重新出现、
  按设备区分；90 天授权可登记、>90 天被拒、撤销后 `GRANT_INACTIVE`；`device_access` 的 `list_pending` 设备校验与上限 100；
  导入条目经真实 Python 写入并 ACK，回执与 `synced` 投影正确。
- Python：partial 接受；`pending`/`full` 模式调用正确操作；MAX 与游标（失败项不阻塞后续）；`GRANT_INACTIVE` 码透传；既有测试全过。
- HTTP 单元：90 天窗口与越界；`list_pending` 参数/设备校验；上限 100；错误码白名单。
- 运维脚本：SSD 未挂载、env 权限/属主/符号链接不对时不运行；enroll 不覆盖已有 env、权限 0600、不打印令牌。
