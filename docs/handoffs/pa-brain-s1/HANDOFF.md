# 第一站 PA → Brain 交接（pa-source-pack/1.0）

实施范围：S1.1–S1.4。源码分支 `codex/pa-brain-handoff-s1`。源码基线 `348c0a0db51aca474df5be576f517571c806fb31`；最终实现 SHA 与包摘要见 `golden/digests.json` 和 `VERIFICATION.md`。进入时的用户修改 `AGENTS.md`、未跟踪 `research/` 保留，不纳入本次提交。

权威和身份决定见 [ADR-001](ADR-001.md)。实现输入是中央 `implementation-v1.2-2026-09-22/01-PA-入口与交接基础.md` 与 `07-共享契约与交接包.md`，输入文件 SHA256 记录于 `VERIFICATION.md`。本目录是第一站实际输出，不修改中央设计文件，也不启动第二站代码实现。

## 已实现的边界

- canonical item 沿用 PA 已持久化 UUID；新增 legacy 多对一映射、不可变来源版本、capture RPC、显式 repair。桥接不依赖标题重新派生身份。
- 源包 exporter 是应用服务；读数据库始终强制 user_id，客户端不能读 Supabase 全表。`/api/knowledge-bridge` 只接受受限会话或私有 integration token。UI workspace 读取权不是导出权。
- rights/grant 无配置默认 blocked。正文不可获取时为 content_unavailable。外部模型处理独立 deny，未调用 Jev 或向模型发送用户材料。
- 现有 `PATCH /api/knowledge-read` 接通事务 outbox；新 reader 按操作生成 UUID，网络重试保留 UUID，CAS 拒绝乱序。客户端时间标 client_reported，服务端 received_at 单列；无客户端时间使用 server_commit 并注明依据。archive 只发 archived，read_at 为旧语义副作用。旧客户端仍兼容且标 unknown。新版客户端操作尚未建立快照的旧条目时，原子记录 source_ref=null/history unknown，不伪造来源；源包出口仍阻止未持久化版本。
- 权利变更、来源撤回和 scope 撤回走同一 outbox，按 producer+scope 序号分页导出。无常驻同步、跨机传输或 Brain ack 服务。消费者提交事务后才保存 cursor；丢 ack 重放同事件。
- 冻结 SourceRef / SourceVersion / FeedbackEnvelope / BrainResultEnvelope 等核心 schema；S1 不实现 Brain 结果生成/展示。

## 包与信任

`golden/source-pack/` 是无私有数据工程样例；用户在本任务明确允许仅用于本机 PA→Brain 加工/验证。fixture 中 UUID 是合成主体，不是实际账户映射；这份授权不允许实际私人资料导出或外部模型加工。`golden/brain-result.json` 必须以 fixture 处理，不得显示成日常 baseline。

`golden/contracts.schema.json` 是冻结 schema，`golden/trusted-config.json` 是明确选择的本地 fixture 配置。真实配置需独立由来源 owner 确认，不能把收到的包里的 grant 自动当授权。每次使用验证有效期、目的、接收方、scope、原文摘要；来源身份保留 PA SourceRef，不重编号成 Brain 原始来源。

`payload_digest = SHA256(JCS(payload_manifest))`；清单按 relative_path 排序，条目包含原字节 hash、size、media_type。manifest 的 pack_id/created_at 不进入 payload_digest。contract_digest 为整个 schema 的 JCS SHA256。pa-jcs/1.0 遵循 RFC 8785，拒绝超安全整数（应传十进制字符串），不进行 Unicode normalization。

只接受目录文件包：最多 128 个文件/目录项，单文件 2 MiB，总文件 4 MiB；正文持久化上限 1 MiB。包内路径仅小写 ASCII 安全相对路径，拒绝绝对路径、遍历、反斜线、符号链接、硬链接和额外未列文件。不接受 ZIP，因而没有解压炸弹路径。输入目录须是操作者选择的受控本地目录，不允许攻击者在校验期间并发替换目录。

## 独立离线验证

在 PA 根目录，Node >=22、`npm ci` 后：

