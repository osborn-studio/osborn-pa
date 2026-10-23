# 公共剪藏包（Safari 远程 bundle）发布可靠性 —— 实施规格（W13，r3）

2026-10-23，Fable 起草。上位：`AGENTS.md` 优先级 4"公共剪藏包发布可靠性"、守则"不发布占位的 Safari fallback bundle"、"剪藏端不持有 vault 路径策略"。

审计：Codex gpt-6.1-sol low。r1 → 2 P1 / 7 P2 / 1 P3（I1 写错了 `clip()` 的返回形状；共享提取逻辑需要两套响应适配；§0 把弹窗侧改动算成提取分叉、两份 Markdown 转换器确有差异；`built_at/source_sha` 依赖 git 历史不稳定；最小 DOM 桩跑不了 Readability，须用 jsdom；新测试没接进 `ci:all`；占位 bundle 能通过 I4；共享代码必须内联进现有 `content.js`；§0 漏了已有的 `verify-safari-bundle.mjs`；删脚本会让 `build:safari-bundle` 断掉）。r2 再审 → 3 P2（`new Function().call(window)` 不会把 `self/document` 解析到 jsdom；回退夹具依赖 jsdom 没有的 `innerText`；扩展侧对等测试没接进 `test:clipper`）。r3 再审 → NO_P1_P2，1 P3（§4 的"不改扩展行为"与 I2 冲突，已改为明确例外）。

## 0. 现状（main 62a0a558）

两条 Safari 路径并存，公共包来自仓库之外：

| 件 | 位置 | 事实 |
|---|---|---|
| 公共远程 bundle | `apps/web/public/clipper-safari/{content-bundle.js,manifest.json}` | `manifest.json`：`version 1.1.0, bundle_sha256, bundle_bytes 99747, built_at 2026-04-19, source_sha 78a73c2, min_shell_version 1.1.0`；bundle 头注释"Built from osborn-clipper@78a73c2" |
| 构建脚本 | `scripts/build-safari-bundle.sh`（`npm run build:safari-bundle`） | 从**仓库外**的 `~/Developer/ClaudeCode/01_active/osborn-clipper`（`CHROME_DIR`）拼接 `lib/readability.js + lib/markdown.js + 一段"手工重实现、需人工同步"的提取逻辑`，写入上述两个文件，末尾调用 `scripts/verify-safari-bundle.mjs`（只核对 sha256/字节数/最小体积/可选远程比对，**不执行、不验证提取**）；不在 CI；`built_at` 取当前时间，不可复现 |
| 薄壳 Safari App（设备上运行的）| 仓库外 `~/Developer/ClaudeCode/01_active/osborn-clipper-safari`（`content.js`，`SHELL_VERSION 1.1.0`） | 运行时 `fetch https://humaner.me/clipper-safari/manifest.json` 与 `content-bundle.js`（`cache:no-store`，3 s 超时），校验 `bundle_sha256`（manifest 取不到就跳过校验），`new Function("OSBORN_CTX", src)(ctx)`，要求 `self.__OSBORN_CLIPPER__.clip` 为函数；失败回落到内嵌的 `self.__OSBORN_CLIPPER_FALLBACK__` |
| 单仓 Safari Web Extension | `apps/clipper-safari/OSBORN Clipper/…/Resources/`（由 `scripts/export-domain-artifacts.mjs` 生成，与 Chrome 的 `content.js/manifest.json` 字节相同，`apps/clipper-integrity.test.mjs`） | 自包含（`popup.js` 注入 `readability.js + content.js`），**不**使用远程 bundle；`content.js` 自带 `htmlToMarkdown`（`content.js:18`）与提取逻辑 |
| 外部 `osborn-clipper` 仓 | 本机 `78a73c2`，`lib/readability.js` 与单仓 `apps/clipper-chrome/readability.js` 字节相同；`lib/markdown.js`（4.5 KB）与单仓内联的 `htmlToMarkdown` 是两份实现 | 单仓是生成源，外部仓已停更（docs 最后一次提交） |

问题：公共包不是从单仓生成源构建的。提取算法本身（图片扫描、克隆规范化、代码块占位、Readability、图库插入）目前两边仍一致，但 **Markdown 转换器是两份实现且行为不同**（远程 bundle 用 URL scheme 白名单消毒，`content.js:18` 的 `htmlToMarkdown` 只过滤特定前缀），响应对象也不同（见 §1 I1）；剪藏恢复与 `knowledge-contract` 渠道选择在弹窗侧，与提取无关。没有测试证明发布的 bundle 能被薄壳加载并真的提取出文章；`built_at/source_sha` 不可复现；一次错误发布（空文件、占位符）只会被薄壳静默回落掩盖（薄壳在没有 Web Crypto 时还会跳过哈希比对）。

## 1. 不变量

