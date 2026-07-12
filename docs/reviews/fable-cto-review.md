# Fable 5 CTO Review — Today / Life Horizon / Strategic Radar 整合

**审核人：** Claude Fable 5（CTO，仅审核，不写生产代码）
**日期：** 2026-07-12
**输入：**
- 设计：`docs/superpowers/specs/2026-07-12-today-life-horizon-strategic-radar-design.md`
- 计划：`docs/superpowers/plans/2026-07-12-today-life-horizon-strategic-radar.md`
- 队列：`tasks/osborn-pa-today-life-horizon.json`
- 代码库事实核对：`origin/main`（b7d715f）与工作分支 `codex/today-life-horizon-plan`（114cdf8）

---

## 1. 审核范围内的结论摘要

设计文档的产品方向、信息架构、隐私边界和非目标清单是健全的，批准其作为唯一产品事实来源。实施计划的任务拆分（Task 0–14）、TDD 纪律、门禁结构（CTO-0 → A → B → C → D → CTO-Final）和验证命令总体正确，但计划是按**过期的代码基线**编写的，且部分环境路径/工具链引用与执行机器不符。以下发现为**约束性修正案**，Opus 执行时必须遵守；修正案已落入计划文档（见 §4）。

## 2. 逐项审计

### 2.1 路由兼容性 — ⚠️ 发现 F1（阻塞级，已修正）

计划 Task 1 要求"创建 `apps/web/app/workspace/page.js`、`app/today/page.js`"。事实：工作分支基线是 d9ee878（落后 `origin/main` 28 个提交），而 main 上这些路由**已经存在**：

- `/today`（#45，TodayView，且是当前 `/` 的重定向目标）
- `/workspace`（#45，TideCalendar shell，含 `?view=` 深链转发）
- `/strategic-radar`（#57–#62，战略盲区雷达完整管线，已在 humaner.me 生产运行）
- `/review`（#46）；`/morning` 仍存在

**约束：** 在 Task 1 之前必须先把工作分支 rebase 到 `origin/main`（分支上仅 2 个 docs 提交，rebase 无冲突风险）。Task 1 语义改为"修改现有路由"：`/` 的重定向目标从 `/today` 改为 `/workspace`，且必须保留现有 `?view=schedule|board|priority|matrix|diary|gantt` 深链转发逻辑（老书签一个不断）；`/morning` 改为 `permanentRedirect('/today')`。不 rebase 直接实施将覆盖 28 个提交的生产工作，绝对禁止。

### 2.2 路由与现有 Today 组件的关系 — ⚠️ 发现 F2

main 上已有 `components/today/{TodayView,EnergyBudget,logic.js}` 和 `BottomNav`（移动端以 Today 为默认入口）。计划 Task 9 创建 `TodayCommandCenter`。**约束：** Task 9 是对 TodayView 的**替换升级**，必须显式迁移或保留 EnergyBudget 与 BottomNav 的移动端语义，不得留下双 Today 实现。`/` 默认页从 Today 改回 Workspace 是 2026-07-12 设计对 2026-07-04 owner 决策的显式反转，设计文档已记录，予以批准。

### 2.3 领域边界 — ✅ 通过

`packages/life-horizon` 与现有 workspaces（`apps/web`、`packages/domain`、`packages/sdk`、`packages/prompt-kit`）不冲突；需在根 `package.json` 的 workspaces 数组追加 `packages/life-horizon`。领域核心零框架依赖、Web/Skill 双适配器薄层、规则单源的设计正确。禁止把规则复制进 `apps/web/lib` 或 `skills/life-horizon`。

### 2.4 健康隐私边界 — ✅ 通过（附执行要点）

本地/云端分层、`toCloudSummary` 显式 allow-list 投影、fixture 全合成数据的设计正确。执行要点：privacy 测试必须断言 rawSamples、空腹血糖、HbA1c、LDL-C、精确位置被剔除；osstack 的 LOOP-STATE.json / STATE.md / 任务上下文与提交记录不得出现任何真实健康数值——loop 任务描述只引用文件路径，不内联健康数据样本。

### 2.5 共享 API — ✅ 通过

`buildDailyDecision(context)` 纯函数、`schemaVersion` 版本化、四决策类别固定、`DecisionCard` 接口 `{decision,onAddGoal,onAddSchedule,onFeedback,busyAction}`、actions 端点的幂等键 + undoToken 契约均合理。约束：actions 必须走 canonical goal/schedule service（CLAUDE.md 守则：不得绕过 canonical 层直写 Notion）。

### 2.6 失败模式 — ✅ 通过

