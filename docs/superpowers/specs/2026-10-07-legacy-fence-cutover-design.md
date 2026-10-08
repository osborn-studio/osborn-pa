# 旧表写入围栏：数据收口与激活（闭环 Top 10 第 6 项，数据 PR）

2026-10-07。接续代码 PR #101（写入者收口，已上线）。owner 决定：
1. 未导入的 1 行是同一条 x.com 帖子的第二次 Telegram 保存（与已导入的首存同标题、同笔记路径，URL 仅查询串不同）→ **删除重复行**。
2. 指纹漂移的 3 行唯一差异是 `read_at`（已读）→ **接受为新基线**。
3. 25 条旧队列行（failed 11、pending 14，均无规范条目）→ 删除。
4. 激活不可逆，执行前单独确认。

## 生产只读核查（2026-10-07）

| 项 | 结果 |
|---|---|
| 指纹一致 | 98 行（bridge 列加入后导入） |
| 仅因 bridge 列漂移 | 1297 行；去掉 `bridge_revision`/`bridge_withdrawn_at` 后哈希逐行相等，且两列均为默认值（0 / 空） |
| 真实变化 | 3 行，去掉 bridge 列并把 `read_at` 置空后哈希逐行相等：`0e5a7411…`（09-21 已读）、`852141f1…`、`8769bf76…`（09-24 经 Reader 状态路径已读） |
| 未导入 | `89126191…`（重复保存，孪生行 `61033a53…` 已导入；无动作链接、来源链接、私人笔记引用） |
| 旧队列 | failed 11（04-01–05-26）、pending 14（06-03–07-14），`canonical_item_id` 均为空 |
| 围栏 | 0 条策略，capture_epoch 1 |

## 设计

为什么要一个事务：激活门检查“每个导入行的整行指纹未变”，激活前任何合法写入（Reader 已读、actionize）都会再次打破它，
所以重算基线必须与激活同事务；该事务持有围栏的排他咨询锁（所有旧表写入都要拿共享锁），中间无法插入写入。

- **迁移 `20261008090000_knowledge_legacy_cutover_receipt`**（新增、私有、无运行时读取）：记录每个被重算的指纹（旧/新哈希）和每个被删除的行（整行 JSON），删除可恢复、改写可审计。回滚在已有回执时拒绝。
- **`ops/knowledge-fence/plan.sql`**（只读）：输出计划 JSON，钉住所有将被触碰的行——重复行（id + 整行哈希 + 孪生行）、队列行（id + 整行哈希）、bridge 漂移 id、已读行（id + 当前整行哈希）；并列出阻断项（意外漂移、未导入、无效重复、其他队列状态）。
- **`ops/knowledge-fence/cutover.sql`**：单事务，默认演练（ROLLBACK），`-v apply=1` 才提交。
  1. 校验计划版本、无阻断、READ COMMITTED；按激活守卫同顺序加锁（账户行 → 排他围栏锁）；已激活则拒绝。
  2. 在锁内按同一规则重新分类并与计划逐项比较，任何差异（意外漂移、已读行再变化、队列变化）即拒绝。
  3. 删除重复行：整行哈希未变、无映射、孪生行已导入，且目录中所有指向 `saved_urls` 的外键均无引用；先写回执。
  4. 删除计划中的旧队列行（须无规范条目、为 pending/failed，且整行哈希与计划一致，重试等变化即拒绝）；先写回执。
  5. 重算指纹并写回执。
  6. `activate_knowledge_legacy_write_fence(owner, 1)`（守卫自身再查导入完整、指纹、队列）；随后在子事务里验证直接写入被 PAK01 拒绝。

## 执行顺序（合并后）

1. 应用迁移 `20261008090000`。
2. 生产 `plan.sql`（只读）→ 核对与上表一致。
3. 生产 `cutover.sql` 演练（必回滚，仅持锁数秒）→ 摘要应为 删除重复 1、删除队列 25、bridge 1297、已读 3、不变 98、fence_active。
4. **owner 单独确认后**：重新生成计划（演练后若有已读变化会被拒绝）→ `cutover.sql -v apply=1`。
   开关**保持不变**（见下节）。
5. 冒烟：直接写入被拒、Reader 已读/归档、actionize、旧保存返回规范路径、物化器解除 5 篇阻塞。

## 执行记录（2026-10-07）

- 迁移 `20261008090000` 已应用；计划与演练一致后，`apply=1` 一次提交：删除重复 1、删除队列 25、重算 bridge 1297 + 已读 3、不变 98，围栏生效（策略 1 条，epoch 1）。
- 冒烟（真实行均在回滚事务中）：直接 UPDATE 与删除队列行均被 PAK01 拒绝；`knowledge_legacy_reader_status`、`knowledge_lifecycle_convert` 正常；
  无阻断队列行，每个 saved 行恰好一个 content_item；物化器手动运行，原先阻塞的 5 篇写入成功（created 5、0 错误）。

### 开关决定：保持不变

原计划激活前设 `KNOWLEDGE_LEGACY_INGEST_V2=owner`、`KNOWLEDGE_LEGACY_CONSUMER_MODE=retired`、移除 `FEATURE_PHASE_F_VAULT_REVERSE`。执行前核对代码后改为全部保持不变：

- `KNOWLEDGE_LEGACY_INGEST_V2=owner` 会让 owner 的所有保存先走 `knowledge_capture_legacy`（异步排队），绕过 #96 的频道导入，带正文的保存不再立即可供 Brain 使用。
- `KNOWLEDGE_LEGACY_CONSUMER_MODE=retired` 在 V2 未开时让所有旧保存返回 503 `KNOWLEDGE_INGEST_PAUSED`（频道导入在该检查之后）。
- `FEATURE_PHASE_F_VAULT_REVERSE` 生产本就未设置；知识实体的反向流已由 #101 返回 410。
- 保持现状：带正文的保存走频道导入（许可函数，围栏下可用）；无正文的保存（书签、覆盖等）回落旧路径，被 PAK01 拒绝并返回 409 `KNOWLEDGE_CANONICAL_WRITE_REQUIRED`。
  激活前 90 天 owner 的 1184 条保存全部来自 IMA（`knowledge_ima_import`，许可函数），无 Telegram/剪藏保存。
- 本机：`~/.config/osborn-pa/legacy-knowledge-consumers.retired` 已存在，本地旧消费者已退役；未安装 `sync-queue` 定时任务。
- 后续（按需）：频道导入回落时改走许可入库路径，而不是 409。

## 测试

`apps/web/scripts/test-knowledge-fence-cutover-db.mjs`（本地一次性库，合成数据，复现生产形态：bridge 列在导入后加入、已读行、重复保存、旧队列）：
计划阻断与无效重复；演练摘要且状态不变；意外漂移/已读再变/新增队列/队列行变化/重复行变化/级联引用/纪元变化/计划版本均拒绝且不改动；
提交后围栏生效、直接写入被拒、回执齐全且新哈希与导入表一致、他人账户不受影响；二次执行拒绝；回执表对应用角色不可读；回滚在有回执时拒绝。
变异检查：去掉队列删除、去掉已读重算、去掉引用检查均被测试捕获。
