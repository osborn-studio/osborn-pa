/**
 * Run from repo root: node apps/web/scripts/test-sidebar-ui.mjs
 * Uses installed esbuild + Playwright and real Chromium; no Next server or external data.
 * If nested sandbox blocks listen/Chromium, run this same command in the parent verifier.
 * Never substitutes jsdom or reports a blocked browser as a passing test.
 * Optional: PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, RESIZABLE_SHELL_ARTIFACT_DIR.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { PREFERENCE_KEY } from '../components/shell/sidebar-layout.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = `import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ResizableShell from '../components/shell/ResizableShell.jsx';

// Standalone fixture only. No app providers, routes, auth, APIs, or business data.
window.shellFixture = { mounts: 0, unmounts: 0 };

function Content() {
  const [draft, setDraft] = useState('');
  useEffect(() => {
    window.shellFixture.mounts += 1;
    return () => { window.shellFixture.unmounts += 1; };
  }, []);
  return <div style={{ padding: 16 }}>
    <h1>Resizable shell fixture</h1>
    <label>Local draft <input aria-label="Local draft" value={draft}
      onChange={event => setDraft(event.target.value)} style={{ maxWidth: '100%', boxSizing: 'border-box' }} /></label>
    <p data-testid="draft-value">{draft}</p>
    <p>{'UnbrokenContent'.repeat(80)}</p>
    <div style={{ width: 1200 }}>Oversized fixture content must scroll inside main.</div>
    {Array.from({ length: 15 }, (_, i) => <p key={i}>Fixture paragraph {i + 1}</p>)}
    <button type="button" style={{ minHeight: 44 }}>Last content action</button>
  </div>;
}

function Fixture() {
  const [generation, setGeneration] = useState(0);
  return <>
    <div id="fixture-controls">
      <button type="button" onClick={() => setGeneration(value => value + 1)}>Remount fixture</button>
    </div>
    <div id="shell-container">
      <ResizableShell key={generation}
        sidebar={({ collapsed }) => <div aria-label="Fixture sidebar content">
          <span aria-label="Fixture item">{collapsed ? 'F' : 'Fixture item'}</span>
        </div>}
        mobileNavigation={<nav aria-label="Fixture mobile navigation">Fixture mobile navigation</nav>}>
        <Content />
      </ResizableShell>
    </div>
  </>;
}

createRoot(document.getElementById('root')).render(<Fixture />);
`;
const bundle = await build({
  absWorkingDir: join(here, '..'),
  stdin: { contents: fixture, resolveDir: here, sourcefile: 'sidebar-fixture.jsx', loader: 'jsx' },
  bundle: true, write: false, outdir: '/virtual-shell-build', entryNames: 'fixture',
  jsx: 'automatic', platform: 'browser', format: 'esm',
  define: { 'process.env.NODE_ENV': '"development"' },
});
const assets = new Map(bundle.outputFiles.map(file => [`/${basename(file.path)}`, file.contents]));
const html = `<!doctype html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>R05.01 isolated browser fixture</title><link rel="icon" href="data:,">
<link rel="stylesheet" href="/fixture.css"><style>
html,body,#root { margin:0; width:100%; height:100%; }
body { background:#080c12; color:#e0e6ed; font-family:system-ui,sans-serif; }
#fixture-controls { height:44px; }
#fixture-controls button { min-height:44px; }
#shell-container { width:100%; max-width:100%; height:calc(100dvh - 44px); }
</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`;
const server = createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html);
  } else if (assets.has(req.url)) {
    res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css' : 'text/javascript' });
    res.end(assets.get(req.url));
  } else { res.writeHead(404); res.end(); }
});

let browser;
const failures = [];
const passed = [];
let artifacts;
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    headless: process.env.RESIZABLE_SHELL_HEADED !== '1',
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
  });
  artifacts = process.env.RESIZABLE_SHELL_ARTIFACT_DIR || await mkdtemp(join(tmpdir(), 'resizable-shell-'));
  await mkdir(artifacts, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && ['/', '/fixture.js', '/fixture.css'].includes(url.pathname)) {
      return route.continue();
    }
    failures.push(`Unexpected request outside fixture assets: ${route.request().url()}`);
    return route.abort();
  });
  await context.addInitScript(({ key }) => {
    window.layoutStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    window.storageFixture = { writes: [], reads: [], rejectRead: false, rejectWrite: false };
    Storage.prototype.getItem = function (name) {
      window.storageFixture.reads.push(name);
      if (window.storageFixture.rejectRead) throw new DOMException('Fixture read rejection', 'SecurityError');
      return get.call(this, name);
    };
    Storage.prototype.setItem = function (name, value) {
      if (window.storageFixture.rejectWrite) throw new DOMException('Fixture write rejection', 'QuotaExceededError');
      window.storageFixture.writes.push({ key: name, value });
      return set.call(this, name, value);
    };
    // Only this account-neutral preference is inspected by the fixture.
    window.readLayoutPreference = () => get.call(localStorage, key);
  }, { key: PREFERENCE_KEY });
  const page = await context.newPage();
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) failures.push(message.text());
  });
  await page.goto(origin);
  const shell = page.locator('[data-mode]');
  const handle = page.getByRole('separator', { name: 'Sidebar width' });
  const input = page.getByRole('textbox', { name: 'Local draft' });
  const stored = () => page.evaluate(() => window.readLayoutPreference());
  const writeCount = () => page.evaluate(() => window.storageFixture.writes.length);
  async function widthIs(width) {
    await page.waitForFunction(expected => {
      const el = document.querySelector('aside');
      return Math.abs(el.getBoundingClientRect().width - expected) < 0.1;
    }, width);
  }
  async function container(width) {
    await page.locator('#shell-container').evaluate((el, w) => { el.style.width = `${w}px`; }, width);
    await page.waitForFunction(w => {
      const mode = document.querySelector('[data-mode]').dataset.mode;
      const max = Number(document.querySelector('[role=separator]').getAttribute('aria-valuemax'));
      return (w <= 700 ? mode === 'mobile' : w < 864 ? mode === 'icon' : mode !== 'mobile')
        && max === (w < 864 ? 56 : Math.min(240, w - 720));
    }, width);
  }
  async function key(value, expected) {
    await handle.focus(); await page.keyboard.press(value); await widthIs(expected);
  }
  async function startDrag() {
    const box = await handle.boundingBox();
    assert.ok(box); assert.equal(box.width, 8);
    const point = { x: box.x + 4, y: box.y + 120 };
    await page.mouse.move(point.x, point.y); await page.mouse.down();
    await page.waitForFunction(() => document.querySelector('[data-mode]').dataset.dragging === 'true');
    assert.equal(await handle.evaluate(el => el.hasPointerCapture(1)), true);
    return point;
  }
  async function noDrag() {
    assert.equal(await shell.getAttribute('data-dragging'), 'false');
    assert.equal(await page.locator('[role=separator]').evaluate(el => el.hasPointerCapture(1)), false);
  }

  await widthIs(160);
  await input.fill('unsaved content survives');
  await input.evaluate(el => { window.originalInput = el; });
  const baselineMounts = await page.evaluate(() => window.shellFixture.mounts);
  for (const width of [320, 390, 700, 701, 768, 863, 864, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await container(width);
    await widthIs(width <= 700 ? 0 : width < 864 ? 56 : width === 864 ? 144 : 160);
    const metrics = await page.evaluate(() => {
      const sidebar = document.querySelector('aside');
      const main = document.querySelector('main');
      const mobile = document.querySelector('nav').parentElement;
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        main: main.getBoundingClientRect().width,
        hidden: sidebar.hidden,
        navHidden: mobile.hidden,
        sameInput: window.originalInput === document.querySelector('input'),
        focused: document.activeElement === window.originalInput,
        mounts: window.shellFixture.mounts,
        unmounts: window.shellFixture.unmounts,
        mobileBottom: mobile.getBoundingClientRect().bottom,
        mainBottom: main.getBoundingClientRect().bottom,
        mobileTop: mobile.getBoundingClientRect().top,
        paddingBottom: getComputedStyle(mobile).paddingBottom,
      };
    });
    assert.equal(metrics.overflow, false, `page overflow at ${width}`);
    assert.equal(metrics.sameInput, true); assert.equal(metrics.focused, true);
    assert.equal(metrics.mounts, baselineMounts); assert.equal(await input.inputValue(), 'unsaved content survives');
    assert.equal(metrics.unmounts, 0);
    assert.equal(metrics.hidden, width <= 700); assert.equal(metrics.navHidden, width > 700);
    const a11y = await page.locator('body').ariaSnapshot();
    if (width <= 700) {
      assert.equal(await page.getByRole('complementary').count(), 0);
      assert.ok(!a11y.includes('Sidebar width') && !a11y.includes('Fixture sidebar content'));
      assert.ok(a11y.includes('Fixture mobile navigation'));
      assert.ok(metrics.mainBottom <= metrics.mobileTop);
      assert.equal(metrics.mobileBottom, 900);
      assert.ok(parseFloat(metrics.paddingBottom) >= 8);
    } else {
      assert.ok(a11y.includes('Sidebar width'));
      assert.ok(!a11y.includes('Fixture mobile navigation'));
      if (width >= 864) assert.ok(metrics.main >= 720);
    }
    if ([390, 864, 1440].includes(width)) await page.screenshot({ path: join(artifacts, `${width}.png`) });
  }
  assert.equal(await stored(), null, 'automatic layout must not write defaults');
  passed.push('All 9 viewport boundaries: real layout, a11y, input identity/focus, main budget, no page overflow');

  // ResizeObserver must follow the container even while the viewport stays wide.
  for (const [width, expected] of [[700, 0], [701, 56], [863, 56], [864, 144], [900, 160], [1024, 160]]) {
    await container(width); await widthIs(expected);
    assert.equal(page.viewportSize().width, 1440);
  }
  assert.equal(await handle.getAttribute('aria-orientation'), 'vertical');
  assert.equal(await handle.getAttribute('aria-valuemin'), '56');
  assert.equal(await handle.getAttribute('aria-valuemax'), '240');
  assert.equal(await handle.getAttribute('aria-valuenow'), '160');
  const toggleBox = await page.getByRole('button', { name: 'Collapse sidebar' }).boundingBox();
  assert.equal(toggleBox.width, 44); assert.equal(toggleBox.height, 44);
  assert.equal(await shell.evaluate(el => getComputedStyle(el).transitionDuration), '0.18s');
  await key('ArrowRight', 168); await key('ArrowLeft', 160);
  await key('Home', 56); await key('Enter', 160); await key('End', 240);
  await key('Home', 56); await key('Enter', 240);
  await handle.dblclick(); await widthIs(160);
  await container(864); await widthIs(144);
  const beforeClick = await stored();
  await handle.click(); await widthIs(144);
  assert.equal(await stored(), beforeClick, 'clicking a capped handle preserves the preferred width');
  await handle.dblclick(); await widthIs(144);
  await key('End', 144);
  await container(1024); await widthIs(144);
  await handle.dblclick(); await widthIs(160);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click(); await widthIs(56);
  await container(700); await widthIs(0); await container(1024); await widthIs(56);
  await page.getByRole('button', { name: 'Expand sidebar' }).click(); await widthIs(160);
  passed.push('Narrow container in 1440 viewport; keyboard, 8px handle, 44px toggle, clamped double-click reset');

  let count = await writeCount();
  let point = await startDrag();
  await page.mouse.move(point.x + 500, point.y + 250, { steps: 8 });
  await widthIs(240);
  assert.equal(await shell.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  assert.equal(await writeCount(), count, 'no intermediate storage writes');
  await page.mouse.up(); await noDrag();
  assert.equal(await writeCount(), count + 1);
  assert.deepEqual(JSON.parse(await stored()), { collapsed: false, expandedWidth: 240 });
  assert.equal(await input.inputValue(), 'unsaved content survives');
  assert.equal(await page.evaluate(() => window.originalInput === document.querySelector('input')), true);
  assert.equal(await page.evaluate(() => window.shellFixture.mounts), baselineMounts);
  await page.getByRole('button', { name: 'Remount fixture' }).click(); await widthIs(240);
  await page.reload(); await widthIs(240);
  await container(863); await widthIs(56); await container(864); await widthIs(144);
  await container(1024); await widthIs(240);
  await key('Home', 56);
  await page.getByRole('button', { name: 'Remount fixture' }).click(); await widthIs(56);
  await key('Enter', 240);
  passed.push('True mouse drag far beyond handle with capture; end-only persistence; expanded/collapsed remount persistence');

  await handle.dblclick(); await widthIs(160);
  const beforeCancel = await stored();
  count = await writeCount();
  point = await startDrag();
  await page.mouse.move(point.x + 64, point.y + 30); await widthIs(224);
  await page.keyboard.press('Escape'); await widthIs(160); await noDrag(); await page.mouse.up();
  assert.equal(await stored(), beforeCancel); assert.equal(await writeCount(), count);
  // Native capture loss: release actual active capture, letting Chromium emit the event.
  point = await startDrag();
  await page.mouse.move(point.x + 64, point.y); await widthIs(224);
  await handle.evaluate(el => el.releasePointerCapture(1));
  await page.mouse.move(point.x + 65, point.y); await widthIs(160); await noDrag(); await page.mouse.up();
  assert.equal(await writeCount(), count);
  // Playwright forces each Chromium page to appear focused by default. Disable that
  // emulation for this check, then require a trusted blur as a second page takes focus.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  await page.bringToFront();
  await page.evaluate(() => { window.trustedBlur = false;
    window.addEventListener('blur', event => { window.trustedBlur ||= event.isTrusted; }); });
  point = await startDrag();
  await page.mouse.move(point.x + 64, point.y); await widthIs(224);
  const other = await context.newPage();
  const otherCdp = await context.newCDPSession(other);
  await otherCdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  await other.goto(origin); await other.bringToFront();
  await page.waitForFunction(() => window.trustedBlur);
  await widthIs(160); await noDrag(); await page.mouse.up();
  await other.close(); await page.bringToFront();
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp.detach();
  assert.equal(await stored(), beforeCancel); assert.equal(await writeCount(), count);
  passed.push('True pointer drag cancellation: Escape, native lost capture, browser focus/blur (trusted event)');

  for (const targetWidth of [863, 700, 900]) {
    await container(1024); await widthIs(160);
    point = await startDrag();
    await page.mouse.move(point.x + 64, point.y); await widthIs(224);
    await container(targetWidth); await widthIs(targetWidth <= 700 ? 0 : targetWidth < 864 ? 56 : 160);
    await noDrag(); await page.mouse.up();
    await container(1024); await widthIs(160);
    assert.equal(await stored(), beforeCancel); assert.equal(await writeCount(), count);
  }
  // Synthetic checks are explicit: these do NOT claim to emulate hardware cancellation/touch.
  for (const type of ['pointercancel', 'lostpointercapture', 'blur']) {
    point = await startDrag();
    await page.mouse.move(point.x + 64, point.y); await widthIs(224);
    await handle.evaluate((el, eventType) => {
      if (eventType === 'blur') window.dispatchEvent(new Event('blur'));
      else el.dispatchEvent(new PointerEvent(eventType, { bubbles: true, pointerId: 1 }));
    }, type);
    await widthIs(160); await noDrag(); await page.mouse.up();
    assert.equal(await stored(), beforeCancel); assert.equal(await writeCount(), count);
  }
  passed.push('Breakpoint/cap change cancels drag; separately: synthetic pointercancel/lostpointercapture/window blur');

  await handle.click({ button: 'right' }); await noDrag();
  await handle.dispatchEvent('pointerdown', { pointerId: 2, isPrimary: false, button: 0, clientX: 160 });
  await noDrag();
  point = await startDrag();
  await handle.dispatchEvent('pointerdown', { pointerId: 2, isPrimary: true, button: 0, clientX: 160 });
  for (const type of ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
    await handle.dispatchEvent(type, { pointerId: 2, clientX: 500 });
    assert.equal(await shell.getAttribute('data-dragging'), 'true');
  }
  await widthIs(160);
  await page.mouse.move(point.x + 40, point.y); await widthIs(200);
  await page.mouse.up(); await noDrag();
  await key('Home', 56);
  point = await startDrag(); await page.mouse.move(point.x + 120, point.y);
  await widthIs(176); await page.keyboard.press('Escape'); await widthIs(56); await page.mouse.up();
  await key('Enter', 200);
  point = await startDrag();
  await page.mouse.move(point.x - 80, point.y); await widthIs(144);
  await page.mouse.move(point.x - 145, point.y); await widthIs(56);
  await page.mouse.up(); await noDrag();
  assert.deepEqual(JSON.parse(await stored()), { collapsed: true, expandedWidth: 200 });
  await key('Enter', 200);
  passed.push('True right-click ignored; synthetic secondary/foreign pointer isolation; cancel restores collapsed preference and preferred width');

  await page.evaluate(() => { window.storageFixture.rejectRead = true; window.storageFixture.rejectWrite = true; });
  await page.getByRole('button', { name: 'Remount fixture' }).click(); await widthIs(160);
  await key('End', 240); await key('Home', 56); await key('Enter', 240);
  count = await writeCount();
  point = await startDrag();
  await page.mouse.move(point.x - 40, point.y + 80); await widthIs(200);
  await page.mouse.up(); await noDrag();
  assert.equal(await writeCount(), count, 'rejected persistence must leave dragging usable in memory');
  await key('Home', 56); await key('Enter', 200);
  await page.evaluate(() => { window.storageFixture.rejectRead = false; window.storageFixture.rejectWrite = false; });
  await page.evaluate(key => localStorage.setItem(key, '{broken'), PREFERENCE_KEY);
  await page.getByRole('button', { name: 'Remount fixture' }).click(); await widthIs(160);
  await key('ArrowRight', 168);
  await page.evaluate(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('Fixture denied getter'); } });
  });
  await page.getByRole('button', { name: 'Remount fixture' }).click(); await widthIs(160);
  await key('End', 240);
  await page.evaluate(() => { Object.defineProperty(window, 'localStorage', window.layoutStorageDescriptor); });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await shell.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  assert.equal(await handle.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  await key('Home', 56); await key('Enter', 240);
  await container(390); await widthIs(0);
  const lastAction = page.getByRole('button', { name: 'Last content action' });
  await lastAction.scrollIntoViewIfNeeded();
  const lastBox = await lastAction.boundingBox();
  const navBox = await page.getByRole('navigation', { name: 'Fixture mobile navigation' }).boundingBox();
  assert.ok(lastBox.y + lastBox.height <= navBox.y, 'bottom navigation must not cover the last content action');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const keys = await page.evaluate(() => [...window.storageFixture.reads, ...window.storageFixture.writes.map(x => x.key)]);
  assert.ok(keys.every(key => key === PREFERENCE_KEY), 'only account-neutral layout key is touched');
  passed.push('Storage get/set/property rejection, corruption, reduced motion, account-neutral key only');
  assert.deepEqual(failures, [], 'browser console/network must be clean');
  console.log(passed.map(line => `PASS ${line}`).join('\n'));
  console.log(`Chromium ${browser.version()}; screenshots: ${artifacts}`);
  console.log('Limits: Chromium desktop automation; synthetic pointercancel/foreign-pointer checks are not physical touch/OS cancellation. Safe-area env padding verified with desktop inset=0; no notched-device test.');
} catch (error) {
  console.error(passed.map(line => `PASS ${line}`).join('\n'));
  console.error('FAIL real Chromium verification (no jsdom fallback):', error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
