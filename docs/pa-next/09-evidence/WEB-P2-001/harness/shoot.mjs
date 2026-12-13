// node shoot.mjs <before|after> → shots/<mode>-<scenario>[-en].png + states-<mode>.json
import { chromium } from '<WORKTREE>/node_modules/playwright/index.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2] === 'before' ? 'before' : 'after';
const HERE = dirname(fileURLToPath(import.meta.url));
const shots = join(HERE, 'shots');
mkdirSync(shots, { recursive: true });
const cases = ['v2-unavailable', 'v2-empty', 'v2-focus60', 'v2-partial0', 'v2-events3', 'v1-fallback', 'error-no-data']
  .map((s) => ({ s, locale: 'zh-CN' }))
  .concat(mode === 'after' ? [{ s: 'v2-unavailable', locale: 'en' }, { s: 'v2-focus60', locale: 'en' }, { s: 'v2-partial0', locale: 'en' }] : []);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
const results = {};
for (const { s, locale } of cases) {
  const tag = `${s}${locale === 'en' ? '-en' : ''}`;
  await page.goto(`http://localhost:47211/dist-${mode}/index.html?scenario=${s}&locale=${locale}`);
  await page.waitForFunction(() => !document.body.innerText.includes('正在生成今日简报'));
  await page.waitForTimeout(300);
  const section = page.locator('section[aria-label="今日日程摘要"]');
  results[tag] = await page.evaluate(() => ({
    schedule: document.querySelector('section[aria-label="今日日程摘要"] p')?.innerText ?? null,
    errorBanner: [...document.querySelectorAll('[role=status]')].map((e) => e.innerText).find((t) => t.includes('失败')) ?? null,
    workspaceLink: Boolean(document.querySelector('section[aria-label="今日日程摘要"] a[href="/workspace"]')),
    urls: [...new Set(window.__requests.map((r) => r.url))],
    intlErrors: window.__intlErrors || 0,
  }));
  await section.screenshot({ path: join(shots, `${mode}-${tag}.png`) });
  if (s === 'v2-unavailable' && locale === 'zh-CN') await page.screenshot({ path: join(shots, `${mode}-${tag}-fullpage.png`), fullPage: true });
}
await browser.close();
writeFileSync(join(HERE, `states-${mode}.json`), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
