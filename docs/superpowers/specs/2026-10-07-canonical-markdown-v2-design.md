# 规范层 frontmatter v2（闭环 Top 10 第 3 项）

2026-10-07。owner 决定（四项均选推荐方案）：
1. **只统一规范层**：SQL 渲染的 `canonical-markdown` 是唯一标准，升级到 v2；退役的旧渲染器不扩展，旧笔记不动；
2. **已落地的 v1 笔记安全替换为 v2**（未改过才替换，留备份）；
3. **标签**：`tags` 只放受控标签，PA 自由标签进 `pa_tags`；
4. **llm-wiki**：只提供字段，memory/deep/MOC 路由另做。

Codex 设计审查（gpt-6.1-sol）后的收窄：**文档只由不可变输入确定性生成**（条目 `row_version` + 修订 + 修订元数据 + 渲染器版本），
本地替换与投影更新只做**同一修订的 v1→v2 格式迁移**。因此 `pa_tags` 与 `external_id` **暂不进入 v2**：它们在 `saved_urls` 上，
而该表的已读/生命周期列持续变化，不能作为确定性输入；待自由标签进入规范层（加法 schema）后再加（偏离 owner 第 3 项的部分，已在交付说明中告知）。

## 现状

- 四套方言：PA JS（markdown.js 等）、SQL `canonical-markdown-v1`、IMA scrape、2026-09-21 导入的 `pa_*`；同名 `canonical_id` 含义不同。
- llm_wiki：`type,title,tags,related,created(YYYY-MM-DD),updated`，以文件名溯源；Brain wiki：`sources: ["id@version"]`；
  curator：`source_url`、`created`、受控 `tags`，会用 PyYAML 重写（v1 已全部 JSON 引号化，保持）。
- 生产：1345 条修订的 `source_metadata` 均含 `original_title`、`legacy_source_type`、`legacy_saved_url_id`（导入）或 capture 字段；第一轮 v1 落地进行中。

## 设计

### A. 渲染 `canonical-markdown-v2`（迁移 `20261007120000_knowledge_canonical_markdown_v2`）

输入仅为 `content_item`（受 `row_version` 约束）、当前修订与其 `source_metadata`。v1 键全部保留、含义不变，顺序固定，
所有字符串用 `to_json(text)` JSON 引号化，数组用 `jsonb` 序列化：

```
materializer_version: "canonical-markdown-v2"
type: "note-clip" (legacy_source_type='note_clip' 或无 url_norm) | "knowledge-item"
title, canonical_id, content_item_id, revision_id, body_hash, canonical_path   # v1 原样
source_ref: "<canonical_id>@<revision_id>"      # 引用正文修订（不是某次渲染的字节）
source (v1，可为 null), source_url (url_norm 匹配 ^https?:// 时；否则省略), channel (v1)
source_type (legacy_source_type 非空时；否则省略), saved_url_id (legacy_saved_url_id 为 UUID 时；否则省略)
saved (v1：first_seen_at 的 UTC 微秒 ISO)
saved_at: first_seen_at 截断到毫秒的 UTC ISO（...SS.mmmZ）
created: (first_seen_at AT TIME ZONE 'Asia/Shanghai')::date，YYYY-MM-DD
tags: ["source/<channel>"]（channel 为空时 []，总是输出）
extraction_state, extractor_version, corpus_state   # v1 原样
```
正文与提示语不变。渲染函数拆为 `knowledge_materialization_render(p_user,i,r,p_version)`（v1、v2 两个版本，均为确定性纯函数），
`snapshot` 用 v2，并在结果中给出 `replaces_document_hash` = 同一条目/修订的 v1 文档哈希（确定性，纳入快照令牌）。

### B. ACK 投影与回执

- 已有同 `row_version`、本修订的 `synced` 投影：内容等于 v2 → 复用；**内容恰好等于同一条目/修订的 v1 渲染** → 在写围栏
  UPDATE 精确许可（仅 `content`、`synced_at`，单行、单次、finish 清理）下改为 v2；其他（非 synced、他修订、任何其他字节）
  仍 `MATERIALIZATION_QUEUE_CONFLICT`。
- 回执加列 `materializer_version text NOT NULL DEFAULT 'canonical-markdown-v1'`，ACK 的插入与冲突更新都写 `canonical-markdown-v2`。
- `list_pending` 增加条件：回执的 `materializer_version` = v2 → 已以 v1 确认的条目在下次每小时扫描中重新出现，升级后消失。

### C. 本地格式迁移（`knowledge-materialize.py`）

- 接受 `canonical-markdown-v1`/`v2` 快照；v2 必带 `replaces_document_hash`（小写 SHA-256）。
- 目标存在且字节不同：仅当快照为 v2 且**现有文件哈希 = `replaces_document_hash`**（即同一修订、未改过的 v1 原文）时迁移；否则冲突（不变）。
- 迁移步骤（在 binding 校验与目录锁之后）：① 把现有字节**独立复制**到 `<root>/.pa-materializer-replaced/<item_id>/<v1哈希>.md`
  （NOFOLLOW 逐级打开，已存在则校验内容一致，否则冲突），fsync 文件与各级目录；② 同目录写临时文件并 fsync；
  ③ 再读目标哈希仍等于 v1 哈希；④ `rename` 原子替换并 fsync 目录；⑤ 回读校验；报告 `replaced` 计数。
- 崩溃恢复：任一步后重跑——目标仍为 v1 → 重新迁移（备份已存在且一致则跳过）；目标已为 v2 → `identical` 并 ACK；
  其他字节 → 冲突。不依赖回执或日志。残余风险：③④之间若编辑器以新文件替换方式保存，该次编辑会被覆盖（窗口极短，已告知 owner）。
- 正文修订变化（新 revision）仍不替换（与第一阶段一致）。

### D. 部署顺序

先把落地程序所在检出（Osborn-PA-m5）更新到含新 Python 的 main，再应用迁移；旧 Python 只会对 v2 快照报 `SNAPSHOT_INVALID`、不写文件。

### E. 不在本项

`pa_tags`/`external_id`（需先把标签与外部 id 固化到规范层）、旧渲染器统一、IMA scrape、`pa_*` 方言、可读文件名、llm-wiki 路由、备份清理。

## 测试

- DB：v2 字段集/顺序/引号（用 YAML 解析器校验类型）、`created` 上海日期、`saved_at` 毫秒、note-clip 判定、`source_url` 仅 http(s)、`tags` 总是数组；
  `replaces_document_hash` 等于 v1 渲染哈希；v1 投影 → v2 更新（写围栏激活时也通过；无许可的旧写入者仍被拒；不改其他列）；
  外来字节/前缀伪造/他修订仍冲突；v1 回执条目出现在 `list_pending`，ACK 后消失并记录 v2；回滚。
- Python：v2 迁移 v1（备份内容正确、权限、计数）；本地被改 → 冲突；备份存在但内容不同 → 冲突；③ 处变化 → 不替换；
  各步骤崩溃后重跑收敛；v1 快照仍按原规则；`replaces_document_hash` 缺失/格式错 → `SNAPSHOT_INVALID`。
