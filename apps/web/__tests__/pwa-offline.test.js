// __tests__/pwa-offline.test.js
// PWA contract tests for iPhone Add-to-Home-Screen offline behavior.

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

const SW = read('public/sw.js');
const LAYOUT = read('app/layout.js');
const MANIFEST = JSON.parse(read('public/manifest.json'));
const OUTBOX_REPLAY = read('components/OutboxReplay.jsx');
const OUTBOX = read('lib/local/outbox.js');

describe('PWA offline shell', () => {
  it('uses OSBORN PA as the iPhone Home Screen app name', () => {
    expect(MANIFEST.name).toBe('OSBORN PA');
    expect(MANIFEST.short_name).toBe('OSBORN PA');
    expect(LAYOUT).toMatch(/title:\s*'OSBORN PA'/);
    expect(LAYOUT).toMatch(/'apple-mobile-web-app-title':\s*'OSBORN PA'/);
  });

  it('pre-caches exactly the canonical route shells (Today/Workspace/Radar era)', () => {
    const REQUIRED_ROUTES = [
      '/workspace',
      '/today',
      '/today/health',
      '/strategic-radar',
      '/knowledge',
      '/calendar',
      '/goal',
    ];
    const shellUrlsMatch = SW.match(/const\s+SHELL_URLS\s*=\s*\[([\s\S]*?)\];/);
    expect(shellUrlsMatch).not.toBeNull();
    const urls = [...shellUrlsMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const routeUrls = urls.filter((u) => u.startsWith('/') && !u.includes('.'));
    expect(new Set(routeUrls)).toEqual(new Set(REQUIRED_ROUTES));
    expect(routeUrls).not.toContain('/morning');
    expect(routeUrls).not.toContain('/');
  });

  it('handles vault images with cache-first before the generic /api bypass', () => {
    const vaultIdx = SW.indexOf("url.pathname.startsWith('/api/vault-image')");
    const apiIdx = SW.indexOf("url.pathname.startsWith('/api/')");
    expect(vaultIdx).toBeGreaterThan(-1);
    expect(apiIdx).toBeGreaterThan(-1);
    expect(vaultIdx).toBeLessThan(apiIdx);
  });
});

describe('PWA offline mutation replay', () => {
  it('forces immediate outbox replay when the browser reports online', () => {
    expect(OUTBOX_REPLAY).toMatch(/const onOnline = \(\) => flushNow\(\{ ignoreBackoff: true \}\)/);
    expect(OUTBOX_REPLAY).toMatch(/window\.addEventListener\('pageshow', onPageShow\)/);
  });

  it('supports ignoreBackoff and recovers interrupted in-flight entries', () => {
    expect(OUTBOX).toContain('ignoreBackoff = false');
    expect(OUTBOX).toContain('recoverInFlight');
    expect(OUTBOX).toMatch(/isReady\(entry, now, \{ ignoreBackoff \}/);
  });
});