- **I1 薄壳合同不变**（以现 bundle `content-bundle.js:2968-3011` 与薄壳 `content.js:100-101` 的用法为准，用测试钉住）：bundle 是以 `OSBORN_CTX` 为参数的脚本，执行后 `self.__OSBORN_CLIPPER__ = { version, clip }`；薄壳调用 `await clip({pageUrl, document})` 并原样展开结果。成功：`{ok:true, title, content, excerpt, length, imageCount, missedImages, fallback, bundleVersion, bundleSource}`（`content` 是 Markdown；`bundleSource = OSBORN_CTX.source || 'remote'`；`fallback` 表示 Readability 失败后用正文回退）；失败：`{ok:false, error}`。`manifest.json` 键集合不变（`version, bundle_url, bundle_sha256, bundle_bytes, built_at, source_sha, min_shell_version`）。扩展侧 `content.js` 的消息响应（含 `siteName/byline`、不同的 `missedImages` 语义、回退时的 excerpt/length）**也不变**。
- **I2 单一来源，两个适配器**：`export-domain-artifacts.mjs` 的 content.js 模板拆成三段字符串：`extractCore`（图片扫描、克隆、Readability、图库、Markdown 转换，返回内部结果）、`extensionAdapter`（消息监听、重复注入守卫、把内部结果映射成扩展响应）、`remoteAdapter`（`__OSBORN_CLIPPER__` 注册、把内部结果映射成 I1 的远程响应）。扩展的 `content.js` = `readability` 单独文件 + `extractCore + extensionAdapter` **内联**成一个文件（文件清单不变：`scripts/chrome-store/package.sh` 的固定列表与 Xcode 资源不动）；远程 bundle = 头注释 + IIFE 内联 `readability.js + extractCore + remoteAdapter`。Markdown 转换器只保留一份：采用远程 bundle 的 **URL scheme 白名单**版本（更严格），并把它写进扩展（这是扩展侧唯一的行为变化，用夹具测试记录：`javascript:`/`data:` 链接被移除）。`scripts/build-safari-bundle.sh` 删除，`npm run build:safari-bundle` 改为 `node scripts/export-domain-artifacts.mjs`（保留命令名）。
- **I3 确定性，不依赖 git**：相同输入产生相同字节。`source_sha` = sha256(`readability.js` + 三段模板源码的拼接)，前 12 位；`built_at` = `apps/clipper-chrome/release.json` 里手工维护的 `released_at`（与 `manifest.version` 同一个文件：`{version, released_at}`，exporter 把 version 写进两个扩展的 manifest 与远程 manifest；改版本号时同时改日期）。`--check` 在任何 checkout 深度下都能复现。
- **I4 不占位，真实提取**：集成测试用 `jsdom`（`apps/web` 的 dependencies 已有 29.1.1）为每个夹具建真实 `window/document`（`url` 设为夹具 URL），jsdom 以 `runScripts: 'outside-only'` 创建，在 jsdom 的 realm 里执行：`new window.Function('OSBORN_CTX', src)(ctx)`（`self`/`document`/`window` 都解析到该 jsdom 窗口，与薄壳的 `new Function` 调用等价），然后 `await window.__OSBORN_CLIPPER__.clip({pageUrl, document})`。jsdom 不实现浏览器的 `innerText`：测试用一个有文档说明的夹具专用垫片（`Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get(){ return this.textContent } })`，只在测试里安装，生产回退语义不变；真实浏览器里的回退文本由 `apps/clipper-chrome/README.md` 的手工验收步骤覆盖），三个夹具（长文含标题/导航/代码块/表格/图片、短文、无文章结构的页面）各有**夹具专属**期望：标题精确、`content` 含夹具里某段原文、不含导航文字、`fallback === false`（前两个）/`true`（第三个）、代码块与表格的 Markdown 结构、`javascript:` 链接被移除、`imageCount` 精确；三个夹具的 `content` 互不相同；`bundle_bytes ≥ 60000`、sha256/bytes 与 manifest 一致、脚本源码不含 `chrome.`/`browser.`、`__OSBORN_CLIPPER__.version === manifest.version`。**反例**：测试里构造"填充 + 常量输出"与"只有回退"两个伪 bundle，断言它们失败。
- **I5 版本语义**：`manifest.version` = Chrome/Safari 扩展 `manifest.json.version`（同一生成源）；`min_shell_version` 只在合同变化时提升，并在规格里记录原因。
- **I6 不改薄壳**：外部 `osborn-clipper-safari` 仓不在本包范围；若合同需要变化先改薄壳并发版，否则本包只保证"今天的薄壳能加载新 bundle"（I4 的 vm 测试模拟薄壳 `new Function("OSBORN_CTX", src)(ctx)` 的调用方式）。

## 2. 变更

