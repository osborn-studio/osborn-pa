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