```sh
node apps/web/scripts/bridge/check-golden.mjs docs/handoffs/pa-brain-s1/golden
node apps/web/scripts/bridge-cli.mjs rights-validate --config docs/handoffs/pa-brain-s1/golden/trusted-config.json
node apps/web/scripts/bridge-cli.mjs verify docs/handoffs/pa-brain-s1/golden/source-pack \
  --config docs/handoffs/pa-brain-s1/golden/trusted-config.json \
  --owner 11111111-1111-4111-8111-111111111111 --workspace personal \
  --purpose local_brain_processing --recipient brain-local
bash apps/web/scripts/bridge/test-postgres.sh
```

前三条不连接 PA 数据库/API，不调用模型。golden 授权到 2027-09-22 08:00 UTC，到期应重新明确授权并版本化 fixture，不能跳过时间校验。Postgres harness 使用实际 0020/0021/0024 迁移，auth.users 与 legacy saved_urls 用最小 fixture 建表（仓库缺少该 legacy 基表的完整建表迁移）；它不等价于生产 schema/data dump 演练。它创建独立临时数据库、仅绑定 Unix socket，结束停止；不会读取 `.env` 或生产 DB URL。可用 `PA_TEST_PG_BIN` 指定 PostgreSQL bin 目录。其真实持久化版本会另导出到运行目录并在干净目录校验，不把纯 mock 当原子性证明。

## 迁移、开关与恢复

本次仅在隔离本地 PostgreSQL 执行，未执行生产迁移/部署。部署管理员后续按既有流程：先确认 0020/0021/0024 已安装；检查用户 canonical 映射歧义；应用 `apps/web/scripts/migrations/0026-pa-bridge.sql`（或同内容 Supabase 迁移，二选一，勿重复安装）。新增表均 RLS-on，anon/authenticated 无直接权限；RPC 仅 service_role 可执行，函数内再次校验传入 owner 与资源归属。

先在测试环境运行故障、CAS、权限验证，再配置：

```text
PA_BRIDGE_ENABLED=on
PA_BRIDGE_PRODUCER_COMMIT=<真实40位构建源码SHA>
NEXT_PUBLIC_PA_BRIDGE_ENABLED=on
```

可另设 `PA_BRIDGE_BUILD_CLEAN=true`，仅用于已核实无源码修改的构建；默认 manifest 扩展 pa.build_clean=false，SHA 不被冒充完整脏工作树身份。最后一项是构建时开关，需重建 reader。服务开关与 reader 开关必须成套；新版请求遇 off 或未安装 RPC 返回 recoverable blocked，不降级宣称已交接。旧客户端不带 event_id 仍可操作，但不计入可靠覆盖。list readiness 失败仍保留阅读能力，但不给出 bridge_revision，并返回 bridge_status=unavailable；可靠操作明确阻止。

回滚：关闭两个开关并重建/发布旧模式 reader；执行 `0026-pa-bridge.rollback.sql` 可另撤销 service_role 对新 RPC 的权限。保留所有历史表与 revision trigger，旧路径不受影响。恢复需要重新 GRANT 文件中列出的函数权限，重新验证 readiness 和本地测试，再开启。不要重复执行 CREATE TABLE 迁移。新版本/事件禁止直接删除；清除历史是另行授权的管理动作。

## 真正连接 PA 时的可审查命令

以下是操作模板，**本次没有用真实 PA 凭证执行**。`PA_BRIDGE_TOKEN` 只能是私有 integration token，不能是公开 inbox token；不把密钥写入参数/包。

```sh
# 若旧 canonical 映射歧义：先通过已有知识搜索/受控数据库只读核对候选，再明确选择；禁止猜测合并。
node apps/web/scripts/bridge-cli.mjs link --id <owned_saved_url_uuid> --canonical <chosen_owned_content_item_uuid>
node apps/web/scripts/bridge-cli.mjs snapshot --id <owned_saved_url_uuid>
node apps/web/scripts/bridge-cli.mjs status --id <owned_saved_url_uuid>
node apps/web/scripts/bridge-cli.mjs rights-validate --config /controlled/rights.json
node apps/web/scripts/bridge-cli.mjs control /controlled/rights-event.json
node apps/web/scripts/bridge-cli.mjs preview --id <saved_uuid> --version <persisted_version_uuid> \
  --grant <grant_uuid> --purpose local_brain_processing --recipient brain-local
node apps/web/scripts/bridge-cli.mjs export --id <saved_uuid> --version <persisted_version_uuid> \
  --grant <grant_uuid> --purpose local_brain_processing --recipient brain-local \
  --config /controlled/rights.json --owner <owner_uuid> --workspace <workspace_uuid_or_personal> \
  --out /controlled/new-source-pack
node apps/web/scripts/bridge-cli.mjs outbox --workspace <workspace_uuid_or_personal> --after 0 --out /controlled/events-001.json
```

