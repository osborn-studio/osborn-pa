# OSBORN Clipper — Chrome Web Store listing

Source of truth for the text entered in the Chrome Web Store developer dashboard. Images come from
`scripts/chrome-store/render-assets.mjs` (`store/out/`); the upload zip from
`scripts/chrome-store/package.sh`.

## Store listing

- **Name** (from manifest): OSBORN Clipper
- **Summary** (manifest description, ≤132 chars): Clip the current page into your OSBORN PA knowledge base. 一键剪藏网页到 OSBORN 知识库。
- **Category:** Productivity → Tools (or "Workflow & Planning" if offered)
- **Language:** Chinese (Simplified); description is bilingual.
- **Visibility:** Public
- **Homepage URL:** https://osbornpa.com
- **Support URL:** https://osbornpa.com/settings/clipper
- **Privacy policy URL:** https://osbornpa.com/clipper-privacy.html

### Description

```
OSBORN Clipper saves the page you are reading into your OSBORN PA knowledge base with one click.

• Extracts the readable text, title and source link of the current page
• Saves it to your own OSBORN PA account (osbornpa.com, or your own server address)
• Tells you when a link was already saved
• Keeps an unconfirmed clip on your device so you can retry it manually

How to start
1. Sign in at osbornpa.com and open Settings → Clipper (osbornpa.com/settings/clipper).
2. Generate a personal clip token for this browser.
3. Open the extension, expand "设置", paste the token and save.

Privacy: the extension reads a page only when you click its button, sends it only to the server
address in its settings, and uses no analytics. Policy: https://osbornpa.com/clipper-privacy.html

——

OSBORN Clipper 一键把正在阅读的网页保存到你的 OSBORN PA 知识库。

• 提取当前网页的正文、标题和来源链接
• 保存到你自己的 OSBORN PA 账号（osbornpa.com，或你自己的服务器地址）
• 重复保存同一链接时会提示"已保存过"
• 服务器尚未确认的剪藏留在本机，可手动重试

开始使用
1. 登录 osbornpa.com，打开 设置 → 剪藏（osbornpa.com/settings/clipper）。
2. 为这个浏览器生成一个个人剪藏凭据。
3. 打开扩展，展开"设置"，粘贴凭据并保存。

隐私：只有你点了扩展按钮才读取当前页面，只发送到设置里的服务器地址，不使用任何统计服务。
政策：https://osbornpa.com/clipper-privacy.html
```

## Privacy practices tab

- **Single purpose:** Save the web page the user is viewing into the user's OSBORN PA knowledge base when the user clicks the extension.
- **activeTab:** Read the page the user is on, only after the user clicks the extension button, to extract its title and readable text for the clip.
- **scripting:** Inject the bundled readability.js and content.js into the active tab when the popup opens, to extract the page text. No code is injected into any other page and no remote code is used.
- **storage:** Store the user's server address, personal clip token, and clips not yet confirmed by the server (for manual retry) in local extension storage.
- **Host permissions:** none requested.
- **Remote code:** No, I am not using remote code. All JavaScript is packaged with the extension.

### Data usage

Collected (sent to the user's own configured server only when the user saves):
- **Website content** — page title, readable text and image addresses of the clipped page.
- **Authentication information** — the user's personal clip token, sent as the request credential to the user's own server.
- (The page URL is part of the clip; it is the clipped page's address, not browsing history.)

Not collected: personally identifiable information, health, financial, personal communications,
location, web history, user activity.

Certifications (all true for this extension):
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

## Assets

| File | Store slot |
|---|---|
| `store/out/store-icon-128.png` | Store icon (128×128) |
| `store/out/screenshot-1-clip.png` | Screenshot 1 (1280×800) |
| `store/out/screenshot-2-token.png` | Screenshot 2 (1280×800) |
| `store/out/promo-small-440x280.png` | Small promo tile (440×280) |
