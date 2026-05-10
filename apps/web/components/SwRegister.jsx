'use client';
// SwRegister.jsx — Phase A Service Worker registration.
// Mounted from app/layout.js. Registers /sw.js after window load, only in
// browsers that support SW. Disabled in development (NODE_ENV !== 'production')
// to avoid Next.js HMR conflicts and stale chunks during local dev.
//
// This is intentionally a no-render component: it returns null and has no DOM
// side effects beyond navigator.serviceWorker.register.

import { useEffect } from 'react';

export default function SwRegister() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('serviceWorker' in navigator)) return;
    if (process.env.NODE_ENV !== 'production') return;
    if (window.__OSBORN_SW_REGISTERED__) return;
    window.__OSBORN_SW_REGISTERED__ = true;

    const onLoad = () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .catch((err) => {
          if (typeof console !== 'undefined') {
            console.warn('[osborn-pa] Service Worker registration failed:', err?.message || err);
          }
        });
    };

    if (document.readyState === 'complete') {
      onLoad();
    } else {
      window.addEventListener('load', onLoad, { once: true });
    }
  }, []);

  return null;
}
