# S3.4 授权样例闭环：通过

2026-09-22，用户明确确认新增用途后，由 Codex 代为操作真实 PA Reader。仅新编写的合成工程样例；不含私人文章，不调用模型加工材料，不更新生产。此次不计作独立人工投研判断。

- PA 源码：`db842d3a88cc87074bc67c1935159bcb75e5ba9e`。
- Brain 原版源码：`3f7f48582fac52efb16de9aa1a451d1b0a7426e5`；没有修改 Brain。
- 环境：真实 Next Reader/业务 API → PostgREST 16.3 → PostgreSQL 17.10；独立新建 Brain 数据库。
- 登录层为本机签名会话适配器，非生产 Supabase 身份服务；saved_urls 是隔离最小结构，不宣称覆盖生产 RLS/迁移全量。
- 所有临时服务已停止。仅保留合成证据；服务密钥/会话 token 不在交接包中。临时网页副本已删除。浏览器外部字体请求被阻断。

## 已实际执行

1. PA 导出本次获准 SourcePack，原版 Brain 离线摘录生成修订。新建评测期在生成前登记；此前未知覆盖产生的隔离修订未被冒充 baseline。
2. Reader 文件导入修订，显示派生解释、修订信息；点击引用，经鉴权 route 校验版本与正文后显示出处。
3. Reader 留下 `knowledge.read` 与 `reading.value.changed_view`，同一真实 SQL outbox 顺序为 1、2。
4. Reader 下载 transfer，原版 Brain consumer 落库并写 receipt。关闭 Brain 进程后另起进程重放，两项均 duplicate，行为和价值记录各一条。
5. Reader 导入回执，PA `cursor=2`、`delivered_count=2`。随后显式勾选导出，生成带原文快照和 Wiki 修订引用的候选包；公司保持 unresolved。
6. 页面刷新恢复持久化修订。候选包在 Alpha 工作目录中离线校验通过，无需运行 PA/Brain 服务。此项不是 Alpha 产品 importer 已实现。

行为 event_id：`52d4da50-d4b3-4e4a-9372-a0d684969a16`。价值 event_id：`e965ad76-755d-491f-9da8-f6e6d4314bef`。
候选 payload digest：`d54fc67a3f91335990c1eb5b72bbf00bed214d779973428db917ccd7d2246cc1`。

## 文件

- [明确用途授权](AUTHORIZATION.json)；[本次初始授权配置与作用域](evidence/authorization.json)。授权仅覆盖本样例，默认七天有效，实际截止时间见配置；不得用于私人材料或云端。
- [完整操作证据](evidence/walkthrough.json)、[首次回执](evidence/receipts.json)、[重启回执](evidence/receipts-replay.json)、[Brain 实际记录](evidence/brain-feedback-records.json)。
- [阅读与引用截图](evidence/reader-result-citation.png)、[送达和导出截图](evidence/reader-delivered-exported.png)。
- [真实候选下载](research-candidate-pack.json)、[独立校验用信任配置](alpha-trusted-config.json)、[解包目录](candidate-pack/)。这是本次新授权生成的 baseline 合成材料，不是旧 golden 改名。

## 发现、修复及复核

真实链路暴露代理后的 Origin 差异；新增显式可信 `PA_READER_PUBLIC_ORIGIN`，保持原先回退及拒绝跨站策略。只支持一个规范站点 origin，错误配置失败关闭。工作区 onChange 每次渲染变化造成重复读取，改为稳定回调；真实浏览器断言限制了工作区请求数量。

149 个测试文件 / **1,719 项通过**，生产构建通过。[Opus 5 生产变更最终复核](evidence/opus-5-production-final.md)未发现 P0/P1。模型只静态审查代码，实际测试由本任务执行。新增材料及加工结果未送给 Claude；脚本中的材料正文从审计输入剔除。

[首次 harness 审计](evidence/opus-5-harness.md)的处置：删除未测量的“模型调用 0”证据断言，改为明确离线方法与授权限制；运行时采集真实版本；明确最小 schema/登录层局限；校验 recipients；启动 Brain 模块前禁用 fetch；外部字体全部阻断且未知浏览器出口失败。一份中间模型响应无有效审计结论，留档为 `opus-5-incomplete-response`，没有计作通过；随后单独复核实际生产 delta。

## 重现

需 Node/Bun、Playwright、PostgreSQL 17（含 pgvector 扩展）、本机 PostgREST 可执行文件与原版 Brain checkout。运行前读取用途授权，仅本任务已获准的合成样例可使用。

```sh
LC_ALL=en_US.UTF-8 node apps/web/scripts/bridge/walkthrough-reader.mjs /absolute/path/to/postgrest /absolute/path/to/Osborn-brain /absolute/path/to/AUTHORIZATION.json
```

脚本新建数据库并停止所有服务；不读取开发者 .env。

**2026-09-26 起 harness 应用真实迁移**（`apps/web/scripts/bridge/local-schema.mjs`）：在空集群上建 Supabase 平台替身（角色、`auth` schema 与 `auth.uid()`、迁移账本、默认权限）、迁移前就存在的两张基表（`saved_urls`、`articles_queue`，形状取自遗留 ALTER 与应用写入器）、遗留 DDL 历史（002–0012，以及只在远端手工应用过的 0017–0019 按历史位置插入），再按文件名顺序应用 `supabase/migrations/` 全部文件并写入 `supabase_migrations.schema_migrations`。不再手写最小 schema。文章入库改走真实 `capture-v2` 路由（`knowledge_capture` RPC），事前按运维顺序建账户行并激活遗留写围栏，随后按 `canonical-store.js` 的做法以 service role 调用 `pa_bridge_capture`。集群必须是 UTF-8（`initdb -E UTF8 --locale=C`）。可选 `PA_WALKTHROUGH_ARTICLE=<json 文件>` 用已获准的公开文本替换合成样例（`{title, raw}`）。回归测试：`node --test apps/web/scripts/test-bridge-local-schema.mjs`。`pa.build_clean=false` 如实保留工作区状态，源码 SHA 指向实际实现提交。没有生产迁移、Jev 调用或外部可信时间戳声称。

**第四站的 S3 前置门槛已解除。** 云端 D1 授权/传输/部署门槛保持独立，不阻止离线 S4 开工，也不因本次通过而自动解除。

## 2026-09-26：桥接快照改读 canonical 正文

真实迁移 harness 在 main 上暴露：canonical 采集把正文写进 `knowledge_content_revision`，`saved_urls.content` 只放占位符，而桥接快照/导出/Reader 上下文都以 `saved_urls.content` 为文本与哈希来源，Brain 会拿到 `Unverified capture; extraction pending.`。迁移 `20260926090000_pa_bridge_canonical_body.sql`（回滚见 `supabase/rollbacks/`）让 `pa_bridge_capture`/`pa_bridge_snapshot`/`pa_bridge_export_snapshot`/`pa_bridge_event_apply`/`pa_reader_context` 一律以"当前正文"为准：有可用 canonical 修订（`complete`/`partial` 且非空）取修订正文，否则退回遗留列；新增 `pa_bridge_canonical_body`、`pa_bridge_current_body_sha256` 两个 service-role 辅助函数，应用侧 `ownedSource` 改用后者比对。harness 在导出后仍以 `BRIDGE_EXPORTS_PLACEHOLDER_BODY` 失败关闭作为回归护栏；本次修复后在 main 上七项检查全部通过（79 步迁移链）。