设计 §10 覆盖信号缺失降级、生成失败保留末次成功简报、云端不可用只读、写入失败不制造虚假成功、幂等防重复、`/morning` 永久重定向。计划 Task 5/8/11 的测试清单与之对应。

### 2.7 任务依赖与迁移顺序 — ✅ 通过（附 F1 前置）

依赖链 0 → (0.5 rebase) → 1–3（Gate A）→ 4–6（Gate B）→ 7–12（Gate C）→ 13–14（Gate D）正确：路由先行避免 UI 任务返工，领域包先于 API/UI，Skill 与 Hub 最后。Task 7（Stitch）不阻塞 4–6，可与 Gate B 并行。

### 2.8 osstack 门禁 — ✅ 通过（附环境映射）

固定验证器 `npm test --workspace human-calendar`（apps/web 包名确认为 `human-calendar`）与 `npm run build --workspace human-calendar` 正确。osstack CLI 已构建（`/Volumes/AIMATE_WORK/Developer/osstack/packages/cli/dist/bin.js`），loop-doctor 通过。工作区 `node_modules` 缺失，首个执行周期前必须 `npm install`。

### 2.9 跨仓库交付 — ⚠️ 发现 F3（已修正）

本机 OsbornHub 检出（`01_active/osborn-studio-skill-hub`，main，clean，与 origin 同步）的工具链与计划引用**部分不符**：`validate_skill.mjs`、`score_skill.mjs`、`osstack_publish.mjs` 存在；**`build_catalog.mjs` 与 `osstack_publish.test.mjs` 不存在**（catalog 由 `catalog_lib.mjs`/`unified_catalog.mjs`/`guard_catalog.mjs` 体系承担）。计划的 Hub 验证命令是按 Mac mini 上另一版本的 Hub 写的。**约束：** Gate D 使用本机 Hub 实际的 npm scripts / tooling 等价命令（validate → score → catalog 构建 → publish 校验 → npm test），并在最终报告中记录实际命令。计划提到的"Hub 检出中 dirty 的 `skills/finance/chenbin-money-system`"在本机不存在，该守则自动满足；Hub 发布仍必须走独立 worktree。

### 2.10 环境路径映射 — ⚠️ 发现 F4（已修正）

计划中所有 `/Users/gilbertchen/Documents/CODE/...` 路径为 Mac mini 路径。本机（SSD 强制规范）映射为：

| 计划路径 | 本机实际路径 |
|---|---|
| `.../CODE/osborn-pa` | `/Volumes/AIMATE_WORK/Developer/ClaudeCode/01_active/.worktrees/osborn-pa-today-life-horizon`（工作分支 worktree；主检出在其他分支，不动） |
| `.../CODE/sleepenergynurtrition` | `/Volumes/AIMATE_WORK/Developer/ClaudeCode/01_active/sleepenergynurtrition`（Swift LifeRhythm* + web-mvp，行为迁移来源） |
| `.../CODE/osborn-studio-skill-hub` | `/Volumes/AIMATE_WORK/Developer/ClaudeCode/01_active/osborn-studio-skill-hub` |
| `.../CODE/agentsteam/osstack` | `/Volumes/AIMATE_WORK/Developer/osstack` |
| `.../CODE/worktrees/osbornhub-life-horizon` | `/Volumes/AIMATE_WORK/Developer/ClaudeCode/01_active/.worktrees/osbornhub-life-horizon` |

### 2.11 发布风险

- 中风险：`/` 默认页反转影响所有已登录用户的着陆预期；缓解——深链转发保留 + PWA shell 同步更新（Task 3）+ 浏览器回归（Task 12）。
- 中风险：Strategic Radar 重设计叠加在生产中的雷达管线上；缓解——Task 12 约束"保留已发现的生产适配器，加适配层而非替换存储语义"，ingest/API 兼容性纳入 Gate C 验证。
- 低风险：Hub 发布走隔离 worktree，主检出 clean。

## 3. 初次判定

以上 F1–F4 构成 CHANGES_REQUIRED 级发现。按 Task 0 规程，CTO 直接修正计划文档（docs 变更属 CTO 职权，非生产代码），随后重新审核。

## 4. 计划修正与复审

已向计划文档追加"CTO Amendments (2026-07-12)"章节，内容为：Task 0.5（rebase 到 origin/main）、Task 1 语义改为修改现有路由并保留深链转发、Task 9 显式迁移 TodayView/EnergyBudget/BottomNav 语义、Gate D Hub 命令按本机工具链等价执行、全部路径按 §2.10 映射。

复审结论：修正后的计划与设计一致、依赖序正确、隐私边界可测试、门禁可执行。批准进入编码阶段；Opus 严格按 Task 0.5 → 14 执行，架构变化上报 CTO。

CTO_DECISION=APPROVE
