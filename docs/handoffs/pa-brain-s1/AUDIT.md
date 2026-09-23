# Claude CLI Opus 5 审计与处置

用户明确要求使用 Claude CLI Opus 5。共执行 5 次：预审、实现审计、修复复核、剩余问题复核、收口复核。每次显式 `--model claude-opus-5 --tools '' --disable-slash-commands --strict-mcp-config --no-session-persistence`，提示词从临时文件 stdin 输入。后续轮次增加 safe-mode/禁用 hooks。审计只接收源码、设计契约与合成测试资料，没有发送用户知识正文，也没有调用 Jev。

主审模型均由 CLI `modelUsage` 确认为 `claude-opus-5`。部分轮次 CLI 另有辅助 `claude-haiku-4-5-20251001` 用量，不能宣称所有 token 均由 Opus 处理。五次回执总额 USD 3.224806；详细模型/费用/会话、提示词与响应摘要见 [receipts.json](audits/receipts.json)。预审出现非致命的本地 SessionEnd hook cancelled 日志，模型返回成功；后续禁用 hooks。

原文完整保留，未把 Claude 的建议直接当作需求授权：

1. [预审](audits/01-preflight.md)：指出标题参与身份生成、缺不可变版本、事件原子性和可靠重试风险。
2. [实现审计](audits/02-review.md)：提出 P0/P1 与待核实条件。
3. [修复复核](audits/03-final-review.md)：无 P0，留下三项 P1，并限定为本地实现的 conditional pass。
4. [剩余问题复核](audits/04-closeout.md)：接受权限范围裁决和别名版本修复，发现临时故障耗尽后的依赖清理遗漏。
5. [收口复核](audits/05-residual.md)：确认最后 P1 已解决，未发现新 P1。其非阻塞备注也列于下方。

## 原实现审计逐条处置

| 编号 | 处置与证据 |
|---|---|
| P0-1 旧条目无版本不能操作 | 修复：行为事务允许 null SourceRef/history unknown，源包仍要求真实快照。真实 SQL 测试覆盖未映射旧条目。 |
| P0-2 capture 无覆盖/身份歧义 | 修复并核实：真实 0020/0021/0024 + 0026 迁移测试新建、改文、改名、无URL重存、歧义拒绝、显式 owner link 修复；content_hash 在 0020 可空，无所担忧的 NOT NULL 缺值。 |
| P0-3 confirmed revision 丢失 | 修复：sync_state 与本地文章持久化确认 revision；GC 后再操作测试；终止错误立刻进死信，不盲改旧事件请求。 |
| P1-1 reader 鉴权 | 核实：原 privilegedAuth 已拒绝 public inbox token；cookie session/私有服务 token 是既有权限要求。新版队列只存 Content-Type，使用当前 same-origin cookie；旧兼容路径不扩权。 |
| P1-2 status 枚举 | 核实：既有 knowledge-read.test.js 六项精确映射与 SQL 枚举一致，route 测试检验事务参数。 |
| P1-3 readiness 使列表不可读 | 修复：列表降级为可读，隐藏 bridge_revision 并返回 unavailable；新事务请求仍阻止，不能假装启用。 |
| P1-4 workspace reader 越权操作 | 不扩大权限：S1 明确来源 owner 行为/导出边界；membership 不自动授予来源写权限，另一 owner 的读写由 SQL 隔离测试覆盖。 |
| P1-5 提交后 schema 校验 | 不采纳“返回200宣称成功”：格式异常返回 bridge_contract_mismatch，说明数据库可能已提交、禁止改 ID；完整 SQL 产物用同一冻结 schema 验证。不能把格式损坏视为已交接。 |
| P1-6 occurred_at | 修复：新 reader 保存动作时间，RPC 单独记录 received_at；extensions 指明 client_reported 或 server_commit，拒绝明显未来/非法时间。 |
| P1-7 projection 时区 | 修复：全部投影时间 UTC RFC3339，state_after 核心严格 schema，calendar 日期格式检验。 |
| P1-8 archive 改 read_at | 保留既有端点语义（用户要求兼容）：archive 更新 read_at，但只发 archived，不补造 read。审计与 ADR 说明这是状态副作用，不是首读时间。 |
| P1-9 repair 观察时间 | 修复：SourceVersion 扩展 pa.observation_basis 明确持久化观察，不冒充原始采集/历史公开时间。 |
| P1-10 删除 | legacy link FK 改 cascade；版本/事件保持不可变。现场未发现知识硬删除 API。本期不开发历史 purge、不 destructive rollback；管理清除另行授权。 |
| P1-11 readiness 常量 | 修复：检查表、列、核心触发器和 RPC service_role 权限；本地演练验证 rollback 撤权。 |
| P1-12 legacy canonical 回退 | 拒绝任取首条歧义记录的建议：歧义时保留旧 save 成功、桥接阻止，提供显式 owner link。稳定 ID 复用只查所属用户；新桥接有多对一映射。 |
| P1-13 schema digest 固定 | 本版有意冻结 1.0；命名 extensions 不改变 schema/digest。未来 schema 修改必须新版本并保留旧 verifier，不现场扩展通用注册中心。 |
| P1-14 dirty provenance | 修复：manifest 扩展 pa.build_clean；默认 false，最终 artifact 指向实际已提交 source SHA；缺 producer SHA 给明确配置恢复提示。 |
| P1-15 replay 顺序 | 核实既有 listPending 按自增 seq 排序。新队列每次动作不合并，失败阻止同条目后续操作；CAS 同时拒绝跨设备乱序。 |
| P1-16 IDB bearer | 修复：现代 reader 不把 Authorization 持久化；测试断言。 |
| P1-17 双迁移漂移 | 修复：harness 首先 cmp 两份 migration，再执行；二者逐字相同。 |
| P1-18 harness 未接脚本 | 修复：npm run test:bridge:postgres，pg_config/PA_TEST_PG_BIN + Homebrew fallback；独立 Unix socket 目录，不占 TCP port。 |
| P1-19 scope cursor 移动 | 修复：有允许导出的 grant 时禁止直接移 workspace；须先 rights.changed denied 通知旧 stream，再迁移/快照/重授新 scope。旧 grant 的 owner_scope 也无法授权新 scope。 |
| P1-20 overwrite | 修复：原 overwrite 标记未实际更新 saved_urls；新增 scoped replaceOwned，测试确认保留 saved ID、更新正文后再 canonical capture，保持 queued/saved 语义。 |

