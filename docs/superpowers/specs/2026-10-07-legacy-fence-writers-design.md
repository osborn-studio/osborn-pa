# 旧表写入围栏：写入者收口（闭环 Top 10 第 6 项，代码 PR）

2026-10-07。owner 决定（推荐方案）：三步走——**代码 PR → 数据 PR → 开关与激活**；激活不可逆，需另行确认。
接受激活后 `saved_urls` 的 tags、corpus_state、title、summary、content 冻结（只能经规范层或许可函数改动）。

## 背景

围栏（`20260921010000`）激活后，`saved_urls`/`articles_queue` 的任何写入都需要许可函数签发的一次性 permit，
否则 `KNOWLEDGE_CANONICAL_WRITE_REQUIRED`（PAK01）。本 PR 让仍需写入的合法路径走许可函数，
让其余旧写入者在激活前就以固定代码明确拒绝，而不是在激活后半途失败。

## 写入者清单

| 写入者 | 处理 |
|---|---|
| `/api/knowledge-actionize` → `updateLifecycle` | 改走新的许可函数 `knowledge_lifecycle_convert`（迁移 `20261007160000`，service-only）。只允许 converted（可选 corpus ready）；保留首次 `actionized_at`；幂等；按 owner 限定，找不到为 404。服务先做只读归属检查（未知或他人的行 404、无副作用），目标与链接成功后才提交转换；重试会补齐中断的转换。 |
| `/api/sync/upsert-from-vault`（knowledge） | 410 `KNOWLEDGE_REVERSE_FLOW_RETIRED`，Reader 状态改动走 `/api/knowledge-read`（`knowledge_legacy_reader_status`）。goal/schedule 不变。 |
| `scripts/extract-article.mjs`、`scripts/import-document.mjs` | 退役：以 `KNOWLEDGE_LEGACY_WRITER_RETIRED`（exit 2）拒绝，不依赖凭据、无网络/vault 访问（extract-article 改为存根，原实现见 git 历史）；采集改走 `/api/knowledge-save`。无自动调用者。 |
| `resolveOrCreateContentItem`（工作区分配）、`persistCanonical`（旧保存） | 保持“每个 saved 行恰好一个 content_item”：已有映射直接复用；不重指已映射其他 saved 行的条目；不刷新已导入（有修订）的条目。 |
| 旧保存路径（`recordSavedUrl`/`replaceOwned`/`checkDuplicate`） | 不改代码：生产开启 `KNOWLEDGE_LEGACY_INGEST_V2=owner` 后改走 `knowledge_capture_legacy`；PAK01 已映射为 409。 |
| `sync-queue.mjs` 知识阶段、`/api/knowledge-sync` | 已由 `KNOWLEDGE_LEGACY_CONSUMER_MODE=retired` 关闭。 |

## 后续步骤（不在本 PR）

1. **数据 PR**：导入剩余 1 行；仅在差异只来自 bridge 列时逐行重算指纹，且与激活放在同一事务
   （激活前任何写入都会再次打破指纹门）；3 行真实变化列给 owner 决定；删除 25 条旧队列行（同时解除 5 篇物化阻塞）。
2. **开关**：`KNOWLEDGE_LEGACY_INGEST_V2=owner`、`KNOWLEDGE_LEGACY_CONSUMER_MODE=retired`、移除 `FEATURE_PHASE_F_VAULT_REVERSE`。
3. **激活**：`activate_knowledge_legacy_write_fence(owner, 1)`，单独确认后执行；随后冒烟。

## 测试

- DB：`apps/web/scripts/test-knowledge-lifecycle-convert-db.mjs`（激活前行为、幂等、NOT_FOUND、归属、输入校验；
  激活后直接 UPDATE 被拒、许可转换只改生命周期列、无残留 permit、仅 service_role、回滚）。
- 单元：repository RPC 调用与错误；actionize 先转换、404、重试补齐；vault 反向流 410；
  content_item 映射保护；旧脚本退役。
