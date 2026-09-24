/* eslint-disable no-restricted-globals */
// apps/web/public/sw.js
// OSBORN PA — Local-First Phase A Service Worker.
// Owns App Shell caching only. API responses are NOT cached at the SW layer
// because the IndexedDB repos in apps/web/lib/local already act as the
// authoritative read fallback.
//
// Versioning: bump SW_VERSION on every release. Old caches are deleted on
// activation. Deploys can otherwise leave users with stale app-shell HTML
// referencing a different Next.js chunk graph, which shows up as a client-side
// application error after login.

const SW_VERSION = 'osborn-pa-v5-2026-08-18-goal-intent';
const SHELL_CACHE = `osborn-shell-${SW_VERSION}`;

// Stable static URLs that are safe to precache. Next.js fingerprinted JS
// chunks are NOT in this list; they are picked up at runtime by the
// stale-while-revalidate fetch handler below.
//
// Route shells are the canonical Today/Workspace/Radar-era entrypoints.
// '/' is intentionally omitted — it redirects to '/workspace' and would
// only cache a 3xx. '/morning' is intentionally omitted — it permanently
// redirects to '/today'.
const SHELL_URLS = [
  '/workspace',
  '/today',
  '/today/health',
  '/strategic-radar',
  '/knowledge',
  '/calendar',
  '/goal',
  '/manifest.json',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => Promise.all(
      SHELL_URLS.map((url) =>
        cache.add(url).catch(() => {
          // Best-effort precache — don't fail install if one URL is missing.
        }),
      ),
    )),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('osborn-') && k !== SHELL_CACHE)
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // Phase B owns POST/PATCH outbox replay.

  const url = new URL(req.url);

  // Same-origin only — never proxy third-party fetches.
  if (url.origin !== self.location.origin) return;

  // /vault-image/* and /api/vault-image — cache-first, content-addressed.
  if (url.pathname.startsWith('/api/vault-image')) {
    event.respondWith(cacheFirst(req));
    return;
  }

  // /api/* — network-first; do not fall back to cache. The IDB repo handles
  // offline. Caching API responses at SW would cause stale-data races with
  // the repo layer.
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Everything else (JS, CSS, fonts, images, HTML) — stale-while-revalidate.
  if (req.mode === 'navigate' || req.destination === 'document') {
    event.respondWith(networkFirst(req));
    return;
  }

  if (url.pathname.startsWith('/_next/')) {
    event.respondWith(networkFirst(req));
    return;
  }

  event.respondWith(staleWhileRevalidate(req));
});

async function networkFirst(req) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(req);
    if (res && res.ok && res.type === 'basic') {
      cache.put(req, res.clone()).catch(() => {});
    }
    return res;
  } catch (err) {
    const cached = await cache.match(req, { ignoreSearch: false });
    return cached
      || (req.mode === 'navigate' ? cache.match('/workspace') : null)
      || new Response('', { status: 504, statusText: 'offline' });
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(req, { ignoreSearch: false });
  const fetchPromise = fetch(req)
    .then((res) => {
      if (res && res.ok && res.type === 'basic') {
        cache.put(req, res.clone()).catch(() => {});
      }
      return res;
    })
    .catch(async () => (
      cached
      || (req.mode === 'navigate' ? cache.match('/workspace') : null)
      || new Response('', { status: 504, statusText: 'offline' })
    ));
  return cached || fetchPromise;
}

async function cacheFirst(req) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    return new Response('', { status: 504, statusText: 'offline' });
  }
}

// Background Sync — Phase B.
// Browsers that support it (Chromium) fire 'sync' even after the tab closes.
// We don't access IndexedDB from the SW directly (Dexie is a page-side dep);
// instead we tell every open client to call outbox.replay(). If no clients
// are open, the next page load will flush via OutboxReplay.jsx on mount.
const OUTBOX_SYNC_TAG = 'osborn-outbox-sync';

self.addEventListener('sync', (event) => {
  if (event.tag !== OUTBOX_SYNC_TAG) return;
  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
      for (const client of clientsList) {
        try { client.postMessage({ type: 'osborn:outbox-replay' }); } catch { /* ignore */ }
      }
    })(),
  );
});