## 后续三项 P1 与收口

| 复核意见 | 最终裁决 |
|---|---|
| denied 或 external 策略还能随 scope 移动导出 | 以代码和测试驳回；所有 purpose 都必须 redistribution=allowed 且 rights/grant scope 双匹配。第四轮 Opus 接受裁决。 |
| 多别名正文互相抢占版本 | 修复 pa_source_link.version_id；snapshot、默认 export、feedback 均取该 alias 的版本。真实 SQL 验证切换未变化的别名不增版本。 |
| 409 原因丢失、重试无效 | 持久化 error/recovery/retryable；禁用终止请求重试，明确丢弃同条目依赖。第四轮发现临时失败耗尽也需依赖清理，第五轮确认修复。 |

其余 P2/P3：scope.revoked 不自动恢复、不可变账本暂不 GC、无真实 Brain ack/后台输送，均在 HANDOFF 明列。本版不引入通用 retention/purge 平台。CLI 包路径、权限、大小和校验有负例；schema 日期/UTF-8/重复键有严格测试。Ajv 8.20.0 已锁定，Next 16 构建通过。

最后一轮“trustedConfig 未检查”的备注来自局部摘录：完整 verifySourcePack 在 authorize 前已有 `if (!options?.trustedConfig || ...) fail('policy_blocked')`，且缺配置测试通过，不构成遗漏。关于增加第二 ref_id/synced-row 的额外负控制为非阻塞后续测试建议；现有过滤器明确限定同 ref、pending/dead，最终收口认可无新 P1。

独立审计辅助判断，实际命令与限制以 [VERIFICATION](VERIFICATION.md) 为准。没有将本地通过表述为生产部署通过。


## 第六轮：reader 浏览器补验

[Opus 5 原文](audits/06-browser-followup.md)与[模型回执](audits/06-browser-followup-receipt.json)保留。主模型 claude-opus-5，CLI 有辅助 Haiku 用量。静态审计未自行执行测试。处置：

- H1 为条件猜测，经全文核查不成立：reader 使用 helpers.js 的 hdrs，TOKEN 为空时就是 {}，没有 Bearer undefined。补验现记录并断言全部 reader API 请求均无 bearer。
- H2 按审计要求直接核查：list/content/read 均调用 privilegedAuth，integration-auth.js 明确允许已配置 OWNER_USER_ID 的 owner cookie session，拒绝非 owner、无 owner 配置与无会话；已有 integration-auth 测试覆盖。浏览器 API mock 不冒充后端认证验证。
- M2 不成立：knowledge-load-all.test.js 已有 every fetch carries Authorization 的正例，未删除。
- M3/G1 已处理：路由回调只记录 headers，主测试流程统一断言，避免断言导致请求悬挂。
- G2 已补无 cookie 的真实页面导航负控，必须跳转 /login。
- M1 为既有列表请求失败缺少专门会话过期提示的 UX 限制；服务端继续拒绝未授权请求。本轮不扩展登录 UX。M4 的非 hoisted 安装、L4/L5 的测试进程退出/端口竞争作为 harness 可移植性限制，当前仓 npm hoisted 环境实际运行通过。
- G3：外部资源被本地空响应拦截，因此不验证外部客户端认证；证据仅声明本地 mock auth/API 的 UI 集成，不宣称生产登录全链路。L3 的证据已复制进仓库，临时目录不是唯一副本。

续验截图额外发现冲突提示作为 flex 子项挤偏列表；已改为独立定位提示，并以列表标题横坐标断言防回归。冻结契约与源包摘要不变，不阻塞第二站导入。
