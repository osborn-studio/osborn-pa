# Generated Assets

版本：v1  
日期：2026-04-04

## 目标

这份文档定义 `osborn-pa` 当前哪些文件属于 generated artifact、它们的 source of truth 在哪里、以及推荐的验证方式。

## Source Of Truth

当前 generated asset 的真源主要有两类：

- 领域常量与 contract 真源：`/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/packages/domain/src`
- 生成规则真源：`/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/scripts/export-domain-artifacts.mjs`

## 当前 Generated Assets

### Domain JSON

- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/packages/domain/generated/contracts.json`

用途：
- 给 Python Bot 提供跨语言可读的 contract artifact

### Clipper Shared Constants

- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-chrome/generated/domain-contracts.js`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/generated/domain-contracts.js`

用途：
- 给 Chrome / Safari Clipper 提供浏览器可直接 import 的 shared constant module

### Clipper Generated App Assets

- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-chrome/knowledge-contract.js`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-chrome/content.js`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-chrome/popup.js`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-chrome/popup.html`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-chrome/manifest.json`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/knowledge-contract.js`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/content.js`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/popup.js`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/popup.html`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/manifest.json`

说明：
- Chrome / Safari 当前只有一个受控差异：`popup.js` 中写入的 channel 常量不同
- 第三方 vendor 文件如 `readability.js` 目前不在 generated 流程内

## 不建议手工修改

以下文件默认不建议直接手工改：

- 所有 `generated/` 下的文件
- Clipper 的 generated `knowledge-contract.js`
- Clipper 的 generated `content.js`
- Clipper 的 generated `popup.js`
- Clipper 的 generated `popup.html`
- Clipper 的 generated `manifest.json`

如需调整行为，优先修改：

- `packages/domain/src/values.js`
- `scripts/export-domain-artifacts.mjs`

## 推荐命令

生成：

```bash
npm run build:contracts
```

只检查是否漂移：

```bash
npm run check:contracts
```

验证 generated 链完整性：

```bash
npm run verify:generated
```

验证工作区基础资源与 generated 链：

```bash
npm run verify:workspace
```

推荐的安全刷新入口：

```bash
npm run refresh:workspace
```

治理层回归聚合：

```bash
npm run test:governance
```

全量验证：

```bash
npm run test:all
```

## 测试分层

### Check

- `npm run check:contracts`

作用：
- 检查 generated 文件当前是否与生成规则一致
- 不会改写文件

### Artifact Integrity

- `npm run test:artifact-integrity`

作用：
- 校验 `packages/domain/src`、`contracts.json`、Chrome generated JS、Safari generated JS` 四层对齐

### Clipper Integrity

- `npm run test:clipper-integrity`

作用：
- 校验 Chrome / Safari 的 generated clipper 资产是否保持一致
- `popup.js` 仅允许保留 channel 参数差异

### Aggregated Guard

- `npm run verify:generated`

作用：
- 串行执行 `check:contracts`
- 串行执行 `test:artifact-integrity`
- 串行执行 `test:clipper-integrity`

### Workspace Guard

- `npm run verify:workspace`

作用：
- 先执行 `bootstrap:status`
- 再执行 `verify:generated`
- 再执行 `test:sync-policy`

### Governance Suite

- `npm run test:governance`

作用：
- 串行执行 `test:artifact-integrity`
- 串行执行 `test:clipper-integrity`
- 串行执行 `test:sync-policy`
- 串行执行 `test:workspace-tools`

### Sync Safety

- `bash scripts/sync-legacy-into-monorepo.sh packages`
- `bash scripts/sync-legacy-into-monorepo.sh bot`
- `bash scripts/sync-legacy-into-monorepo.sh clipper`
- `bash scripts/sync-legacy-into-monorepo.sh all`

作用：
- 同步 legacy 源后自动刷新 generated artifact
- 避免同步后 shared source 已更新，但 generated 文件仍停留在旧状态

注意：
- 由于 `web` / `bot` / `clipper` / `all` 现在可能覆盖 target-only monorepo 适配层，这些模式默认受保护
- `packages` 模式现在也默认受保护，因为它会覆盖 target 工作区中的 package-level tests 与增强导出
- 若确实需要强制覆盖，需显式传入 `ALLOW_TARGET_OVERWRITE=1`
- 日常推荐直接使用 `npm run sync:safe` 或 `npm run refresh:workspace`

回归测试：

```bash
npm run test:sync-policy
```

## 当前结论

当前 `osborn-pa` 的 generated artifact 体系已经具备：

- 真源清晰
- 生成入口统一
- check 模式
- consumer tests
- integrity tests

这意味着 shared contract 与 clipper generated 资产已经达到“可维护、可验证、可防回退”的状态。
