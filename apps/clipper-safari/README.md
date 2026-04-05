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
