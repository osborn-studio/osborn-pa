#!/usr/bin/env node
// Renders the OSBORN Clipper icons and Chrome Web Store images from the SVG sources in
// apps/clipper-chrome/store and the real popup (apps/clipper-chrome/popup.html, served locally
// with stubbed extension APIs). Output:
//   apps/clipper-chrome/icons/icon{16,48,128}.png      — packaged with the extension (also copied
//                                                        into the Safari extension's Resources/icons)
//   apps/clipper-chrome/store/out/*.png                 — uploaded to the store listing only
// Usage: node scripts/chrome-store/render-assets.mjs   (needs the playwright package + Chromium)
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../apps/clipper-chrome/', import.meta.url));
const store = join(root, 'store');
const out = join(store, 'out');
await mkdir(out, { recursive: true });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '');
  if (path.includes('..')) { res.writeHead(400).end(); return; }
  try {
    const body = await readFile(join(root, path));
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const svg = async name => readFile(join(store, name), 'utf8');

async function renderSvg(source, size, file) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent">${source.replace('<svg ', `<svg style="display:block;width:${size}px;height:${size}px" `)}</body></html>`);
  await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  await page.close();
}

// ── icons ────────────────────────────────────────────────────────────────────────────────────────
await renderSvg(await svg('icon.svg'), 128, join(root, 'icons/icon128.png'));
await renderSvg(await svg('icon-small.svg'), 48, join(root, 'icons/icon48.png'));
await renderSvg(await svg('icon-16.svg'), 16, join(root, 'icons/icon16.png'));
await renderSvg(await svg('icon.svg'), 128, join(out, 'store-icon-128.png'));
// The Safari extension ships the same icons.
const safariIcons = fileURLToPath(new URL('../../apps/clipper-safari/OSBORN%20Clipper/Shared%20(Extension)/Resources/icons/', import.meta.url));
for (const n of ['icon16.png', 'icon48.png', 'icon128.png']) await writeFile(join(safariIcons, n), await readFile(join(root, 'icons', n)));

// ── the real popup, with stubbed extension APIs ─────────────────────────────────────────────────
const ARTICLE = {
  url: 'https://notes.example.com/2026/spaced-repetition-for-busy-readers',
  title: 'Spaced repetition for busy readers: keep what you read',
  content: 'x'.repeat(8600),
};
async function popupShot({ settingsOpen = false, status = null } = {}) {
  const page = await browser.newPage({ viewport: { width: 320, height: 600 }, deviceScaleFactor: 2 });
  await page.addInitScript(article => {
    const local = { apiUrl: 'https://osbornpa.com', apiToken: 'personal-clip-token-placeholder-0000000000' };
    window.chrome = {
      runtime: { lastError: null, onMessage: { addListener() {} } },
      storage: {
        local: {
          get(keys, cb) { cb(keys === null ? { ...local } : Object.fromEntries([].concat(keys).filter(k => k in local).map(k => [k, local[k]]))); },
          set(values, cb) { Object.assign(local, values); cb && cb(); },
          remove(key, cb) { delete local[key]; cb && cb(); },
        },
        onChanged: { addListener() {} },
      },
      tabs: {
        query(q, cb) { cb([{ id: 1, url: article.url, title: article.title }]); },
        sendMessage(id, msg, cb) { cb({ ok: true, title: article.title, content: article.content, imageCount: 4 }); },
      },
      scripting: { executeScript(o, cb) { cb && cb([]); } },
    };
  }, ARTICLE);
  await page.goto(`${base}/popup.html`);
  await page.waitForFunction(() => !document.getElementById('save-btn').disabled);
  if (settingsOpen) await page.evaluate(() => { document.querySelector('details')?.setAttribute('open', ''); });
  if (status) await page.evaluate(text => { const el = document.getElementById('status'); el.textContent = text; el.className = 'status success'; }, status);
  const height = await page.evaluate(() => Math.ceil(document.body.getBoundingClientRect().height));
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: 320, height } });
  await page.close();
  return { dataUrl: `data:image/png;base64,${png.toString('base64')}`, height };
}
// The success line is the popup's own label for a `saved` acknowledgement ("✅ 已保存: <title>").
const saved = await popupShot({ status: `✅ 已保存: ${ARTICLE.title}` });
const settings = await popupShot({ settingsOpen: true });