- `scripts/export-domain-artifacts.mjs`：按 I2 拆模板、生成远程 bundle 与 manifest（`version/built_at` 来自 `release.json`，`source_sha` 按 I3），`--check` 覆盖这两个文件与 `release.json` 一致性。
- 删除 `scripts/build-safari-bundle.sh`，`scripts/verify-safari-bundle.mjs` 保留（远程比对仍有用）；`package.json`：`build:safari-bundle` → `node scripts/export-domain-artifacts.mjs`；新脚本 `test:clipper-bundle`：`node apps/clipper-bundle.test.mjs`，并加进 **`ci:governance`**（`ci:all` 链才真正阻断）与 `test:governance`。
- 新测试 `apps/clipper-bundle.test.mjs` 与夹具 `apps/clipper-fixtures/{article,short,plain}.html`（I4）；扩展侧新增 `apps/clipper-chrome/content-parity.test.mjs`：用 jsdom（同样的 realm 规则与 `innerText` 垫片）跑扩展 `content.js` 的消息入口，断言扩展响应形状不变（I1）且 Markdown 与远程 bundle 对同一夹具相同；`package.json` 的 `test:clipper` 改为同时执行 `knowledge-contract.test.mjs` 与 `content-parity.test.mjs`（`ci:all` 已含 `test:clipper`），并把它也加进 `test:governance`。
- 文档：`apps/clipper-safari/README.md` 增加"远程 bundle"一节（谁消费、如何生成、如何验证）；`docs/knowledge-implementation/clipper-capture-recovery.md` 补一句远程 bundle 与扩展共享提取逻辑。

## 3. 测试

- `node scripts/export-domain-artifacts.mjs --check` 在干净树上通过；人为改动 `content-bundle.js` 一个字节或 `release.json` 的日期 → `--check` 失败。
- `apps/clipper-bundle.test.mjs`：I4 全部断言 + 两个反例。
- `apps/clipper-chrome/content-parity.test.mjs`：扩展响应形状与 Markdown 对等。
- `apps/clipper-integrity.test.mjs` 不变；`npm run verify:generated`、`npm run ci:governance`、`bash scripts/chrome-store/package.sh`（文件清单不变、`git diff --quiet` 通过）。
- 信任边界门：无路由/RPC 变化，零差异。

## 4. 不做

- 不改薄壳 App；不改 Chrome/Safari 扩展行为（**唯一例外**：I2 规定的 Markdown 转换器统一为 URL scheme 白名单版本）；不改 `knowledge-save` 合同；不处理 Chrome Web Store 上架（owner 在控制台操作）。

## 5. 待 owner 确认

- iPhone 上现在装的是**薄壳 App**（远程 bundle 路径）还是单仓的 Safari Web Extension？本规格按"薄壳仍在用"设计；若薄壳已弃用，W13 退化为"删除远程 bundle 与脚本 + 404 页面"，另起规格。

## 6. 文件所有权

`scripts/export-domain-artifacts.mjs`、`scripts/build-safari-bundle.sh`（删除）、`apps/clipper-chrome/release.json`（新）、`apps/web/public/clipper-safari/*`（生成）、`apps/clipper-chrome/{content.js,manifest.json}` 与 Safari 资源（生成）、`apps/clipper-bundle.test.mjs`、`apps/clipper-chrome/content-parity.test.mjs`、`apps/clipper-fixtures/*.html`、`package.json`、`apps/clipper-safari/README.md`、`docs/knowledge-implementation/clipper-capture-recovery.md`。

## 7. 实现记录（2026-10-23）

按本规格实现，无合同偏离。实现细节与取舍：

- 三段模板（`extractCore` / `extensionAdapter` / `remoteAdapter`）以 `String.raw` 字符串放在 `scripts/export-domain-artifacts.mjs`，源码内不含反引号与 `${`（代码围栏用 `"\x60\x60\x60"`，模板字面量改写为字符串拼接，行为等价）。与旧远程 bundle 对三个夹具逐字节比对 `clip()` 的 JSON 结果，完全一致（`origin/main` 的 bundle vs 新 bundle）。
- `BUNDLE_VERSION` 在远程 bundle 外壳里以变量注入，因此不属于 `source_sha` 的输入（版本本身已在 manifest 中）。
- `release.json` 沿用现有版本 `1.1.0`，`released_at` 取 `2026-10-23T00:00:00Z`（与旧 `built_at` 同为 ISO UTC 格式）。扩展侧 Markdown 行为因 I2 的唯一例外发生变化，但未升版本号；是否发 `1.1.1`（含 Chrome Web Store 重新提交）留给 owner。`min_shell_version` 不变（合同未变）。
- 测试直接 `import "jsdom"`（仓库根 `node_modules` 提升的 29.1.1，来自 `apps/web` 依赖），未新增依赖。
- `test:clipper-bundle` 先 `build:contracts` 再运行（与其它 `test:*` 一致），`ci:governance` 中位于 `check:contracts` 之后，因此陈旧产物仍由 `check:contracts` 拦截。
- 扩展 `missedImages` 在夹具 `article` 上为 1（仅背景横幅），远程为 3（扫描总数），两者语义差异由测试钉住。
