# OSBORN Clipper for Safari (iOS)

## 安装方式

需要在有 Xcode 的 Mac 上操作（MacBook Pro）：

### Step 1: 转换 Chrome Extension

```bash
xcrun safari-web-extension-converter ~/Developer/ClaudeCode/01_active/osborn-clipper \
  --project-location ~/Developer/ClaudeCode/01_active/osborn-clipper-safari \
  --app-name "OSBORN Clipper" \
  --bundle-identifier com.osborn.clipper \
  --swift
```

### Step 2: Xcode 配置

1. 打开生成的 .xcodeproj
2. Signing & Capabilities → 选你的 Apple Developer 账号
3. 把 Target 改为 iPhone（或 Both）
4. Build & Run 到你的 iPhone

### Step 3: iPhone 上启用

1. 设置 → Safari → 扩展 → 启用 OSBORN Clipper
2. Safari 打开任意网页 → 分享按钮 → OSBORN Clipper

## 剪藏恢复

弹窗在发送前将每条剪藏独立保存到扩展本地存储。重新打开后可在「待恢复剪藏」中手动重试；不会自动重发，且必须使用原目标地址和凭据。Safari 弹窗继续使用由 `scripts/export-domain-artifacts.mjs` 生成的普通脚本。修改生成器后运行 `npm run build:contracts`。

详见[恢复行为、验证与限制](../../docs/knowledge-implementation/clipper-capture-recovery.md)。

## 远程 bundle（Safari 薄壳 App 使用）

- **谁消费**：仓库之外的薄壳 App（`osborn-clipper-safari`）在运行时请求 `https://humaner.me/clipper-safari/manifest.json` 与 `content-bundle.js`，校验 `bundle_sha256` 后以 `new Function("OSBORN_CTX", src)(ctx)` 执行，再调用 `self.__OSBORN_CLIPPER__.clip({pageUrl, document})` 并原样展开返回值；失败回落到壳内置的 fallback。单仓的 Safari Web Extension（本目录）自包含，不使用远程 bundle。
- **如何生成**：`apps/web/public/clipper-safari/{content-bundle.js,manifest.json}` 由 `scripts/export-domain-artifacts.mjs`（`npm run build:contracts` 或 `npm run build:safari-bundle`）生成，与扩展的 `content.js` 共用同一份提取与 Markdown 转换代码（`extractCore`），仅响应适配器不同。版本与日期来自 `apps/clipper-chrome/release.json`（`{version, released_at}`，改版本号时同时改日期）；`source_sha` 是 `readability.js` 与三段模板源码的 sha256 前 12 位，不依赖 git 历史，`--check` 在任何 checkout 下可复现。**不要手改这两个文件。**
- **如何验证**：`npm run test:clipper-bundle`（jsdom 中按薄壳方式加载并对三个夹具真实提取，另含占位 bundle 反例）、`npm run test:clipper`（扩展与远程 bundle 的 Markdown 对等）、`npm run verify:generated`、`node scripts/verify-safari-bundle.mjs`（sha256/字节数；设置 `BASE_URL` 时再与线上比对）。
- **发布**：合并后随 `apps/web` 部署；`min_shell_version` 只在薄壳合同变化时提升。