rights-event.json 包含 `id,event_id,event_type="rights.changed",expected_revision,config:{rights,grant}`。每次动作新 event_id；重试同动作保留完整请求。撤回事件改为 source.withdrawn/scope.revoked，省略 config。配置结构以 golden 和 schema 为准：修改 owner、来源白名单、目的/接收方、日期、依据和确认者，不能只改域名猜测授权。scope.revoked 在 S1 是关闭该 scope 出口，无静默恢复；rights.changed 不自动清除 scope 或 source 撤回。

scope 域白名单是精确的规范化 hostname，不自动允许子域、后缀近似或整个注册域。跨 workspace 需要该 scope 的显式 grant，旧 scope 版本不在新 workspace 导出。有允许导出的 grant 时禁止直接迁移 workspace；先通过 rights.changed 将来源 redistribution 改 denied（同 outbox 通知旧 scope 消费者），再移动、重新快照和显式授权新 scope。

`export` 写入新目录（不得覆盖），并在相邻本地 `pa-export-ledger.jsonl` 留 pack_id/digest/grant/time 回执；不把正文写入日志。`outbox` 每页最多100条，必须消费完控制事件再使用正文。文件摘要不认证发送者，目录选择/传输身份由操作者负责。

## 真实状态与限制

- 本地事务和文件交接已实现；生产迁移/真实账户 reader 验收/跨机 Brain 接收不在本次完成声明内。
- 每个 saved alias 持久化自己的 version_id；另一入口的正文变化不抢占它的默认导出/反馈版本。同一入口内容实际变化/回退会新增观察版本，未承诺跨历史正文去重。
- 老历史不可重建；导出包为 unknown，新增可靠事件为 partial。当前 read_at 不是完整阅读轨迹。
- 权利撤回阻止新出口；已复制的文件不能远程抹除。下一站必须落实控制事件失效缓存、事务后 ack、过期重新授权。
- source_asset 旧表保留；新桥接以 pa_source_version 为原文事实，不误用旧的短内容 hash 为原始文件字节 hash。
- 最终命令结果、审计原文、处置和完整 SHA 见 VERIFICATION.md / AUDIT.md。未完成项不得标记为生产验收通过。

## 下一站第一步

冲突恢复：同步面板保存具体错误码/恢复说明；revision/idempotency/auth 等终止错误禁用原请求重试。丢弃该条目操作会同时清理其后尚未同步的依赖操作，然后在线刷新列表，再发起新的真实意图（新 UUID）。不改写已发送请求的 revision。

在 Brain 仓只读本 HANDOFF、schema、golden，先运行同一 golden 校验，再实现 S2 消费者并用 PA 身份建立本地 mapping。必须拒绝失败 golden、检查外部可信 scope/grant、先处理控制事件，不直接消费未知旧历史或把 fixture 显示成 baseline。本任务停在第一站。


### Reader 补验更新

2026-09-22 续验修复 cookie session 用户被公开 INBOX_TOKEN 门槛拦截，以及错误提示挤偏布局的问题；真实 Chromium + Next/IndexedDB 的七项检查通过。运行 `npm run test:bridge:browser --workspace human-calendar` 可重现。认证/API 为本机合成接口，数据库事务另由 PostgreSQL harness 验证；不宣称真实账户端到端验收。详见 [VERIFICATION](VERIFICATION.md) 的补验章节。冻结包的源码 SHA/摘要保持原记录，本次 reader 修复不更改源包契约。

Reader 补验源码提交：`37a1f3b`。第二站已按用户指令交给现有任务“osborn brain”，指定工作目录 `Osborn-brain-studio`；不改写历史源包 producer_commit。
