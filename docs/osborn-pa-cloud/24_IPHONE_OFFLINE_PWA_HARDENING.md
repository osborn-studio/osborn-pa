# 24 iPhone Offline PWA Hardening

**Version:** 0.1.0
**Date:** 2026-05-16
**Status:** Approved for implementation
**Related:** `16_LOCAL_FIRST_ARCHITECTURE.md`, `23_KNOWLEDGE_VAULT_BACKUP_DESIGN.md`,
`apps/web/public/sw.js`, `apps/web/lib/local/outbox.js`.

## 0. TL;DR

The iPhone 15 Pro Max path stays PWA-first: Safari Add to Home Screen,
not Capacitor. This keeps the current architecture aligned with ADR-017
while improving the airplane-mode experience:

- The Home Screen app name is consistently `OSBORN PA`.
- The Service Worker pre-caches the core entrypoints: `/`, `/knowledge`,
  `/calendar`, `/goal`, and `/morning`.
- Vault article images are handled with cache-first semantics before the
  generic `/api/*` bypass.
- Offline mutations replay immediately when iOS reports the app is back
  online, instead of waiting for the previous retry backoff window.
- Interrupted `in_flight` outbox rows recover to `pending` on the next
  replay, so an app suspension during sync does not strand user edits.

## 1. Why

The user requested an iPhone 15 Pro Max update that supports airplane
mode reading and calendar use, then automatically reverse-syncs edits
the moment the device reconnects.

The latest main branch already contains the core local-first stack:
IndexedDB read caches, an outbox, Service Worker registration, and
foreground replay triggers. The remaining risk is hardening the PWA
surface for iOS details rather than introducing a native shell.

## 2. Design

### App Name

Set both manifest `short_name` and Apple Web App metadata to `OSBORN PA`.
iOS may preserve the name of an already-added Home Screen icon, so the
stable manual path is to delete and re-add the PWA after deployment.

### Offline Shell

The Service Worker caches the app shell and core route documents. It
continues to avoid caching generic API responses because IndexedDB repos
own the data fallback. The one exception is `/api/vault-image`, which is
content-like and cache-first so cached article assets remain readable in
offline mode.

### Reconnect Replay

`OutboxReplay` now treats `online`, `pageshow`, and Service Worker sync
messages as immediate replay signals. These calls pass `ignoreBackoff:
true`, while the regular 30-second heartbeat still honors backoff to
avoid noisy retry loops during actual outages.

### Interrupted Replay Recovery

Before each replay, the outbox recovers any `in_flight` rows to
`pending`. This handles iOS suspending or killing the PWA between
"marked in flight" and "marked synced". The operation is idempotent and
does not alter `dead` rows.

## 3. Rollback

Revert the feature commit. The rollback restores the previous manifest
name, Service Worker cache list/order, and outbox replay behavior. No
database schema migration is involved.

## 4. Verification

- `npm test --workspace human-calendar -- __tests__/pwa-offline.test.js __tests__/outbox.test.js`
- `npm test --workspace human-calendar`
- `npm run build --workspace human-calendar`
