# 第一站验证记录

日期 2026-09-22。源码分支 `codex/pa-brain-handoff-s1`。

- 基线：`348c0a0db51aca474df5be576f517571c806fb31`
- 快照/导出提交：`4aab7cf`
- 完整实现源码 SHA：`182e384e61e527ee31750bebcc30cf85676b7ef2`
- 上述 SHA 对应冻结导出包的实现；本次 reader 补验修复另见下方记录，历史包不改写来源 SHA。
- 初始用户修改 `AGENTS.md` 和未跟踪 `research/` 保留；未切回 main、未推送/部署、未执行生产迁移。

输入设计 SHA256：

- `01-PA-入口与交接基础.md`: `843d73075381e3f2049f71f84df9245427e1870a2e4497d471151cd7b7c49fe5`
- `07-共享契约与交接包.md`: `1e79782558c504dba8bb47b7acfd25544d69784932d11ececef251e1dd207198`

冻结产物：

- schema JCS SHA256：`0332392777529977ded8d4bb7aa7726b1709cd3215f7c5a59933349b89109a35`
- golden payload digest：`524988b7bfba31bc22c6e066f8c9c8f7519c53a5c66370da8330a413b2cca47e`
- 真实 PostgreSQL 持久化工程样例 payload digest：`aaafbf77b13d7bcd657aeaa0d5e721359232f3e8e117ed69ecae83ac44857a06`
- 两份包 producer_commit 均为上述已提交源码，pa.build_clean=true。fixture 时间是固定 conformance 数据；persisted-sample 使用本次真实 PostgreSQL 观察/版本 UUID，不能混称历史采集回执。
- `golden/source-pack` / `persisted-sample` 均无私有正文。用户明确授权新编写工程样例本机加工，外部模型处理 deny。

| 实际命令 | 退出码 | 结果 |
|---|---|---|
| `npm test --workspace human-calendar` | 0 | 145 个测试文件，1,694 测试通过 |
| `NEXT_PUBLIC_PA_BRIDGE_ENABLED=on npm run build --workspace human-calendar` | 0 | Next.js 16.2.11 生产构建通过，包含 knowledge-bridge 路由 |
| `npm run ci:workspace` | 0 | 仓库治理、domain、SDK、prompt-kit 检查通过 |
| `bash apps/web/scripts/bridge/test-postgres.sh` | 0 | 实际迁移、故障注入回滚、CAS、幂等冲突、并发双会话、身份/别名/权限、控制事件、撤权回滚通过 |
| `node apps/web/scripts/bridge/check-golden.mjs docs/handoffs/pa-brain-s1/golden` | 0 | 源包、反馈/Brain 信封与5个失败 golden 通过 |
| `node apps/web/scripts/bridge-cli.mjs rights-validate --config .../golden/trusted-config.json` | 0 | explicit fixture config 有效；external_processing=deny |
| `node apps/web/scripts/bridge-cli.mjs verify .../golden/source-pack --config .../golden/trusted-config.json --owner 11111111-1111-4111-8111-111111111111 --workspace personal --purpose local_brain_processing --recipient brain-local` | 0 | accepted；完整命令见 HANDOFF |
| 将 golden 全目录复制到新临时目录，再运行同一 check-golden | 0 | 不连接 PA DB/API，成功读取和拒绝所有负例 |
| `git diff --check` | 0 | 无空白错误 |

真实命令输出在 [evidence](evidence/)（只清理终端日志的行尾空白/进度回车，原文快照字节保持不变并以 .gitattributes 禁止 Git 换行转换）；最后 PostgreSQL 运行目录 `/tmp/pa-s1-pg.oERGyC`，该实例已经停止。`evidence/concurrent-a.json` / `concurrent-b.json` 显示一个 accepted、一个 duplicate，相同事件无重复 outbox。`events.json` 是真实 SQL 输出，不是 JS mock 构造。

验证方法：先跑已有知识测试，再跑新增边界测试；使用真实 PostgreSQL BEFORE INSERT 异常使事件插入失败，断言状态 revision 和 scope sequence 一起回滚。测试重放乱序/重复事件时只接受更高 state_revision；archive 事件不补造 read。五个目录负例为 damaged bytes、withdrawn、denied、wrong scope、unsupported version；另有路径遍历、符号/硬链接、超限、缺授权、非法 JSON/Unicode 等代码测试。

PostgreSQL harness 使用仓库实际 0020/0021/0024/0026 SQL；auth.users 和旧 saved_urls 为隔离的最小 fixture（仓库缺完整 legacy 基表初始迁移），**不等价于真实生产 schema/data dump 演练**。无实际账户浏览器操作；reader 的队列/路由/构建覆盖不冒充登录后人工验收。生产开关保持未配置/默认关闭，实际部署还需管理员按 HANDOFF 在部署环境验证。

本地出口满足：可导入源包、可靠事务出口测试、旧 reader 回归套件、权限拒绝样例、干净目录离线 golden。真实账户/跨机 Brain 收取不在此完成声明内；下一站尚未启动。Claude 审计模型回执及逐项处置见 [AUDIT](AUDIT.md)。

## Reader 浏览器补验（2026-09-22）

继续逐项验收时发现并修复：reader 与“全部载入”把缺少公开 INBOX_TOKEN 当作未登录，阻止已有 cookie session 用户使用；移除客户端旧门槛，服务端认证保持原样，仍兼容显式 legacy token。另修复可靠操作冲突提示挤偏 reader 列布局。

执行 `node apps/web/scripts/bridge/test-browser.mjs /tmp/pa-s1-browser-evidence`：7 项通过。实际 Chromium、Next reader、IndexedDB；以没有 NEXT_PUBLIC_INBOX_TOKEN 的合成登录会话验证页面打开、失败重试复用完整事件、read→unread→read 新 ID/CAS、刷新后版本持久化、409 终止并提示恢复、全部载入。截图检查及布局断言确认提示不会挤偏列表。浏览器 pageerror 为 0。

测试复制 app 到临时目录并排除 .env*，启动进程只继承 PATH/HOME/TMPDIR 与显式测试变量；使用 loopback 合成认证服务，浏览器 API 全部拦截为合成数据，外部资源不出网。没有访问生产账户、私有材料或生产数据库。**此项为浏览器集成测试，不能称为真实账户或 HTTP→PostgREST→PostgreSQL 全链路验收。** 后端事务证据仍来自前述独立真实 PostgreSQL harness。

全套 `npm test --workspace human-calendar` 再次 145 文件/1,694 测试通过；bridge-on 生产构建、`npm run ci:workspace` 通过，原 golden 校验仍通过、摘要未变。新增可重跑命令 `npm run test:bridge:browser --workspace human-calendar`，默认把临时运行目录与证据位置打印到终端（不清理证据）。本机需要已安装 Playwright Chromium。

补验结果、截图和构建/测试输出见 `evidence/browser-followup/`。第一站本仓本地出口要求已满足；生产迁移/真实账户运行验收属于后续部署工作，原工作包禁止本次部署。跨机接收与 Brain 实现仍留在第二站。

Reader 补验源码提交：`37a1f3b`。第二站已按用户指令交给现有任务“osborn brain”，指定工作目录 `Osborn-brain-studio`；不改写历史源包 producer_commit。
