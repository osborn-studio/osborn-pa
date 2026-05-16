'use client';
// OutboxReplay.jsx — Phase B replay coordinator.
// Mounted once from app/layout.js. Triggers outbox.replay() on:
//   - 'online'            (network came back)
//   - 'pageshow'          (iOS PWA restored from app switcher)
//   - 'visibilitychange'  (user re-focused the tab)
//   - 'focus'             (window got focus — fallback for Safari iOS PWA)
//   - 30s heartbeat       (catches the case where everything else missed)
//
// Background Sync (Chromium): we register a 'osborn-outbox-sync' tag the
// first time we have pending entries, so the browser can wake the SW and
// flush after the page is closed. Safari does not support BG Sync — it
// relies on the foreground triggers above.
//
// This component renders nothing.

import { useEffect } from 'react';
import outbox from '../lib/local/outbox';

const HEARTBEAT_MS = 30_000;
const SYNC_TAG = 'osborn-outbox-sync';

async function tryRegisterBackgroundSync() {
  if (typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    if (reg && reg.sync && typeof reg.sync.register === 'function') {
      await reg.sync.register(SYNC_TAG);
    }
  } catch {
    // Background Sync not available — silently fall back to foreground.
  }
}

function flushNow(options = {}) {
  if (typeof window === 'undefined') return;
  outbox.replay({ fetcher: fetch, ...options }).catch(() => {});
}

export default function OutboxReplay() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.__OSBORN_OUTBOX_REPLAY_BOUND__) return;
    window.__OSBORN_OUTBOX_REPLAY_BOUND__ = true;

    const onOnline = () => flushNow({ ignoreBackoff: true });
    const onPageShow = () => flushNow({ ignoreBackoff: true });
    const onVisible = () => { if (document.visibilityState === 'visible') flushNow(); };
    const onFocus = () => flushNow();

    window.addEventListener('online', onOnline);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);

    // Heartbeat — cheap, no fetch when nothing pending (replay short-circuits).
    const heartbeat = setInterval(flushNow, HEARTBEAT_MS);

    // SW can ping us via postMessage (Background Sync handler).
    const onSwMessage = (event) => {
      if (event?.data?.type === 'osborn:outbox-replay') flushNow({ ignoreBackoff: true });
    };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener?.('message', onSwMessage);
    }

    // First flush after mount, then attempt to register Background Sync so
    // the SW can pick up where we leave off after tab close.
    flushNow();
    tryRegisterBackgroundSync();

    // Whenever an enqueue happens, ensure Background Sync is registered.
    const unsub = outbox.subscribe(() => {
      tryRegisterBackgroundSync();
    });

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      clearInterval(heartbeat);
      unsub();
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener?.('message', onSwMessage);
      }
      window.__OSBORN_OUTBOX_REPLAY_BOUND__ = false;
    };
  }, []);

  return null;
}