const iconData = `data:image/svg+xml;base64,${Buffer.from(await svg('icon.svg')).toString('base64')}`;
const FONT = `-apple-system, 'PingFang SC', 'Noto Sans SC', 'Helvetica Neue', sans-serif`;
const PARAS = [
  'Most of what we read fades within a week. The fix is not reading more slowly; it is coming back to the right ideas at the right moments, a little before you would forget them.',
  'Start by keeping a single place for everything worth returning to. A saved page with its title, source and a clean copy of the text is enough to begin.',
  'Then review in widening intervals: the next day, a few days later, a couple of weeks after that. Each return is short, and each one makes the next one easier.',
];
const browserFrame = (popup, popupTop) => `
  <div style="position:absolute;left:470px;top:70px;width:760px;height:660px;border-radius:14px;background:#fff;box-shadow:0 30px 80px rgba(0,0,0,.45);overflow:hidden">
    <div style="height:44px;background:#eef0f3;display:flex;align-items:center;gap:8px;padding:0 16px">
      <span style="width:12px;height:12px;border-radius:50%;background:#ff5f57"></span><span style="width:12px;height:12px;border-radius:50%;background:#febc2e"></span><span style="width:12px;height:12px;border-radius:50%;background:#28c840"></span>
      <div style="margin-left:16px;flex:1;height:26px;border-radius:13px;background:#fff;color:#5f6368;font:13px ${FONT};display:flex;align-items:center;padding:0 14px">${ARTICLE.url.replace('https://', '')}</div>
      <img src="${iconData}" style="width:26px;height:26px;margin-left:8px">
    </div>
    <div style="padding:34px 44px;font-family:Georgia, 'Times New Roman', serif;color:#202124">
      <div style="font:600 13px ${FONT};color:#5DAFB8;letter-spacing:.08em;text-transform:uppercase">Notes on learning</div>
      <div style="font-size:30px;line-height:1.25;margin:10px 0 18px;max-width:340px">${ARTICLE.title}</div>
      ${PARAS.map(p => `<p style="font-size:16px;line-height:1.7;margin:0 0 14px;max-width:360px;color:#3c4043">${p}</p>`).join('')}
    </div>
    <img src="${popup.dataUrl}" style="position:absolute;right:22px;top:${popupTop}px;width:320px;border-radius:10px;box-shadow:0 18px 50px rgba(15,25,35,.55)">
  </div>`;
const scene = (headline, sub, bullets, popup) => `<html><body style="margin:0;width:1280px;height:800px;overflow:hidden;background:linear-gradient(135deg,#0f1923 0%,#18263a 60%,#231f3f 100%);font-family:${FONT};color:#e8e6e1;position:relative">
  <div style="position:absolute;left:64px;top:96px;width:370px">
    <div style="display:flex;align-items:center;gap:14px"><img src="${iconData}" style="width:64px;height:64px;margin:-8px"><span style="font-size:22px;font-weight:700">OSBORN Clipper</span></div>
    <div style="font-size:38px;font-weight:700;line-height:1.25;margin-top:40px">${headline}</div>
    <div style="font-size:18px;line-height:1.6;margin-top:16px;color:#a8b5c4">${sub}</div>
    <ul style="list-style:none;padding:0;margin:34px 0 0;font-size:16px;line-height:1.5">${bullets.map(b => `<li style="margin:0 0 14px;display:flex;gap:10px"><span style="color:#5DAFB8">●</span><span>${b}</span></li>`).join('')}</ul>
  </div>
  ${browserFrame(popup, 52)}
</body></html>`;

async function shoot(html, width, height, file) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width, height } });
  await page.close();
}

await shoot(scene('一键剪藏，<br>留住值得回看的网页', 'Clip the page you are reading into your OSBORN PA knowledge base.',
  ['提取正文、标题和来源链接', '保存到你自己的 OSBORN 知识库', '重复链接会提示"已保存过"'], saved), 1280, 800, join(out, 'screenshot-1-clip.png'));
await shoot(scene('只用你自己的<br>剪藏凭据', 'Each browser uses its own personal clip token from osbornpa.com. Revoke it any time.',
  ['凭据只保存在本机扩展里', '只在你点开扩展时读取当前页面', '发送失败的剪藏留在本机，可手动重试'], settings), 1280, 800, join(out, 'screenshot-2-token.png'));

await shoot(`<html><body style="margin:0;width:440px;height:280px;overflow:hidden;background:linear-gradient(135deg,#0f1923 0%,#18263a 60%,#231f3f 100%);font-family:${FONT};color:#e8e6e1;display:flex;flex-direction:column;justify-content:center;padding:0 36px;box-sizing:border-box">
  <div style="display:flex;align-items:center;gap:12px"><img src="${iconData}" style="width:84px;height:84px;margin:-10px"><span style="font-size:26px;font-weight:700">OSBORN Clipper</span></div>
  <div style="font-size:20px;font-weight:600;margin-top:22px">一键剪藏网页到你的知识库</div>
  <div style="font-size:14px;color:#a8b5c4;margin-top:6px">Clip any page into OSBORN PA</div>
</body></html>`, 440, 280, join(out, 'promo-small-440x280.png'));

await browser.close();
server.close();
await writeFile(join(out, 'README.txt'), 'Generated by scripts/chrome-store/render-assets.mjs. Upload to the Chrome Web Store listing; not packaged in the extension zip.\n');
console.log('rendered icons and store assets');
