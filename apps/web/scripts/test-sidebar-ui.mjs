/**
 * Run from repo root: node apps/web/scripts/test-sidebar-ui.mjs
 * Uses installed esbuild + Playwright and real Chromium; no Next server or external data.
 * If nested sandbox blocks listen/Chromium, run this same command in the parent verifier.
 * Never substitutes jsdom or reports a blocked browser as a passing test.
 * Native blur requires RESIZABLE_SHELL_HEADED=1.
 * Optional: PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, RESIZABLE_SHELL_ARTIFACT_DIR.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { PREFERENCE_KEY } from '../components/shell/sidebar-layout.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = `import React, { useEffect, useState } from 'react';
import ResizableShell from '../components/shell/ResizableShell.jsx';

// Standalone fixture only. No app providers, routes, auth, APIs, or business data.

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

`;
const clientFixture = fixture + `
import { createRoot, hydrateRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
window.shellFixture = { mounts: 0, unmounts: 0 };
let root;
const params = new URLSearchParams(location.search);
window.startShell = () => {
  const tree = params.has('strict') ? <React.StrictMode><Fixture /></React.StrictMode> : <Fixture />;
  flushSync(() => {
    if (params.has('ssr')) root = hydrateRoot(document.getElementById('root'), tree);
    else { root = createRoot(document.getElementById('root')); root.render(tree); }
  });
};
window.unmountShell = () => flushSync(() => root.unmount());
if (!params.has('defer')) window.startShell();
`;
// Render the same actual component on the server; no hand-written approximation of its markup.
const serverBundle = await build({
  absWorkingDir: join(here, '..'),
  stdin: { contents: fixture + `
    import { renderToString } from 'react-dom/server';
    export const markup = renderToString(<Fixture />);
  `, resolveDir: here, sourcefile: 'sidebar-ssr.jsx', loader: 'jsx' },
  bundle: true, write: false, outdir: '/virtual-shell-ssr',
  jsx: 'automatic', platform: 'node', format: 'cjs', packages: 'external',
});
const serverModule = { exports: {} };
new Function('require', 'module', 'exports', serverBundle.outputFiles.find(file => file.path.endsWith('.js')).text)(
  createRequire(import.meta.url), serverModule, serverModule.exports,
);
const serverMarkup = serverModule.exports.markup;
assert.ok(serverMarkup.includes('data-mode="unmeasured"'), 'SSR must explicitly report unknown width');
assert.ok(serverMarkup.includes('Resizable shell fixture'), 'SSR must include readable business content');
const bundle = await build({
  absWorkingDir: join(here, '..'),
  stdin: { contents: clientFixture, resolveDir: here, sourcefile: 'sidebar-fixture.jsx', loader: 'jsx' },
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
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(url.searchParams.has('ssr') ? html.replace('<div id="root"></div>', `<div id="root">${serverMarkup}</div>`) : html);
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
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    window.frameFixture = { request, pending: new Set() };
    window.requestAnimationFrame = callback => {
      const id = request(time => { window.frameFixture.pending.delete(id); callback(time); });
      window.frameFixture.pending.add(id);
      return id;
    };
    window.cancelAnimationFrame = id => { window.frameFixture.pending.delete(id); cancel(id); };
  }, { key: PREFERENCE_KEY });
  context.on('page', page => {
    page.on('pageerror', error => failures.push(error.message));
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) failures.push(message.text());
    });
  });
  // Observe actual rendered geometry at client commit and frame boundaries, not just settled CSS.
  for (const scenario of [
    { width: 1440 }, { width: 864 }, { width: 864.5 },
    { width: 1440, ssr: true }, { width: 1440, ssr: true, collapsed: true },
    { width: 390, ssr: true }, { width: 701, ssr: true },
    { width: 1024, ssr: true, rejectRead: true },
  ]) {
    const probe = await context.newPage();
    await probe.goto(`${origin}/?defer&strict${scenario.ssr ? '&ssr' : ''}`);
    await probe.waitForFunction(() => typeof window.startShell === 'function');
    if (scenario.ssr) {
      assert.equal(await probe.locator('.r05-shell').getAttribute('data-mode'), 'unmeasured');
      for (const selector of ['.r05-shell-sidebar', '.r05-shell-separator', '.r05-shell-mobileNavigation']) {
        assert.equal(await probe.locator(selector).evaluate(el => getComputedStyle(el).display), 'none');
      }
      assert.equal(await probe.getByRole('navigation').count(), 0);
      assert.equal(await probe.getByRole('complementary').count(), 0);
      assert.equal(await probe.getByRole('separator').count(), 0);
      assert.equal(await probe.getByRole('heading', { name: 'Resizable shell fixture' }).isVisible(), true);
      await probe.getByRole('textbox', { name: 'Local draft' }).focus();
    }
    const result = await probe.evaluate(async ({ scenario, key }) => {
      localStorage.setItem(key, JSON.stringify({ collapsed: !!scenario.collapsed, expandedWidth: 232 }));
      window.storageFixture.writes = [];
      window.storageFixture.rejectRead = !!scenario.rejectRead;
      // Apply before mounting as well as before hydration; the viewport remains 1440px.
      const style = document.createElement('style');
      style.textContent = '#shell-container { width: ' + scenario.width + 'px; }';
      document.head.append(style);
      const originalInput = document.querySelector('input');
      const originalMain = document.querySelector('main');
      const frames = [];
      function snapshot() {
        const shell = document.querySelector('.r05-shell');
        const handle = document.querySelector('[role=separator]');
        frames.push({
          mode: shell.dataset.mode, ready: shell.dataset.transitionsReady,
          width: document.querySelector('aside').getBoundingClientRect().width,
          mainWidth: document.querySelector('main').getBoundingClientRect().width,
          nav: getComputedStyle(document.querySelector('.r05-shell-mobileNavigation')).display !== 'none',
          transition: getComputedStyle(shell).transitionDuration,
          handleTransition: getComputedStyle(handle).transitionDuration,
        });
      }
      window.startShell();
      snapshot();
      const mountedInput = document.querySelector('input');
      const mountedMain = document.querySelector('main');
      const mounts = { ...window.shellFixture };
      // The native RAF bypasses instrumentation; pending tracks only component-owned work.
      await new Promise((resolve, reject) => {
        let readyFrames = 0;
        function tick() {
          snapshot();
          if (frames.length > 120) { reject(new Error('Shell readiness did not complete within 120 frames')); return; }
          if (frames.at(-1).ready === 'true' && ++readyFrames === 2) resolve();
          else window.frameFixture.request(tick);
        }
        window.frameFixture.request(tick);
      });
      return {
        frames, mounts, finalMounts: window.shellFixture,
        sameInput: (originalInput || mountedInput) === document.querySelector('input'),
        sameMain: (originalMain || mountedMain) === document.querySelector('main'),
        focused: !originalInput || document.activeElement === originalInput,
        writes: window.storageFixture.writes.length, pending: window.frameFixture.pending.size,
      };
    }, { scenario, key: PREFERENCE_KEY });
    const expectedMode = scenario.width <= 700 ? 'mobile'
      : scenario.width < 864 || scenario.collapsed ? 'icon' : 'expanded';
    const expectedWidth = expectedMode === 'mobile' ? 0 : expectedMode === 'icon' ? 56
      : Math.min(scenario.rejectRead ? 160 : 232, scenario.width - 720);
    const measured = result.frames.filter(frame => frame.mode !== 'unmeasured');
    assert.ok(measured.length >= 2);
    if (!scenario.ssr) assert.equal(result.frames[0].mode, expectedMode, 'client commit measures synchronously');
    assert.equal(measured[0].ready, 'false', 'first measured geometry must paint without transitions');
    assert.equal(measured[0].transition, '0s');
    assert.equal(measured[0].handleTransition, '0s');
    for (const frame of result.frames) {
      assert.equal(frame.nav, frame.mode === 'unmeasured' ? false : expectedMode === 'mobile');
      if (frame.mode === 'unmeasured') continue;
      assert.equal(frame.mode, expectedMode);
      assert.ok(Math.abs(frame.width - expectedWidth) < 0.1, JSON.stringify({ scenario, frame }));
      assert.ok(Math.abs(frame.mainWidth - (scenario.width - expectedWidth)) < 0.1);
    }
    assert.equal(measured.at(-1).transition, '0.18s', 'transitions resume after initial paint');
    assert.equal(result.sameInput && result.sameMain && result.focused, true);
    assert.deepEqual(result.finalMounts, result.mounts, 'readiness must not remount children, including StrictMode');
    assert.equal(result.writes, 0); assert.equal(result.pending, 0);
    await probe.close();
  }
  // StrictMode setup/cleanup must own and cancel both the first and second pending RAF.
  for (const afterFirstFrame of [false, true]) {
    const probe = await context.newPage();
    await probe.goto(`${origin}/?defer&strict`);
    await probe.waitForFunction(() => typeof window.startShell === 'function');
    const pending = await probe.evaluate(async afterFirstFrame => {
      window.startShell();
      const afterMount = window.frameFixture.pending.size;
      if (afterFirstFrame) await new Promise(resolve => window.frameFixture.request(resolve));
      window.unmountShell();
      const afterUnmount = window.frameFixture.pending.size;
      await new Promise(resolve => window.frameFixture.request(() => window.frameFixture.request(resolve)));
      return { afterMount, afterUnmount, afterPaint: window.frameFixture.pending.size };
    }, afterFirstFrame);
    assert.deepEqual(pending, { afterMount: 1, afterUnmount: 0, afterPaint: 0 });
    await probe.close();
  }
  passed.push('SSR navigation hidden with readable stable children; synchronous container/storage readiness, first paint and StrictMode RAF cleanup');
  const page = await context.newPage();
  await page.goto(`${origin}/?defer`);
  await page.waitForFunction(() => typeof window.startShell === 'function');
  await page.evaluate(key => {
    localStorage.removeItem(key);
    history.replaceState(null, '', '/');
    window.startShell();
  }, PREFERENCE_KEY);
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
  async function settlePageFocus() {
    await page.bringToFront();
    await page.waitForFunction(() => document.hasFocus());
    // Native focus delivery may follow CDP completion. Drain frame-boundary
    // events before starting a new gesture; an earlier blur must not cancel it.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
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
  await page.waitForFunction(() => document.querySelector('.r05-shell').dataset.transitionsReady === 'true');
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

  // Reach each shell control with real keyboard Tab navigation, then make it unavailable.
  for (const control of ['separator', 'toggle']) {
    for (const target of [863, 700]) {
      await container(1024); await widthIs(160);
      await input.focus();
      await page.keyboard.press('Shift+Tab');
      if (control === 'toggle') await page.keyboard.press('Shift+Tab');
      const focusedControl = control === 'separator' ? handle : page.locator('.r05-shell-toggle');
      assert.equal(await focusedControl.evaluate(el => document.activeElement === el), true);
      const scrollBefore = await page.locator('main').evaluate(el => {
        el.scrollTop = 180; return { main: el.scrollTop, page: window.scrollY };
      });
      await container(target); await widthIs(target <= 700 ? 0 : 56);
      assert.equal(await page.locator('main').evaluate(el => document.activeElement === el), true);
      assert.deepEqual(await page.locator('main').evaluate(el => ({ main: el.scrollTop, page: window.scrollY })), scrollBefore);
      await container(1024); await widthIs(160);
      await input.focus();
      await container(target); await widthIs(target <= 700 ? 0 : 56);
      assert.equal(await input.evaluate(el => document.activeElement === el), true, 'business input keeps focus');
      assert.equal(await page.evaluate(() => window.originalInput === document.querySelector('input')), true);
    }
  }
  await container(1024); await widthIs(160);
  await key('End', 240); await key('ArrowLeft', 232);
  await container(864); await widthIs(144);
  let noOpCount = await writeCount();
  await key('ArrowRight', 144);
  assert.equal(await writeCount(), noOpCount);
  assert.deepEqual(JSON.parse(await stored()), { collapsed: false, expandedWidth: 232 });
  await container(1024); await widthIs(232);
  await container(864); await widthIs(144);
  await key('End', 144);
  assert.equal(await writeCount(), noOpCount + 1, 'End explicitly persists the temporary maximum');
  await container(1024); await widthIs(144);
  await key('Home', 56);
  noOpCount = await writeCount();
  await key('Home', 56); await key('ArrowLeft', 56);
  assert.equal(await writeCount(), noOpCount);
  await key('End', 240);
  noOpCount = await writeCount();
  await key('ArrowRight', 240); await key('End', 240);
  assert.equal(await writeCount(), noOpCount);
  await handle.dblclick(); await widthIs(160);
  noOpCount = await writeCount();
  await handle.dblclick(); await widthIs(160);
  assert.equal(await writeCount(), noOpCount);
  passed.push('Real keyboard focus moves to main without scrolling on hidden/disabled controls; business input stays focused; keyboard no-op persistence');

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
  await settlePageFocus();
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
  await settlePageFocus();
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
