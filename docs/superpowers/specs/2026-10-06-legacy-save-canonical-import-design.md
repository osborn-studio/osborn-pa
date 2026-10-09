# 旧渠道保存直接进入规范导入（闭环 Top 10 第 1 项）

2026-10-06。owner 决定：Telegram、剪藏等旧渠道中**带正文**的保存，改走与 IMA 连接器相同的单事务规范导入（方案 B）。

## 现状（生产数据，2026-10-06）

- 09-21 以来生产的新文章全部来自 IMA（1183 篇，1146 篇有修订）；Telegram、剪藏、飞书没有新保存。
- 旧保存路径（`services/knowledge-save.js`）写 `saved_urls` 后用 `persistCanonical` 建一个**没有修订**的 `content_item`：
  Brain 拒绝（`BRAIN_NO_BODY`），翻译要求规范导入，评分不覆盖，`knowledge_legacy_import_apply` 永久拒绝。
- Codex 审计（2026-10-06）否决了“旧路径保存后再导入”：之后的覆盖保存（`replaceOwned`）和队列同步的图片修复会改写正文，
  使导入修订与原文不一致（Brain 拒绝）；而 `persistCanonical` 的 URL 回退会把已导入条目的 `saved_url_id` 改指新行。
- 现存 53 个无修订条目是历史导入的书签/空网页（`saved_urls.content` 也为空），需真实抓取正文，属于第 2 项。

## 设计

1. **新 RPC `public.knowledge_channel_import(p_user uuid, p_channel text, p_article jsonb)`**（service-only），
   按 `knowledge_ima_import` 的同一结构（已审计、已上线）泛化到其他渠道，IMA 函数本身不动：
   - `p_channel` 限于旧保存渠道（`INBOX_CHANNELS` 去掉 `ima`），`external_id` 可选；
   - 去重顺序与 IMA 相同：外部 id（同渠道）→ URL（规范 URL 与 URL 别名）→ 文字笔记的正文精确别名；命中返回 `duplicate`，
     已删除条目返回 `ITEM_REMOVED`，从不复活或覆盖；
   - 未命中：在写围栏许可下插入旧表行（URL 为原网址，文字为 `note://<channel>/<sha256(external_id 或正文)>`，
     `source_type` 为 `webpage`/`note_clip`，标签 `source/<channel>`），随即调用 `knowledge_legacy_import_apply`，
     同一事务得到身份、别名、未核实修订、来源与导入映射；任何拒绝整体回滚。
2. **`/api/knowledge-save` 分流**（`composition.createKnowledgeService().save` 之前）：渠道不是 IMA、
   重复策略为默认 `auto`、且有正文时走新导入（`skip`/`overwrite`/`ask` 保留旧路径的去重契约）：
   - 文字：正文即内容；URL：用客户端提供的抽取正文，没有则调用现有服务器抽取（`extractContent`，与旧路径相同）；
   - 抽取不到正文（书签、受限页面）、或策略为 `skip`/`overwrite`/`ask` → 走旧路径，行为与今天相同。
3. **返回**：`{ ok, id, status: "queued" | "duplicate", title, channel, canonical: {...}, duplicate_reason? }`，
   保持 `saved/queued/duplicate` 语义（新保存为 `queued`）；剪藏只读 `status` 和 `title`，Telegram bot 只看 HTTP 成功。

## 取舍

- 失去旧路径的同步 LLM 分类/标签/摘要、Vault 直写与队列、颗粒、复核与活动记录——与 IMA 一致；以后由规范层的异步处理补齐。
- `skip`/`overwrite`/`ask` 仍走旧路径（极少使用），旧路径的已知风险对这部分不变，留待旧路径退役时处理。
- 正文是未核实文本；Brain 还要求身份已解析、正文不超过 256 KiB，超出时与 IMA 一样不可分析。

## 测试

- DB（本地 PostgreSQL）：URL 与文字新保存得到修订和映射且 Brain `source` 接受；外部 id / URL / 正文去重；
  已删除条目拒绝；同网址未导入的旧行要求复核；渠道白名单与输入校验；权限仅 service_role；回滚。
- 单元：分流条件（渠道、策略、正文来源、抽取失败回退旧路径）、返回字段、IMA 路径不变。

## 上线后加固（2026-10-06，Codex gpt-6.1-sol 审计 #96：1 P1 + 4 P2）

1. **旧路径不得改写已导入条目（P1）**：`/api/knowledge-save` 的旧路径写入前先过 `guardLegacySave`：
   按规范 URL、URL 别名、原始网址行或笔记正文别名找到**带修订**的条目时，`overwrite` 返回 409
   `CANONICAL_OVERWRITE_UNSUPPORTED`，`skip`/`ask`/`auto` 返回对应的重复结果（不写库）；已删除条目 409；
   查询失败 503。纵深防御：`replaceOwned` 拒绝改写带修订条目的旧行，`persistCanonical` 不再改指或刷新带修订的条目；
   写围栏拒绝（`PAK01`）映射为 409，不再是 500。无修订的旧条目保持今天的行为。
2. **预查不谎报（P2）**：预查任一查询失败即继续抽取并交给事务复查；外部 id 命中但没有规范条目、或条目没有修订时，
   `bridge_state` 为 `snapshot_required`，不再声称 `imported`。RPC 的重复结果带 `imported` 标志。
3. **规范等价旧行（P2）**：迁移 `20261006140000` 用 `knowledge_legacy_url_norm`（`normalizeCaptureUrl` 的 SQL 近似：
   大小写、默认端口、片段、UTM）比对未被身份检查解析的旧行，等价即要求复核；保留的查询或路径字节不同则不等价。
4. **只有入口函数缺失才回退（P2）**：`PGRST202`，或消息指向 `knowledge_channel_import(` 本身的 `42883`；内部依赖缺失为 503。
5. **输入（P2）**：URL 协议大小写不敏感；NUL / 孤立代理项在 RPC 前返回 400，数据库 `22P05`/`22021` 也映射为 400。
